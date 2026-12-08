const router = require('express').Router();
const db = require('../db');
const { ah, auth, role } = require('../middleware');
const { audit, contactBlocked, notify } = require('../utils');
const { loadBooking, canSee } = require('../bookingUtils');

router.use(auth);
const CATS = ['no_show', 'overcharge', 'vehicle_condition', 'behaviour', 'safety', 'other'];

// Either side of a booking can report a problem. The admin reviews it.
router.post('/', role('client', 'owner'), ah(async (req, res) => {
  const b = req.body || {};
  const bk = await loadBooking(b.booking_id);
  if (!bk || !canSee(req.user, bk)) return res.status(404).json({ error: 'Booking not found' });
  if (!CATS.includes(b.category)) return res.status(400).json({ error: `category must be one of: ${CATS.join(', ')}` });
  const text = String(b.description || '').trim();
  if (text.length < 10 || text.length > 1500) return res.status(400).json({ error: 'Describe the problem in 10 to 1500 characters' });
  const against = req.user.id === bk.client_id ? bk.owner_id : bk.client_id;
  const { rows } = await db.query(
    `INSERT INTO complaints(booking_id, raised_by, against_user, category, description) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [bk.id, req.user.id, against, b.category, text]);
  await audit(req, req.user, 'complaint_raised', { complaint_id: rows[0].id, booking_id: bk.id });
  const admins = (await db.query(`SELECT id FROM users WHERE role='admin'`)).rows;
  for (const a of admins) await notify(a.id, { type: 'complaint', title: 'New complaint', body: `Booking #${bk.id}: ${b.category}`, link: `/admin/complaints/${rows[0].id}` });
  res.status(201).json({ id: rows[0].id, message: 'Complaint received. Admin will review it.' });
}));

router.get('/mine', ah(async (req, res) => {
  res.json((await db.query(
    `SELECT id, booking_id, category, description, status, resolution, created_at, resolved_at
     FROM complaints WHERE raised_by=$1 OR against_user=$1 ORDER BY id DESC`, [req.user.id])).rows);
}));

module.exports = router;
