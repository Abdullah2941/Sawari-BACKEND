/**
 * Vercel serverless entry point.
 * All /api/* requests are handled by the Express app.
 */
const mongoose = require('mongoose');
const app = require('../src/app');

for (const key of ['MONGODB_URI', 'JWT_SECRET']) {
  const value = process.env[key];
  if (value) process.env[key] = value.trim().replace(/^(['"])(.*)\1$/, '$2');
}

let cached = global.__mongoose;
if (!cached) {
  cached = global.__mongoose = { conn: null, promise: null };
}

async function connectDB() {
  if (cached.conn) return cached.conn;
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is missing. Set it in Vercel Environment Variables.');
  }
  if (!cached.promise) {
    cached.promise = mongoose
      .connect(process.env.MONGODB_URI, { bufferCommands: false })
      .then((m) => {
        console.log('MongoDB connected:', m.connection.name);
        return m;
      });
  }
  cached.conn = await cached.promise;
  return cached.conn;
}

// Seed admin once per cold start (idempotent)
let seeded = false;
async function ensureAdmin() {
  if (seeded) return;
  try {
    await require('../src/seedAdmin')();
    seeded = true;
  } catch (e) {
    console.error('seedAdmin error:', e.message);
  }
}

module.exports = async (req, res) => {
  try {
    await connectDB();
    await ensureAdmin();
  } catch (e) {
    console.error('Startup error:', e.message);
    return res.status(500).json({ error: e.message || 'Database connection failed' });
  }

  // Socket.IO is not available on Vercel serverless — routes that use io still work, notifications just won't push live
  if (!app.get('io')) {
    app.set('io', null);
  }

  return app(req, res);
};
