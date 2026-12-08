require('dotenv').config();
const fs = require('fs');
const path = require('path');
const db = require('../src/db');
(async () => {
  if (process.argv.includes('--reset')) {          // development only: wipes everything
    if (process.env.NODE_ENV === 'production') throw new Error('Refusing to reset in production');
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    console.log('Old tables removed.');
  }
  await db.query(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  console.log('Database tables are ready.');
  await db.pool.end();
})().catch(e => { console.error(e.message); process.exit(1); });
