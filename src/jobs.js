// Small background jobs that run by themselves every hour (no outside tool needed).
const db = require('./db');
const { notify } = require('./utils');

// Same reminder is sent only once a week.
async function remind(userId, key, title, body) {
  const seen = await db.query(
    `SELECT 1 FROM notifications WHERE user_id=$1 AND type='expiry' AND link=$2 AND created_at > now() - interval '7 days'`, [userId, key]);
  if (!seen.rows.length) await notify(userId, { type: 'expiry', title, body, link: key });
}

async function run() {
  // 1. Quote requests nobody answered for 3 days are closed.
  const old = await db.query(
    `UPDATE bookings SET status='expired', updated_at=now()
     WHERE status IN ('requested','quoted','countered') AND updated_at < now() - interval '3 days'
     RETURNING id, client_id`);
  for (const b of old.rows)
    await notify(b.client_id, { type: 'expired', title: 'Quote request expired', body: 'No agreement was reached in time.', link: `/bookings/${b.id}` });

  // 2. Documents that expire within 14 days.
  const soon = "CURRENT_DATE + 14";
  for (const u of (await db.query(`SELECT id, license_expiry FROM users WHERE role='owner' AND license_expiry <= ${soon}`)).rows)
    await remind(u.id, `expiry:user:${u.id}`, 'Your driving license expires soon', `Expiry date: ${u.license_expiry}`);
  for (const d of (await db.query(`SELECT id, owner_id, full_name, license_expiry FROM drivers WHERE active AND license_expiry <= ${soon}`)).rows)
    await remind(d.owner_id, `expiry:driver:${d.id}`, `Driver license expires: ${d.full_name}`, `Expiry date: ${d.license_expiry}`);
  for (const v of (await db.query(`SELECT id, owner_id, plate_number, fitness_expiry, insurance_expiry FROM vehicles
                                   WHERE fitness_expiry <= ${soon} OR insurance_expiry <= ${soon}`)).rows) {
    if (v.fitness_expiry && v.fitness_expiry <= new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10))
      await remind(v.owner_id, `expiry:fitness:${v.id}`, `Fitness certificate expires: ${v.plate_number}`, `Expiry date: ${v.fitness_expiry}`);
    if (v.insurance_expiry && v.insurance_expiry <= new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10))
      await remind(v.owner_id, `expiry:insurance:${v.id}`, `Insurance expires: ${v.plate_number}`, `Expiry date: ${v.insurance_expiry}`);
  }
}

function start() {
  const tick = () => run().catch(e => console.error('job failed:', e.message));
  setTimeout(tick, 5000);
  setInterval(tick, 60 * 60 * 1000);
}

module.exports = { start, run };
