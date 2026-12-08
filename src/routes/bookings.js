const router = require('express').Router();
const crypto = require('crypto');
const db = require('../db');
const rt = require('../realtime');
const { ah, auth, role } = require('../middleware');
const { audit, contactBlocked, commissionFor, money, notify } = require('../utils');
const { loadBooking, canSee, dayList } = require('../bookingUtils');
const { suggestQuote } = require('../suggest');
const { recordLocation } = require('../tracking');

router.use(auth);
const fail = (res, msg, code = 400) => res.status(code).json({ error: msg });
const METHODS = ['cash', 'easypaisa', 'jazzcash', 'bank'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_AMOUNT = 10000000;
const other = (bk, user) => (user.id === bk.client_id ? bk.owner_id : bk.client_id);
const push = (bk, event = 'booking-update') => rt.toBooking(bk.id, event, { bookingId: bk.id, status: bk.status });

// ---------- 1. Client asks for a quote (no price anywhere) ----------
router.post('/', role('client'), ah(async (req, res) => {
  const b = req.body || {};
  const days = Math.min(Math.max(parseInt(b.days || 1, 10) || 1, 1), 30);
  if (!b.vehicle_id || !b.pickup_location || !b.destination) return fail(res, 'vehicle_id, pickup_location and destination are required');
  if (!DATE.test(b.trip_date || '') || b.trip_date < new Date().toISOString().slice(0, 10)) return fail(res, 'Pick a valid future trip_date (YYYY-MM-DD)');
  if (b.pickup_time && !TIME.test(b.pickup_time)) return fail(res, 'pickup_time must look like 09:30');
  if (b.payment_method && !METHODS.includes(b.payment_method)) return fail(res, 'payment_method must be cash, easypaisa, jazzcash or bank');
  const v = (await db.query(
    `SELECT v.id, v.owner_id FROM vehicles v JOIN users u ON u.id = v.owner_id
     WHERE v.id=$1 AND v.status='verified' AND u.status='active'`, [Number(b.vehicle_id)])).rows[0];
  if (!v) return fail(res, 'Vehicle is not available', 404);
  const busy = await db.query('SELECT 1 FROM booking_days WHERE vehicle_id=$1 AND day = ANY($2::date[])', [v.id, dayList(b.trip_date, days)]);
  if (busy.rows.length) return fail(res, 'This vehicle is already booked on one of those days', 409);

  const rc = (await db.query('SELECT * FROM rate_cards WHERE vehicle_id=$1', [v.id])).rows[0];
  const km = Number(b.distance_km) > 0 ? Number(b.distance_km) : null;
  const sug = suggestQuote(rc, { from: b.pickup_location, to: b.destination, distance_km: km, days });
  const { rows } = await db.query(
    `INSERT INTO bookings(vehicle_id, client_id, trip_date, days, pickup_time, pickup_location, destination,
                          passengers, distance_km, notes, payment_method, suggested_amount, suggestion)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [v.id, req.user.id, b.trip_date, days, b.pickup_time || null, String(b.pickup_location).slice(0, 120),
     String(b.destination).slice(0, 120), Number(b.passengers) > 0 ? Number(b.passengers) : null, km,
     b.notes ? String(b.notes).slice(0, 500) : null, b.payment_method || 'cash',
     sug ? sug.amount : null, sug ? JSON.stringify(sug) : null]);
  await audit(req, req.user, 'quote_requested', { booking_id: rows[0].id, vehicle_id: v.id });
  await notify(v.owner_id, { type: 'quote_request', title: 'New quote request',
    body: `${req.user.full_name} needs a quote: ${b.pickup_location} to ${b.destination}`, link: `/bookings/${rows[0].id}` });
  res.status(201).json({ id: rows[0].id, status: 'requested', message: 'Quote request sent. The owner will reply with a price.' });
}));

// ---------- list (each role sees only what it should) ----------
router.get('/', ah(async (req, res) => {
  const base = `SELECT b.id, b.vehicle_id, v.plate_number, v.type, b.trip_date, b.days, b.pickup_time, b.pickup_location,
       b.destination, b.passengers, b.status, b.agreed_amount, b.rating, b.payment_method, p.status AS payment_status,
       (SELECT o.amount FROM offers o WHERE o.booking_id=b.id ORDER BY o.id DESC LIMIT 1) AS latest_offer,
       (SELECT o.by_role FROM offers o WHERE o.booking_id=b.id ORDER BY o.id DESC LIMIT 1) AS latest_offer_by,
       c.full_name AS client_name, o.full_name AS owner_name`;
  const from = ` FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id JOIN users c ON c.id=b.client_id
       JOIN users o ON o.id=v.owner_id LEFT JOIN payments p ON p.booking_id=b.id`;
  const status = ['requested','quoted','countered','booked','in_progress','completed','cancelled','rejected','expired'].includes(req.query.status) ? req.query.status : null;
  const p = [], w = [];
  if (req.user.role === 'owner') { p.push(req.user.id); w.push(`v.owner_id=$${p.length}`); }
  if (req.user.role === 'client') { p.push(req.user.id); w.push(`b.client_id=$${p.length}`); }
  if (status) { p.push(status); w.push(`b.status=$${p.length}`); }
  const extra = req.user.role === 'admin' ? ', c.phone AS client_phone, c.email AS client_email' :
                req.user.role === 'owner' ? ', b.suggested_amount' : '';
  res.json((await db.query(`${base}${extra}${from} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY b.id DESC LIMIT 200`, p)).rows);
}));

router.get('/:id', ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  if (!bk || !canSee(req.user, bk)) return fail(res, 'Booking not found', 404);
  const offers = (await db.query('SELECT id, by_role, amount, note, status, valid_until, created_at FROM offers WHERE booking_id=$1 ORDER BY id', [bk.id])).rows;
  const payment = (await db.query('SELECT status, method, amount, reference FROM payments WHERE booking_id=$1', [bk.id])).rows[0] || null;
  const out = { ...bk, offers, payment };
  delete out.start_code; delete out.share_token;
  if (req.user.role === 'client' && ['booked', 'in_progress'].includes(bk.status)) {     // only the client sees these
    out.start_code = bk.start_code; out.share_token = bk.share_token;
  }
  if (req.user.role === 'client') { delete out.suggested_amount; delete out.suggestion; }  // rate card stays private
  res.json(out);
}));

// ---------- 2. Negotiation: owner quotes, client counters, back and forth ----------
router.post('/:id/offers', role('client', 'owner'), ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  if (!bk || !canSee(req.user, bk)) return fail(res, 'Booking not found', 404);
  const amount = money(req.body && req.body.amount);
  if (!(amount > 0 && amount <= MAX_AMOUNT)) return fail(res, 'Enter a valid amount');
  const isOwner = req.user.role === 'owner';
  const allowed = isOwner ? ['requested', 'countered'] : ['quoted'];
  if (!allowed.includes(bk.status)) return fail(res, 'You cannot send an offer right now', 409);
  const note = req.body.note ? String(req.body.note).slice(0, 300) : null;
  if (note && contactBlocked(note)) return fail(res, 'Phone numbers, emails and links are not allowed.', 422);
  const next = isOwner ? 'quoted' : 'countered';
  await db.tx(async c => {
    await c.query(`UPDATE offers SET status='superseded' WHERE booking_id=$1 AND status='open'`, [bk.id]);
    await c.query(`INSERT INTO offers(booking_id, by_role, amount, note, valid_until)
                   VALUES ($1,$2,$3,$4, now() + interval '48 hours')`, [bk.id, req.user.role, amount, note]);
    await c.query(`UPDATE bookings SET status=$1, updated_at=now() WHERE id=$2`, [next, bk.id]);
  });
  await audit(req, req.user, isOwner ? 'quote_sent' : 'counter_offer', { booking_id: bk.id, amount });
  await notify(other(bk, req.user), { type: 'offer', title: isOwner ? 'You received a quote' : 'You received a counter offer',
    body: `PKR ${amount.toLocaleString('en-PK')} for ${bk.pickup_location} to ${bk.destination}`, link: `/bookings/${bk.id}` });
  push({ ...bk, status: next });
  res.status(201).json({ status: next, amount });
}));

// Whoever receives the latest offer can accept it. That locks the price and the dates.
router.post('/:id/accept', role('client', 'owner'), ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  if (!bk || !canSee(req.user, bk)) return fail(res, 'Booking not found', 404);
  const offer = (await db.query(`SELECT * FROM offers WHERE booking_id=$1 AND status='open' ORDER BY id DESC LIMIT 1`, [bk.id])).rows[0];
  const clientTurn = bk.status === 'quoted', ownerTurn = bk.status === 'countered';
  if (!offer || (!clientTurn && !ownerTurn)) return fail(res, 'There is no offer to accept', 409);
  if ((clientTurn && req.user.id !== bk.client_id) || (ownerTurn && req.user.id !== bk.owner_id))
    return fail(res, 'Only the other side can accept this offer', 403);
  if (new Date(offer.valid_until) < new Date()) return fail(res, 'This offer has expired. Ask for a new quote.', 409);
  const code = String(crypto.randomInt(1000, 10000));
  const token = crypto.randomBytes(16).toString('hex');
  const fee = commissionFor(offer.amount);
  try {
    await db.tx(async c => {
      for (const day of dayList(bk.trip_date, bk.days))                         // the UNIQUE rule blocks double booking
        await c.query('INSERT INTO booking_days(booking_id, vehicle_id, day) VALUES ($1,$2,$3)', [bk.id, bk.vehicle_id, day]);
      await c.query(`UPDATE offers SET status='accepted' WHERE id=$1`, [offer.id]);
      await c.query(`UPDATE bookings SET status='booked', agreed_amount=$1, start_code=$2, share_token=$3, updated_at=now() WHERE id=$4`,
        [offer.amount, code, token, bk.id]);
      await c.query(`INSERT INTO payments(booking_id, amount, method, commission, owner_amount) VALUES ($1,$2,$3,$4,$5)`,
        [bk.id, offer.amount, bk.payment_method, fee, money(offer.amount - fee)]);
    });
  } catch (e) {
    if (e.code === '23505') return fail(res, 'Those dates were just booked by someone else.', 409);
    throw e;
  }
  await audit(req, req.user, 'price_agreed', { booking_id: bk.id, amount: offer.amount });
  await notify(other(bk, req.user), { type: 'booked', title: 'Price agreed, trip booked',
    body: `PKR ${Number(offer.amount).toLocaleString('en-PK')} for ${bk.pickup_location} to ${bk.destination}`, link: `/bookings/${bk.id}` });
  push({ ...bk, status: 'booked' });
  res.json({ status: 'booked', agreed_amount: offer.amount });
}));

router.post('/:id/decline', role('owner'), ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  if (!bk || bk.owner_id !== req.user.id) return fail(res, 'Booking not found', 404);
  if (!['requested', 'countered'].includes(bk.status)) return fail(res, 'Nothing to decline', 409);
  await db.query(`UPDATE bookings SET status='rejected', cancel_reason=$1, cancelled_by='owner', updated_at=now() WHERE id=$2`,
    [req.body && req.body.reason ? String(req.body.reason).slice(0, 200) : null, bk.id]);
  await audit(req, req.user, 'request_declined', { booking_id: bk.id });
  await notify(bk.client_id, { type: 'declined', title: 'Quote request declined', body: 'The owner cannot take this trip.', link: `/bookings/${bk.id}` });
  push({ ...bk, status: 'rejected' });
  res.json({ status: 'rejected' });
}));

router.post('/:id/cancel', ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  if (!bk || !canSee(req.user, bk)) return fail(res, 'Booking not found', 404);
  if (!['requested', 'quoted', 'countered', 'booked'].includes(bk.status)) return fail(res, 'This booking cannot be cancelled', 409);
  await db.tx(async c => {
    await c.query(`UPDATE bookings SET status='cancelled', cancelled_by=$1, cancel_reason=$2, updated_at=now() WHERE id=$3`,
      [req.user.role, req.body && req.body.reason ? String(req.body.reason).slice(0, 200) : null, bk.id]);
    await c.query('DELETE FROM booking_days WHERE booking_id=$1', [bk.id]);       // dates are free again
    await c.query(`UPDATE payments SET status='refunded' WHERE booking_id=$1 AND status='held'`, [bk.id]);
  });
  await audit(req, req.user, 'booking_cancelled', { booking_id: bk.id });
  if (req.user.role !== 'admin') await notify(other(bk, req.user), { type: 'cancelled', title: 'Booking cancelled', body: `${req.user.full_name} cancelled the trip.`, link: `/bookings/${bk.id}` });
  push({ ...bk, status: 'cancelled' });
  res.json({ status: 'cancelled' });
}));

// ---------- 3. The trip ----------
// Client types the bank or wallet transfer reference; the admin confirms the money and marks it held.
router.post('/:id/payment-reference', role('client'), ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  const ref = String((req.body || {}).reference || '').trim().slice(0, 60);
  if (!bk || bk.client_id !== req.user.id) return fail(res, 'Booking not found', 404);
  if (!ref) return fail(res, 'reference is required');
  const r = await db.query(`UPDATE payments SET reference=$1 WHERE booking_id=$2 AND status='pending' RETURNING id`, [ref, bk.id]);
  if (!r.rows.length) return fail(res, 'Payment cannot be changed now', 409);
  await audit(req, req.user, 'payment_reference_sent', { booking_id: bk.id });
  res.json({ message: 'Sent. We will confirm your payment shortly.' });
}));

// Owner types the 4-digit code the client reads out at pickup.
router.post('/:id/start', role('owner'), ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  if (!bk || bk.owner_id !== req.user.id) return fail(res, 'Booking not found', 404);
  if (bk.status !== 'booked') return fail(res, 'Trip cannot be started', 409);
  if (String((req.body || {}).code || '') !== bk.start_code) {
    await audit(req, req.user, 'wrong_start_code', { booking_id: bk.id });
    return fail(res, 'Wrong start code', 403);
  }
  await db.query(`UPDATE bookings SET status='in_progress', started_at=now(), updated_at=now() WHERE id=$1`, [bk.id]);
  await audit(req, req.user, 'trip_started', { booking_id: bk.id });
  await notify(bk.client_id, { type: 'trip_started', title: 'Your trip has started', body: 'You can follow it live.', link: `/bookings/${bk.id}` });
  push({ ...bk, status: 'in_progress' });
  res.json({ status: 'in_progress' });
}));

// Trip finished: held money is released and a payout becomes due. Cash trips: commission is owed to Sawari.
router.post('/:id/complete', role('owner', 'admin'), ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  if (!bk || (req.user.role === 'owner' && bk.owner_id !== req.user.id)) return fail(res, 'Booking not found', 404);
  if (!['booked', 'in_progress'].includes(bk.status)) return fail(res, 'Trip cannot be completed', 409);
  await db.tx(async c => {
    await c.query(`UPDATE bookings SET status='completed', completed_at=now(), updated_at=now() WHERE id=$1`, [bk.id]);
    const p = (await c.query('SELECT * FROM payments WHERE booking_id=$1 FOR UPDATE', [bk.id])).rows[0];
    if (p && p.status === 'held') {
      await c.query(`UPDATE payments SET status='released', released_at=now() WHERE id=$1`, [p.id]);
      await c.query(`INSERT INTO payouts(owner_id, payment_id, amount) VALUES ($1,$2,$3)`, [bk.owner_id, p.id, p.owner_amount]);
    } else if (p && p.method === 'cash' && p.status === 'pending') {
      await c.query(`UPDATE payments SET status='cash_collected' WHERE id=$1`, [p.id]);
    }
  });
  await audit(req, req.user, 'trip_completed', { booking_id: bk.id });
  await notify(bk.client_id, { type: 'completed', title: 'Trip completed', body: 'How was it? Please rate the vehicle.', link: `/bookings/${bk.id}` });
  push({ ...bk, status: 'completed' });
  res.json({ status: 'completed' });
}));

router.post('/:id/rate', role('client'), ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  const stars = Number((req.body || {}).rating);
  if (!bk || bk.client_id !== req.user.id) return fail(res, 'Booking not found', 404);
  if (bk.status !== 'completed') return fail(res, 'You can rate after the trip is completed', 409);
  if (bk.rating) return fail(res, 'Already rated', 409);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return fail(res, 'rating must be 1 to 5');
  const review = req.body.review ? String(req.body.review).slice(0, 500) : null;
  if (review && contactBlocked(review)) return fail(res, 'Phone numbers, emails and links are not allowed.', 422);
  await db.query('UPDATE bookings SET rating=$1, review=$2, rated_at=now() WHERE id=$3', [stars, review, bk.id]);
  await audit(req, req.user, 'trip_rated', { booking_id: bk.id, stars });
  await notify(bk.owner_id, { type: 'rated', title: `New ${stars}-star rating`, body: review || '', link: `/bookings/${bk.id}` });
  res.json({ message: 'Thanks for rating' });
}));

// Family tracking link: a new token cancels the old one.
router.post('/:id/share-link', role('client'), ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  if (!bk || bk.client_id !== req.user.id) return fail(res, 'Booking not found', 404);
  if (!['booked', 'in_progress'].includes(bk.status)) return fail(res, 'Trip is not active', 409);
  const token = crypto.randomBytes(16).toString('hex');
  await db.query('UPDATE bookings SET share_token=$1 WHERE id=$2', [token, bk.id]);
  res.json({ share_token: token, url: `/api/track/${token}` });
}));

// ---------- 4. Chat: the only way client and owner talk ----------
router.get('/:id/messages', ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  if (!bk || !canSee(req.user, bk)) return fail(res, 'Booking not found', 404);
  res.json((await db.query(
    `SELECT m.id, m.sender_id, u.full_name AS sender, m.body, m.created_at
     FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.booking_id=$1 ORDER BY m.id`, [bk.id])).rows);
}));

router.post('/:id/messages', role('client', 'owner'), ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  if (!bk || !canSee(req.user, bk)) return fail(res, 'Booking not found', 404);
  if (['cancelled', 'rejected', 'expired'].includes(bk.status)) return fail(res, 'This chat is closed', 409);
  const me = (await db.query('SELECT chat_strikes FROM users WHERE id=$1', [req.user.id])).rows[0];
  if (me.chat_strikes >= 5) return fail(res, 'Chat is restricted on your account. Contact admin.', 403);
  const body = String((req.body || {}).body || '').trim();
  if (!body || body.length > 1000) return fail(res, 'Message must be 1 to 1000 characters');
  if (contactBlocked(body)) {
    await db.query('INSERT INTO chat_flags(booking_id, user_id, body) VALUES ($1,$2,$3)', [bk.id, req.user.id, body]);
    await db.query('UPDATE users SET chat_strikes = chat_strikes + 1 WHERE id=$1', [req.user.id]);
    await audit(req, req.user, 'chat_blocked', { booking_id: bk.id });
    return fail(res, 'Phone numbers, emails and outside links are not allowed. Use Sawari chat.', 422);
  }
  const { rows } = await db.query('INSERT INTO messages(booking_id, sender_id, body) VALUES ($1,$2,$3) RETURNING id, created_at', [bk.id, req.user.id, body]);
  const msg = { id: rows[0].id, bookingId: bk.id, sender_id: req.user.id, sender: req.user.full_name, body, created_at: rows[0].created_at };
  rt.toBooking(bk.id, 'message', msg);                                              // appears instantly for the other side
  const to = other(bk, req.user), link = `/bookings/${bk.id}/chat`;
  const unread = await db.query(`SELECT 1 FROM notifications WHERE user_id=$1 AND type='message' AND link=$2 AND read=false`, [to, link]);
  if (!unread.rows.length) await notify(to, { type: 'message', title: `New message from ${req.user.full_name}`, body: body.slice(0, 80), link });
  res.status(201).json(msg);
}));

// ---------- 5. Location (REST fallback; live updates normally come over Socket.io) ----------
router.get('/:id/location', ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  if (!bk || !canSee(req.user, bk)) return fail(res, 'Booking not found', 404);
  res.json((await db.query('SELECT lat, lng, recorded_at FROM trip_locations WHERE booking_id=$1 ORDER BY recorded_at DESC LIMIT 1', [bk.id])).rows[0] || null);
}));

router.post('/:id/location', role('client', 'owner'), ah(async (req, res) => {
  const bk = await loadBooking(req.params.id);
  if (!bk || !canSee(req.user, bk)) return fail(res, 'Booking not found', 404);
  const out = await recordLocation(bk, req.user, req.body && req.body.lat, req.body && req.body.lng);
  out.error ? fail(res, out.error) : res.json(out);
}));

module.exports = router;
