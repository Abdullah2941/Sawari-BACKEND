const router = require('express').Router();
const db = require('../db');
const { ah, auth, role } = require('../middleware');
const { audit, notify } = require('../utils');

router.use(auth, role('admin'));
const fail = (res, msg, code = 400) => res.status(code).json({ error: msg });
const one = async (sql, p) => (await db.query(sql, p)).rows[0];

// ---------- Overview (stat cards, weekday charts, money still to collect or pay) ----------
router.get('/overview', ah(async (req, res) => {
  const stats = await one(`SELECT
    (SELECT COUNT(*)::int FROM users WHERE role='owner') AS owners,
    (SELECT COUNT(*)::int FROM users WHERE role='client') AS clients,
    (SELECT COUNT(*)::int FROM users WHERE role='owner' AND status='pending') AS pending_owners,
    (SELECT COUNT(*)::int FROM vehicles) AS vehicles,
    (SELECT COUNT(*)::int FROM vehicles WHERE status='pending') AS pending_vehicles,
    (SELECT COUNT(*)::int FROM bookings) AS bookings,
    (SELECT COUNT(*)::int FROM bookings WHERE status='completed') AS completed_trips,
    (SELECT COUNT(*)::int FROM complaints WHERE status <> 'resolved') AS open_complaints,
    (SELECT COUNT(DISTINCT user_id)::int FROM chat_flags WHERE reviewed=false) AS flagged_users,
    (SELECT COALESCE(SUM(amount),0) FROM payments WHERE status NOT IN ('refunded')) AS booking_value,
    (SELECT COALESCE(SUM(commission),0) FROM payments WHERE status IN ('released','settled')) AS commission_earned,
    (SELECT COALESCE(SUM(commission),0) FROM payments WHERE status='cash_collected') AS commission_to_collect,
    (SELECT COALESCE(SUM(amount),0) FROM payouts WHERE status='due') AS payouts_due`);
  const wk = (await db.query(
    `SELECT extract(isodow FROM created_at)::int AS d, COUNT(*)::int AS n FROM bookings
     WHERE created_at > now() - interval '7 days' GROUP BY 1`)).rows;
  const trips = [0, 0, 0, 0, 0, 0, 0];
  wk.forEach(r => { trips[r.d - 1] = r.n; });
  const recent = (await db.query(
    `SELECT b.id, b.status, b.trip_date, b.agreed_amount, c.full_name AS client_name
     FROM bookings b JOIN users c ON c.id=b.client_id ORDER BY b.id DESC LIMIT 4`)).rows;
  res.json({ stats, weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], requests_by_weekday: trips, recent });
}));

// ---------- Users ----------
router.get('/users', ah(async (req, res) => {
  const w = [], p = [];
  if (['owner', 'client', 'admin'].includes(req.query.role)) { p.push(req.query.role); w.push(`role=$${p.length}`); }
  if (['pending', 'active', 'blocked'].includes(req.query.status)) { p.push(req.query.status); w.push(`status=$${p.length}`); }
  res.json((await db.query(
    `SELECT id, role, full_name, father_name, cnic, phone, address, email, email_verified, status, chat_strikes,
            cnic_image, license_image, license_expiry, last_login_at, created_at
     FROM users ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC LIMIT 500`, p)).rows);
}));

router.patch('/users/:id/status', ah(async (req, res) => {
  const status = (req.body || {}).status;
  if (!['active', 'blocked'].includes(status)) return fail(res, 'status must be active or blocked');
  const r = await db.query(`UPDATE users SET status=$1 WHERE id=$2 AND role <> 'admin' RETURNING id, full_name`, [status, Number(req.params.id)]);
  if (!r.rows.length) return fail(res, 'User not found', 404);
  await audit(req, req.user, status === 'active' ? 'user_approved' : 'user_blocked', { user_id: r.rows[0].id });
  if (status === 'active') await notify(r.rows[0].id, { type: 'approved', title: 'Your account is approved', body: 'You can now list vehicles.' });
  res.json({ message: `${r.rows[0].full_name} is now ${status}` });
}));

// ---------- Vehicles: verify against Sindh Excise, reject and block ----------
router.get('/vehicles', ah(async (req, res) => {
  const p = [], w = [];
  if (['pending', 'verified', 'rejected'].includes(req.query.status)) { p.push(req.query.status); w.push('v.status=$1'); }
  res.json((await db.query(
    `SELECT v.*, u.full_name AS owner_name, u.cnic AS owner_cnic, u.phone AS owner_phone
     FROM vehicles v JOIN users u ON u.id = v.owner_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
     ORDER BY v.id DESC LIMIT 500`, p)).rows);
}));

router.post('/vehicles/:id/verify', ah(async (req, res) => {
  const note = String((req.body || {}).note || '').slice(0, 300) || null;
  const r = await db.query(
    `UPDATE vehicles SET status='verified', verified_at=now(), verified_by=$1, excise_note=$2
     WHERE id=$3 AND status='pending' RETURNING id, plate_number, owner_id`, [req.user.id, note, Number(req.params.id)]);
  if (!r.rows.length) return fail(res, 'Vehicle not found or not pending', 404);
  await audit(req, req.user, 'vehicle_verified', { vehicle_id: r.rows[0].id, plate: r.rows[0].plate_number });
  await notify(r.rows[0].owner_id, { type: 'vehicle_verified', title: 'Vehicle verified', body: `${r.rows[0].plate_number} is now visible to clients.` });
  res.json({ message: 'Vehicle verified and now visible to clients' });
}));

router.post('/vehicles/:id/reject', ah(async (req, res) => {
  const reason = String((req.body || {}).reason || 'Not verified').slice(0, 300);
  const out = await db.tx(async c => {
    const v = (await c.query(`UPDATE vehicles SET status='rejected', excise_note=$1 WHERE id=$2 RETURNING id, plate_norm, owner_id`,
      [reason, Number(req.params.id)])).rows[0];
    if (!v) return null;
    await c.query(`INSERT INTO blocked_plates(plate_norm, reason, blocked_by) VALUES ($1,$2,$3)
                   ON CONFLICT (plate_norm) DO UPDATE SET reason=$2, blocked_by=$3, blocked_at=now()`, [v.plate_norm, reason, req.user.id]);
    return v;
  });
  if (!out) return fail(res, 'Vehicle not found', 404);
  await audit(req, req.user, 'vehicle_rejected', { vehicle_id: out.id, plate: out.plate_norm, reason });
  await notify(out.owner_id, { type: 'vehicle_rejected', title: 'Vehicle rejected', body: reason });
  res.json({ message: 'Vehicle rejected and plate blocked' });
}));

router.get('/blocked-plates', ah(async (req, res) => {
  res.json((await db.query('SELECT * FROM blocked_plates ORDER BY blocked_at DESC')).rows);
}));

// Only the admin can let a blocked plate come back (it returns to "pending" for a fresh check).
router.delete('/blocked-plates/:plate', ah(async (req, res) => {
  const plate = req.params.plate.toUpperCase();
  const r = await db.query('DELETE FROM blocked_plates WHERE plate_norm=$1 RETURNING plate_norm', [plate]);
  if (!r.rows.length) return fail(res, 'Plate is not blocked', 404);
  await db.query(`UPDATE vehicles SET status='pending' WHERE plate_norm=$1 AND status='rejected'`, [plate]);
  await audit(req, req.user, 'plate_unblocked', { plate });
  res.json({ message: 'Plate unblocked. The vehicle must be verified again.' });
}));

// ---------- Money ----------
router.get('/payments', ah(async (req, res) => {
  res.json((await db.query(
    `SELECT p.*, b.trip_date, v.plate_number, c.full_name AS client_name, o.full_name AS owner_name
     FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN vehicles v ON v.id=b.vehicle_id
     JOIN users c ON c.id=b.client_id JOIN users o ON o.id=v.owner_id ORDER BY p.id DESC LIMIT 500`)).rows);
}));

// Money confirmed (manual transfer now, a gateway later): held until the trip is completed.
router.patch('/payments/:id/held', ah(async (req, res) => {
  const r = await db.query(`UPDATE payments SET status='held' WHERE id=$1 AND status='pending' AND method <> 'cash' RETURNING id, booking_id`, [Number(req.params.id)]);
  if (!r.rows.length) return fail(res, 'Payment not found, not pending, or it is a cash payment', 404);
  await audit(req, req.user, 'payment_held', { payment_id: r.rows[0].id, booking_id: r.rows[0].booking_id });
  res.json({ message: 'Payment is held until the trip is completed' });
}));

// Owner paid Sawari the commission for a cash trip.
router.patch('/payments/:id/commission-settled', ah(async (req, res) => {
  const r = await db.query(`UPDATE payments SET status='settled' WHERE id=$1 AND status='cash_collected' RETURNING id`, [Number(req.params.id)]);
  if (!r.rows.length) return fail(res, 'Payment not found or not waiting for commission', 404);
  await audit(req, req.user, 'commission_settled', { payment_id: r.rows[0].id });
  res.json({ message: 'Commission marked as received' });
}));

router.get('/payouts', ah(async (req, res) => {
  const st = ['due', 'paid'].includes(req.query.status) ? req.query.status : null;
  res.json((await db.query(
    `SELECT po.*, o.full_name AS owner_name, b.id AS booking_id
     FROM payouts po JOIN users o ON o.id=po.owner_id JOIN payments p ON p.id=po.payment_id JOIN bookings b ON b.id=p.booking_id
     ${st ? 'WHERE po.status=$1' : ''} ORDER BY po.id DESC LIMIT 500`, st ? [st] : [])).rows);
}));

router.patch('/payouts/:id/paid', ah(async (req, res) => {
  const ref = String((req.body || {}).reference || '').slice(0, 60) || null;
  const r = await db.query(`UPDATE payouts SET status='paid', paid_at=now(), reference=$1 WHERE id=$2 AND status='due' RETURNING id, owner_id, amount`, [ref, Number(req.params.id)]);
  if (!r.rows.length) return fail(res, 'Payout not found or already paid', 404);
  await audit(req, req.user, 'payout_paid', { payout_id: r.rows[0].id, amount: r.rows[0].amount });
  await notify(r.rows[0].owner_id, { type: 'payout', title: 'Payout sent', body: `PKR ${Number(r.rows[0].amount).toLocaleString('en-PK')} was paid to you.` });
  res.json({ message: 'Payout marked as paid' });
}));

router.get('/salary-payments', ah(async (req, res) => {
  res.json((await db.query(
    `SELECT s.*, d.full_name AS driver_name, o.full_name AS owner_name
     FROM salary_payments s JOIN drivers d ON d.id=s.driver_id JOIN users o ON o.id=s.owner_id ORDER BY s.paid_at DESC LIMIT 500`)).rows);
}));

// ---------- Complaints ----------
router.get('/complaints', ah(async (req, res) => {
  const st = ['open', 'in_review', 'resolved'].includes(req.query.status) ? req.query.status : null;
  res.json((await db.query(
    `SELECT c.*, r.full_name AS raised_by_name, a.full_name AS against_name
     FROM complaints c JOIN users r ON r.id=c.raised_by JOIN users a ON a.id=c.against_user
     ${st ? 'WHERE c.status=$1' : ''} ORDER BY c.id DESC LIMIT 200`, st ? [st] : [])).rows);
}));

router.patch('/complaints/:id', ah(async (req, res) => {
  const { status, resolution } = req.body || {};
  if (!['in_review', 'resolved'].includes(status)) return fail(res, 'status must be in_review or resolved');
  const r = await db.query(
    `UPDATE complaints SET status=$1, resolution=COALESCE($2, resolution), resolved_by=$3,
            resolved_at = CASE WHEN $1='resolved' THEN now() ELSE NULL END WHERE id=$4 RETURNING id, raised_by`,
    [status, resolution ? String(resolution).slice(0, 1000) : null, req.user.id, Number(req.params.id)]);
  if (!r.rows.length) return fail(res, 'Complaint not found', 404);
  await audit(req, req.user, 'complaint_' + status, { complaint_id: r.rows[0].id });
  await notify(r.rows[0].raised_by, { type: 'complaint_update', title: `Your complaint is ${status.replace('_', ' ')}`, body: resolution || '' });
  res.json({ message: 'Updated' });
}));

// ---------- Chats that tried to share a number or link ----------
router.get('/flagged-chats', ah(async (req, res) => {
  res.json((await db.query(
    `SELECT f.id, f.booking_id, f.user_id, u.full_name, u.role, u.chat_strikes, f.body, f.reviewed, f.created_at
     FROM chat_flags f JOIN users u ON u.id=f.user_id ORDER BY f.id DESC LIMIT 200`)).rows);
}));

router.patch('/flagged-chats/:id/reviewed', ah(async (req, res) => {
  await db.query('UPDATE chat_flags SET reviewed=true WHERE id=$1', [Number(req.params.id)]);
  res.json({ message: 'Marked as reviewed' });
}));

router.post('/users/:id/reset-chat-strikes', ah(async (req, res) => {
  await db.query('UPDATE users SET chat_strikes=0 WHERE id=$1', [Number(req.params.id)]);
  await audit(req, req.user, 'chat_strikes_reset', { user_id: Number(req.params.id) });
  res.json({ message: 'Chat strikes reset' });
}));

// ---------- Documents about to expire (licenses, fitness, insurance) ----------
router.get('/expiring-documents', ah(async (req, res) => {
  const days = Math.min(Number(req.query.days) || 30, 180);
  res.json((await db.query(
    `SELECT 'owner_license' AS kind, u.id AS ref_id, u.full_name AS name, u.license_expiry AS expires FROM users u WHERE u.license_expiry <= CURRENT_DATE + $1::int
     UNION ALL SELECT 'driver_license', d.id, d.full_name, d.license_expiry FROM drivers d WHERE d.active AND d.license_expiry <= CURRENT_DATE + $1::int
     UNION ALL SELECT 'vehicle_fitness', v.id, v.plate_number, v.fitness_expiry FROM vehicles v WHERE v.fitness_expiry <= CURRENT_DATE + $1::int
     UNION ALL SELECT 'vehicle_insurance', v.id, v.plate_number, v.insurance_expiry FROM vehicles v WHERE v.insurance_expiry <= CURRENT_DATE + $1::int
     ORDER BY expires`, [days])).rows);
}));

// ---------- Every login and action with its time ----------
router.get('/audit-logs', ah(async (req, res) => {
  const p = [], w = [];
  if (req.query.user_id) { p.push(Number(req.query.user_id)); w.push(`l.user_id=$${p.length}`); }
  if (req.query.action) { p.push(String(req.query.action)); w.push(`l.action=$${p.length}`); }
  const limit = Math.min(Number(req.query.limit) || 200, 1000);
  res.json((await db.query(
    `SELECT l.id, l.created_at, l.role, u.full_name, u.email, l.action, l.details, l.ip
     FROM audit_logs l LEFT JOIN users u ON u.id=l.user_id
     ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY l.id DESC LIMIT ${limit}`, p)).rows);
}));

module.exports = router;
