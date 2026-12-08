const db = require('./db');

async function loadBooking(id, c = db) {
  const { rows } = await c.query(
    `SELECT b.*, v.owner_id, v.plate_number, v.type AS vehicle_type,
            cu.full_name AS client_name, ou.full_name AS owner_name
     FROM bookings b
     JOIN vehicles v ON v.id = b.vehicle_id
     JOIN users cu ON cu.id = b.client_id
     JOIN users ou ON ou.id = v.owner_id
     WHERE b.id = $1`, [Number(id)]);
  return rows[0];
}

// Only the client, the owner of that vehicle and the admin may touch a booking.
const canSee = (u, b) => u.role === 'admin' || b.client_id === u.id || b.owner_id === u.id;

// 2026-12-24 + 3 days -> ['2026-12-24','2026-12-25','2026-12-26']
function dayList(start, n) {
  const first = new Date(`${start}T00:00:00Z`).getTime();
  return Array.from({ length: n }, (_, i) => new Date(first + i * 86400000).toISOString().slice(0, 10));
}

module.exports = { loadBooking, canSee, dayList };
