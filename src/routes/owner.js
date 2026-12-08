const router = require('express').Router();
const db = require('../db');
const { ah, auth, role } = require('../middleware');
const { audit } = require('../utils');

router.use(auth, role('owner'));
const fail = (res, msg, code = 400) => res.status(code).json({ error: msg });
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const thisMonth = () => new Date().toISOString().slice(0, 7);

async function ownsVehicle(ownerId, vehicleId) {
  if (!vehicleId) return true;
  const r = await db.query('SELECT 1 FROM vehicles WHERE id=$1 AND owner_id=$2', [vehicleId, ownerId]);
  return r.rows.length > 0;
}

// ---- Drivers and salary ----
router.get('/drivers', ah(async (req, res) => {
  const month = MONTH.test(req.query.month || '') ? req.query.month : thisMonth();
  const { rows } = await db.query(
    `SELECT d.*, v.plate_number,
            EXISTS (SELECT 1 FROM salary_payments s WHERE s.driver_id = d.id AND s.month = $2) AS paid
     FROM drivers d LEFT JOIN vehicles v ON v.id = d.vehicle_id
     WHERE d.owner_id = $1 AND d.active ORDER BY d.id`, [req.user.id, month]);
  const total = rows.reduce((a, r) => a + Number(r.monthly_salary), 0);
  const paid = rows.filter(r => r.paid).reduce((a, r) => a + Number(r.monthly_salary), 0);
  res.json({ month, summary: { payroll: total, paid, pending: total - paid }, drivers: rows });
}));

router.post('/drivers', ah(async (req, res) => {
  const b = req.body || {};
  if (!b.full_name || !(Number(b.monthly_salary) >= 0)) return fail(res, 'full_name and monthly_salary are required');
  if (!(await ownsVehicle(req.user.id, b.vehicle_id))) return fail(res, 'That vehicle is not yours', 403);
  const { rows } = await db.query(
    `INSERT INTO drivers(owner_id, full_name, cnic, phone, license_no, license_expiry, monthly_salary, vehicle_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [req.user.id, b.full_name.trim(), b.cnic || null, b.phone || null, b.license_no || null,
     /^\d{4}-\d{2}-\d{2}$/.test(b.license_expiry || '') ? b.license_expiry : null,
     Number(b.monthly_salary), b.vehicle_id || null]);
  await audit(req, req.user, 'driver_added', { driver_id: rows[0].id });
  res.status(201).json({ id: rows[0].id });
}));

router.put('/drivers/:id', ah(async (req, res) => {
  const b = req.body || {};
  if (!(await ownsVehicle(req.user.id, b.vehicle_id))) return fail(res, 'That vehicle is not yours', 403);
  const r = await db.query(
    `UPDATE drivers SET full_name = COALESCE($1, full_name), cnic = COALESCE($2, cnic),
            phone = COALESCE($3, phone), license_no = COALESCE($4, license_no),
            monthly_salary = COALESCE($5, monthly_salary), vehicle_id = $6,
            license_expiry = COALESCE($9, license_expiry)
     WHERE id=$7 AND owner_id=$8 RETURNING id`,
    [b.full_name || null, b.cnic || null, b.phone || null, b.license_no || null,
     b.monthly_salary === undefined ? null : Number(b.monthly_salary), b.vehicle_id || null,
     Number(req.params.id), req.user.id,
     /^\d{4}-\d{2}-\d{2}$/.test(b.license_expiry || '') ? b.license_expiry : null]);
  if (!r.rows.length) return fail(res, 'Driver not found', 404);
  await audit(req, req.user, 'driver_edited', { driver_id: r.rows[0].id });
  res.json({ message: 'Saved' });
}));

router.delete('/drivers/:id', ah(async (req, res) => {
  const r = await db.query('UPDATE drivers SET active=false, vehicle_id=NULL WHERE id=$1 AND owner_id=$2 RETURNING id',
    [Number(req.params.id), req.user.id]);
  if (!r.rows.length) return fail(res, 'Driver not found', 404);
  await audit(req, req.user, 'driver_removed', { driver_id: r.rows[0].id });
  res.json({ message: 'Removed' });
}));

// Mark a month's salary as paid (this records the payment; the money itself moves outside Sawari for now)
router.post('/drivers/:id/pay', ah(async (req, res) => {
  const month = MONTH.test((req.body || {}).month || '') ? req.body.month : thisMonth();
  const d = (await db.query('SELECT id, monthly_salary FROM drivers WHERE id=$1 AND owner_id=$2 AND active',
    [Number(req.params.id), req.user.id])).rows[0];
  if (!d) return fail(res, 'Driver not found', 404);
  await db.query(
    `INSERT INTO salary_payments(driver_id, owner_id, month, amount) VALUES ($1,$2,$3,$4)
     ON CONFLICT (driver_id, month) DO NOTHING`, [d.id, req.user.id, month, d.monthly_salary]);
  await audit(req, req.user, 'salary_paid', { driver_id: d.id, month, amount: d.monthly_salary });
  res.json({ message: 'Marked as paid', month });
}));

router.delete('/drivers/:id/pay/:month', ah(async (req, res) => {
  const r = await db.query(
    `DELETE FROM salary_payments WHERE driver_id=$1 AND owner_id=$2 AND month=$3 RETURNING driver_id`,
    [Number(req.params.id), req.user.id, req.params.month]);
  if (!r.rows.length) return fail(res, 'No such payment', 404);
  await audit(req, req.user, 'salary_undone', { driver_id: Number(req.params.id), month: req.params.month });
  res.json({ message: 'Payment record removed' });
}));

// ---- Fleet schedule: which vehicle is where, with which driver, when ----
router.get('/fleet', ah(async (req, res) => {
  const vs = (await db.query(
    `SELECT v.id, v.type, v.plate_number, v.status, d.full_name AS driver_name
     FROM vehicles v LEFT JOIN drivers d ON d.vehicle_id = v.id AND d.active
     WHERE v.owner_id = $1 ORDER BY v.id`, [req.user.id])).rows;
  const ids = vs.map(v => v.id);
  const trips = ids.length ? (await db.query(
    `SELECT b.id, b.vehicle_id, b.trip_date, b.days, b.pickup_time, b.pickup_location, b.destination, b.status,
            u.full_name AS client_name
     FROM bookings b JOIN users u ON u.id = b.client_id
     WHERE b.vehicle_id = ANY($1) AND b.status IN ('booked','in_progress') AND (b.trip_date + (b.days - 1)) >= CURRENT_DATE
     ORDER BY b.trip_date, b.pickup_time`, [ids])).rows : [];
  const locs = trips.length ? (await db.query(
    `SELECT DISTINCT ON (booking_id) booking_id, lat, lng, recorded_at
     FROM trip_locations WHERE booking_id = ANY($1) ORDER BY booking_id, recorded_at DESC`,
    [trips.map(t => t.id)])).rows : [];
  const locBy = Object.fromEntries(locs.map(l => [l.booking_id, l]));
  const today = new Date().toISOString().slice(0, 10);
  res.json(vs.map(v => {
    const mine = trips.filter(t => t.vehicle_id === v.id).map(t => ({ ...t, last_location: locBy[t.id] || null }));
    const now = mine.find(t => t.status === 'in_progress' || (t.trip_date <= today && today <= new Date(new Date(t.trip_date + 'T00:00:00Z').getTime() + (t.days - 1) * 86400000).toISOString().slice(0, 10)));
    return { ...v, state: now ? 'on_trip' : mine.length ? 'booked' : 'free', trips: mine };
  }));
}));

// ---- Dashboard numbers for the owner's screen (stat cards, weekday charts, recent bookings) ----
router.get('/dashboard', ah(async (req, res) => {
  const uid = req.user.id;
  const stats = (await db.query(
    `SELECT
       (SELECT COUNT(*)::int FROM vehicles WHERE owner_id=$1) AS vehicles,
       (SELECT COUNT(*)::int FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id WHERE v.owner_id=$1 AND b.status='booked') AS upcoming_trips,
       (SELECT COUNT(*)::int FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id WHERE v.owner_id=$1 AND b.status IN ('requested','countered')) AS quote_requests,
       (SELECT COALESCE(SUM(d.monthly_salary),0) FROM drivers d WHERE d.owner_id=$1 AND d.active
          AND NOT EXISTS (SELECT 1 FROM salary_payments s WHERE s.driver_id=d.id AND s.month=$2)) AS salary_pending`,
    [uid, thisMonth()])).rows[0];
  const wk = (await db.query(
    `SELECT extract(isodow FROM b.trip_date)::int AS d, COUNT(*)::int AS trips, COALESCE(SUM(b.agreed_amount),0) AS amount
     FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id
     WHERE v.owner_id=$1 AND b.status IN ('booked','in_progress','completed')
       AND b.trip_date BETWEEN CURRENT_DATE - 6 AND CURRENT_DATE GROUP BY 1`, [uid])).rows;
  const trips = [0, 0, 0, 0, 0, 0, 0], earnings = [0, 0, 0, 0, 0, 0, 0];
  wk.forEach(r => { trips[r.d - 1] = r.trips; earnings[r.d - 1] = r.amount; });
  const recent = (await db.query(
    `SELECT b.id, b.status, b.trip_date, b.agreed_amount, c.full_name AS client_name
     FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id JOIN users c ON c.id=b.client_id
     WHERE v.owner_id=$1 ORDER BY b.id DESC LIMIT 4`, [uid])).rows;
  res.json({ stats, weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], trips, earnings, recent });
}));

// ---- Earnings for a month: what was agreed, Sawari's commission, what the owner keeps ----
router.get('/earnings', ah(async (req, res) => {
  const month = MONTH.test(req.query.month || '') ? req.query.month : thisMonth();
  const { rows } = await db.query(
    `SELECT v.plate_number, COUNT(*)::int AS trips, COALESCE(SUM(p.amount),0) AS gross,
            COALESCE(SUM(p.commission),0) AS commission, COALESCE(SUM(p.owner_amount),0) AS net
     FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id JOIN payments p ON p.booking_id=b.id
     WHERE v.owner_id=$1 AND b.status='completed' AND to_char(b.trip_date,'YYYY-MM')=$2
     GROUP BY v.plate_number ORDER BY v.plate_number`, [req.user.id, month]);
  const sum = k => rows.reduce((a, r) => a + r[k], 0);
  res.json({ month, gross: sum('gross'), commission: sum('commission'), net: sum('net'), by_vehicle: rows });
}));

router.get('/payouts', ah(async (req, res) => {
  res.json((await db.query(
    `SELECT po.id, po.amount, po.status, po.reference, po.created_at, po.paid_at, b.id AS booking_id
     FROM payouts po JOIN payments p ON p.id=po.payment_id JOIN bookings b ON b.id=p.booking_id
     WHERE po.owner_id=$1 ORDER BY po.id DESC LIMIT 100`, [req.user.id])).rows);
}));

// Commission the owner still owes Sawari for trips paid in cash
router.get('/commission-due', ah(async (req, res) => {
  const { rows } = await db.query(
    `SELECT b.id AS booking_id, b.trip_date, p.amount, p.commission
     FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN vehicles v ON v.id=b.vehicle_id
     WHERE v.owner_id=$1 AND p.status='cash_collected' ORDER BY b.trip_date`, [req.user.id]);
  res.json({ total: rows.reduce((a, r) => a + r.commission, 0), items: rows });
}));

module.exports = router;
