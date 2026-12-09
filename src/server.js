require('dotenv').config();
const http = require('http');
const mongoose = require('mongoose');
const app = require('./app');

const PORT = Number(process.env.PORT || 4000);

async function start() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is missing. Configure .env first.');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters.');
  }
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('MongoDB connected:', mongoose.connection.name);
  await require('./seedAdmin')();

  const server = http.createServer(app);
  server.listen(PORT, () => {
    console.log(`Sawari API listening on http://localhost:${PORT}`);
  });
}

start().catch((e) => {
  console.error('Startup failed:', e.message);
  process.exit(1);
});
