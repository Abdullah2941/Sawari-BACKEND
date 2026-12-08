const db = require('./db');
const rt = require('./realtime');

const lastSaved = new Map();   // bookingId -> time of last database save

// Used by both the REST endpoint and the Socket.io event. Live updates go out instantly,
// but the database only stores one point every 10 seconds so it does not fill up.
async function recordLocation(booking, user, lat, lng) {
  lat = Number(lat); lng = Number(lng);
  if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)) return { error: 'Invalid coordinates' };
  if (!['booked', 'in_progress'].includes(booking.status)) return { error: 'The trip is not active' };
  const point = { bookingId: booking.id, lat, lng, by: user.role, at: new Date().toISOString() };
  rt.toTrip(booking.id, 'location', point);
  const now = Date.now();
  if (now - (lastSaved.get(booking.id) || 0) > 10000) {
    lastSaved.set(booking.id, now);
    await db.query('INSERT INTO trip_locations(booking_id, lat, lng, recorded_by) VALUES ($1,$2,$3,$4)',
      [booking.id, lat, lng, user.id]);
  }
  return { ok: true };
}

module.exports = { recordLocation };
