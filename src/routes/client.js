const router = require('express').Router();
const db = require('../db');
const { ah, auth, role } = require('../middleware');

router.use(auth, role('client'));

router.get('/dashboard', ah(async (req, res) => {
  const uid = req.user.id;
  const stats = (await db.query(
    `SELECT COUNT(*) FILTER (WHERE status='booked')::int AS upcoming_trips,
            COUNT(*) FILTER (WHERE status IN ('requested','quoted','countered'))::int AS open_quotes,
            COUNT(*) FILTER (WHERE status='completed')::int AS completed_trips,
            COALESCE(SUM(agreed_amount) FILTER (WHERE status='completed'),0) AS total_spent
     FROM bookings WHERE client_id=$1`, [uid])).rows[0];
  const needs_action = (await db.query(
    `SELECT id, pickup_location, destination, trip_date FROM bookings WHERE client_id=$1 AND status='quoted' ORDER BY id DESC`, [uid])).rows;
  const unrated = (await db.query(
    `SELECT id, pickup_location, destination FROM bookings WHERE client_id=$1 AND status='completed' AND rating IS NULL ORDER BY id DESC LIMIT 5`, [uid])).rows;
  const next_trip = (await db.query(
    `SELECT b.id, b.trip_date, b.pickup_time, b.pickup_location, b.destination, v.plate_number
     FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id
     WHERE b.client_id=$1 AND b.status='booked' ORDER BY b.trip_date LIMIT 1`, [uid])).rows[0] || null;
  res.json({ stats, quotes_waiting_for_you: needs_action, trips_to_rate: unrated, next_trip });
}));

module.exports = router;
