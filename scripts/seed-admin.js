require('dotenv').config();
const bcrypt = require('bcryptjs');
const db = require('../src/db');
(async () => {
  const email = (process.env.ADMIN_EMAIL || '').toLowerCase();
  const pw = process.env.ADMIN_PASSWORD || '';
  if (!email || pw.length < 10) throw new Error('Set ADMIN_EMAIL and a password of 10+ characters in .env');
  const hash = await bcrypt.hash(pw, 10);
  await db.query(
    `INSERT INTO users(role, full_name, email, password_hash, email_verified, status)
     VALUES ('admin','Admin',$1,$2,true,'active')
     ON CONFLICT (email) DO UPDATE SET password_hash=$2`, [email, hash]);
  console.log('Admin ready:', email);
  await db.pool.end();
})().catch(e => { console.error(e.message); process.exit(1); });
