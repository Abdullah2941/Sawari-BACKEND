require('dotenv').config();
const mongoose = require('mongoose');

if (process.env.MONGODB_URI) {
  process.env.MONGODB_URI = process.env.MONGODB_URI.trim().replace(/^(['"])(.*)\1$/, '$2');
}
if (process.env.JWT_SECRET) {
  process.env.JWT_SECRET = process.env.JWT_SECRET.trim().replace(/^(['"])(.*)\1$/, '$2');
}

const app = require('../src/app');

let mongoReady;

async function ensureDatabase() {
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is missing');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters');
  }
  if (mongoose.connection.readyState === 1) return;

  if (!mongoReady) {
    mongoReady = mongoose.connect(process.env.MONGODB_URI).then(async () => {
      await require('../src/seedAdmin')();
    }).catch((error) => {
      mongoReady = undefined;
      throw error;
    });
  }
  await mongoReady;
}

module.exports = async function handler(req, res) {
  try {
    await ensureDatabase();
  } catch (error) {
    console.error('Database initialization failed:', error.message);
    return res.status(500).json({ error: 'Database initialization failed' });
  }
  return app(req, res);
};
