const { Pool, types } = require('pg');
types.setTypeParser(1082, v => v);               // DATE -> 'YYYY-MM-DD' text (no timezone surprises)
types.setTypeParser(1700, v => parseFloat(v));   // NUMERIC -> number (money has 2 decimals, fine at this size)

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const query = (text, params) => pool.query(text, params);

// Run several queries as one all-or-nothing transaction.
async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

module.exports = { query, tx, pool };
