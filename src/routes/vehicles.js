const router = require('express').Router();
const db = require('../db');
const { upload, ah, auth, role } = require('../middleware');
const { audit, normPlate } = require('../utils');

const fail = (res, msg, code = 400) => res.status(code).json({ error: msg });
const bool = v => v === true || v === 'true' || v === '1' || v === 'on';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PHOTOS = upload.fields([{ name: 'plate_image', maxCount: 1 }, { name: 'photos', maxCount: 8 }]);

// Public listing never contains a price or any phone number.
const LIST_SQL = `
  SELECT v.id, v.type, v.plate_number, v.seats, v.description, v.has_ac, v.has_sound, v.photos, v.verified_at,
         u.full_name AS owner_name,
         COALESCE(ROUND(AVG(b.rating), 1), 0) AS rating, COUNT(b.rating)::int AS rating_count,
         COUNT(b.id) FILTER (WHERE b.status = 'completed')::int AS completed_trips
  FROM vehicles v
  JOIN users u ON u.id = v.owner_id
  LEFT JOIN bookings b ON b.vehicle_id = v.id`;

router.get('/', auth, ah(async (req, res) => {
  const w = [`v.status = 'verified'`, `u.status = 'active'`], p = [];
  const add = (sql, val) => { p.push(val); w.push(sql.replace('?', '$' + p.length)); };
  if (['bus', 'car', 'van'].includes(req.query.type)) add('v.type = ?', req.query.type);
  if (req.query.ac === 'true') w.push('v.has_ac = true');
  if (req.query.sound === 'true') w.push('v.has_sound = true');
  if (Number(req.query.min_seats) > 0) add('v.seats >= ?', Number(req.query.min_seats));
  if (DATE.test(req.query.date || '')) add(
    `NOT EXISTS (SELECT 1 FROM booking_days d WHERE d.vehicle_id = v.id AND d.day = ?)`, req.query.date);
  const { rows } = await db.query(
    `${LIST_SQL} WHERE ${w.join(' AND ')} GROUP BY v.id, u.full_name ORDER BY rating DESC, v.id DESC LIMIT 100`, p);
  res.json(rows);
}));

router.get('/mine', auth, role('owner'), ah(async (req, res) => {
  const { rows } = await db.query(
    `${LIST_SQL} WHERE v.owner_id = $1 GROUP BY v.id, u.full_name ORDER BY v.id DESC`, [req.user.id]);
  const full = await db.query(
    `SELECT id, status, registered_owner_name, plate_image, excise_note, fitness_expiry, insurance_expiry
     FROM vehicles WHERE owner_id=$1`, [req.user.id]);
  const extra = Object.fromEntries(full.rows.map(r => [r.id, r]));
  res.json(rows.map(r => ({ ...r, ...extra[r.id] })));
}));

router.get('/favorites/mine', auth, role('client'), ah(async (req, res) => {
  const { rows } = await db.query(
    `${LIST_SQL} JOIN favorites f ON f.vehicle_id = v.id AND f.client_id = $1
     WHERE v.status = 'verified' GROUP BY v.id, u.full_name`, [req.user.id]);
  res.json(rows);
}));

router.get('/:id', auth, ah(async (req, res) => {
  const id = Number(req.params.id);
  const { rows } = await db.query(`${LIST_SQL} WHERE v.id = $1 GROUP BY v.id, u.full_name`, [id]);
  const v = rows[0];
  if (!v) return fail(res, 'Vehicle not found', 404);
  const raw = (await db.query(
    `SELECT owner_id, status, registered_owner_name, plate_image, excise_note, fitness_expiry, insurance_expiry
     FROM vehicles WHERE id=$1`, [id])).rows[0];
  const privileged = req.user.role === 'admin' || raw.owner_id === req.user.id;
  if (!privileged && raw.status !== 'verified') return fail(res, 'Vehicle not found', 404);
  const booked = await db.query(
    `SELECT day FROM booking_days WHERE vehicle_id=$1 AND day >= CURRENT_DATE ORDER BY day`, [id]);
  const reviews = await db.query(
    `SELECT b.rating, b.review, b.rated_at, c.full_name AS client_name
     FROM bookings b JOIN users c ON c.id = b.client_id
     WHERE b.vehicle_id=$1 AND b.rating IS NOT NULL ORDER BY b.rated_at DESC LIMIT 10`, [id]);
  const out = { ...v, excise_verified: raw.status === 'verified', booked_dates: booked.rows.map(r => r.day), reviews: reviews.rows };
  if (privileged) Object.assign(out, raw);
  if (req.user.role === 'client') {
    out.is_favorite = (await db.query('SELECT 1 FROM favorites WHERE client_id=$1 AND vehicle_id=$2', [req.user.id, id])).rows.length > 0;
  }
  res.json(out);
}));

router.get('/:id/availability', auth, ah(async (req, res) => {
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month || '') ? req.query.month : new Date().toISOString().slice(0, 7);
  const { rows } = await db.query(
    `SELECT day FROM booking_days WHERE vehicle_id=$1 AND to_char(day,'YYYY-MM')=$2 ORDER BY day`,
    [Number(req.params.id), month]);
  res.json({ month, booked: rows.map(r => r.day) });
}));

router.post('/:id/favorite', auth, role('client'), ah(async (req, res) => {
  await db.query('INSERT INTO favorites(client_id, vehicle_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.user.id, Number(req.params.id)]);
  res.json({ favorite: true });
}));
router.delete('/:id/favorite', auth, role('client'), ah(async (req, res) => {
  await db.query('DELETE FROM favorites WHERE client_id=$1 AND vehicle_id=$2', [req.user.id, Number(req.params.id)]);
  res.json({ favorite: false });
}));

// Add a vehicle: type, plate number first, then plate picture, registered owner name, features, 4+ photos
router.post('/', auth, role('owner'), PHOTOS, ah(async (req, res) => {
  const b = req.body || {}, f = req.files || {};
  if (!['bus', 'car', 'van'].includes(b.type)) return fail(res, 'type must be bus, car or van');
  if (!b.plate_number || !b.registered_owner_name) return fail(res, 'plate_number and registered_owner_name are required');
  if (!f.plate_image) return fail(res, 'Number plate picture is required');
  if (!f.photos || f.photos.length < 4) return fail(res, 'Upload at least 4 photos of the vehicle');
  const plate = normPlate(b.plate_number);
  if ((await db.query('SELECT 1 FROM blocked_plates WHERE plate_norm=$1', [plate])).rows.length) {
    await audit(req, req.user, 'blocked_plate_attempt', { plate });
    return fail(res, 'This number plate is blocked. Contact admin.', 403);
  }
  try {
    const { rows } = await db.query(
      `INSERT INTO vehicles(owner_id, type, plate_number, plate_norm, plate_image, registered_owner_name,
                            seats, description, has_ac, has_sound, photos, fitness_expiry, insurance_expiry)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [req.user.id, b.type, b.plate_number.trim().toUpperCase(), plate, f.plate_image[0].filename,
       b.registered_owner_name.trim(), b.seats ? Number(b.seats) : null, (b.description || '').slice(0, 600) || null,
       bool(b.has_ac), bool(b.has_sound), f.photos.map(x => x.filename),
       DATE.test(b.fitness_expiry || '') ? b.fitness_expiry : null, DATE.test(b.insurance_expiry || '') ? b.insurance_expiry : null]);
    await audit(req, req.user, 'vehicle_added', { vehicle_id: rows[0].id, plate });
    res.status(201).json({ id: rows[0].id, status: 'pending', message: 'Sent for verification' });
  } catch (e) {
    if (e.code === '23505') return fail(res, 'This number plate is already registered', 409);
    throw e;
  }
}));

// Owner can edit details. Rating is never editable. The plate number cannot change (admin verified it).
router.put('/:id', auth, role('owner'), PHOTOS, ah(async (req, res) => {
  const id = Number(req.params.id);
  const cur = (await db.query('SELECT * FROM vehicles WHERE id=$1 AND owner_id=$2', [id, req.user.id])).rows[0];
  if (!cur) return fail(res, 'Vehicle not found', 404);
  const b = req.body || {}, f = req.files || {};
  const reg = b.registered_owner_name ? b.registered_owner_name.trim() : cur.registered_owner_name;
  const photos = f.photos && f.photos.length >= 4 ? f.photos.map(x => x.filename) : cur.photos;
  const status = reg !== cur.registered_owner_name ? 'pending' : cur.status;   // changing the name repeats the Excise check
  await db.query(
    `UPDATE vehicles SET type=$1, seats=$2, description=$3, has_ac=$4, has_sound=$5, registered_owner_name=$6,
            photos=$7, status=$8, fitness_expiry=$9, insurance_expiry=$10 WHERE id=$11`,
    [['bus', 'car', 'van'].includes(b.type) ? b.type : cur.type,
     b.seats ? Number(b.seats) : cur.seats,
     b.description === undefined ? cur.description : String(b.description).slice(0, 600),
     b.has_ac === undefined ? cur.has_ac : bool(b.has_ac),
     b.has_sound === undefined ? cur.has_sound : bool(b.has_sound),
     reg, photos, status,
     DATE.test(b.fitness_expiry || '') ? b.fitness_expiry : cur.fitness_expiry,
     DATE.test(b.insurance_expiry || '') ? b.insurance_expiry : cur.insurance_expiry, id]);
  await audit(req, req.user, 'vehicle_edited', { vehicle_id: id, reverify: status !== cur.status });
  res.json({ message: 'Saved', status });
}));

// Rate card: private to the owner. Used only to suggest a quote to the owner.
router.get('/:id/rate-card', auth, role('owner'), ah(async (req, res) => {
  const own = await db.query('SELECT 1 FROM vehicles WHERE id=$1 AND owner_id=$2', [Number(req.params.id), req.user.id]);
  if (!own.rows.length) return fail(res, 'Vehicle not found', 404);
  res.json((await db.query('SELECT * FROM rate_cards WHERE vehicle_id=$1', [Number(req.params.id)])).rows[0] || null);
}));

router.put('/:id/rate-card', auth, role('owner'), ah(async (req, res) => {
  const id = Number(req.params.id), b = req.body || {};
  const own = await db.query('SELECT 1 FROM vehicles WHERE id=$1 AND owner_id=$2', [id, req.user.id]);
  if (!own.rows.length) return fail(res, 'Vehicle not found', 404);
  const num = v => (v === undefined || v === null || v === '' ? null : Number(v));
  const routes = Array.isArray(b.fixed_routes) ? b.fixed_routes.slice(0, 50).filter(r => r && r.from && r.to && Number(r.price) > 0)
    .map(r => ({ from: String(r.from).slice(0, 60), to: String(r.to).slice(0, 60), price: Number(r.price), two_way: !!r.two_way })) : [];
  for (const k of ['per_km', 'per_day', 'min_charge', 'waiting_per_hour', 'night_charge'])
    if (num(b[k]) !== null && !(num(b[k]) >= 0)) return fail(res, `${k} must be a positive number`);
  await db.query(
    `INSERT INTO rate_cards(vehicle_id, per_km, per_day, min_charge, waiting_per_hour, night_charge, fixed_routes)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (vehicle_id) DO UPDATE SET per_km=$2, per_day=$3, min_charge=$4, waiting_per_hour=$5,
       night_charge=$6, fixed_routes=$7, updated_at=now()`,
    [id, num(b.per_km), num(b.per_day), num(b.min_charge), num(b.waiting_per_hour), num(b.night_charge), JSON.stringify(routes)]);
  await audit(req, req.user, 'rate_card_saved', { vehicle_id: id });
  res.json({ message: 'Rate card saved' });
}));

module.exports = router;
