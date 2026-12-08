const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { ah } = require('../middleware');

// PUBLIC (no login): family members open this link to follow a trip. Shows no names, phones or prices.
router.get('/:token', rateLimit({ windowMs: 60 * 1000, max: 60 }), ah(async (req, res) => {
  if (!/^[a-f0-9]{32}$/.test(req.params.token)) return res.status(404).json({ error: 'Link not found' });
  const bk = (await db.query(
    `SELECT b.id, b.status, b.pickup_location, b.destination, b.trip_date, b.updated_at, v.type, v.plate_number
     FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id
     WHERE b.share_token=$1 AND (b.status IN ('booked','in_progress') OR (b.status='completed' AND b.completed_at > now() - interval '24 hours'))`,
    [req.params.token])).rows[0];
  if (!bk) return res.status(404).json({ error: 'This tracking link is no longer active' });
  const loc = (await db.query('SELECT lat, lng, recorded_at FROM trip_locations WHERE booking_id=$1 ORDER BY recorded_at DESC LIMIT 1', [bk.id])).rows[0] || null;
  const masked = bk.plate_number.length > 4 ? bk.plate_number.slice(0, 2) + '***' + bk.plate_number.slice(-2) : bk.plate_number;
  res.json({ status: bk.status, vehicle_type: bk.type, plate: masked, from: bk.pickup_location, to: bk.destination,
             trip_date: bk.trip_date, last_location: loc });
}));

module.exports = router;
