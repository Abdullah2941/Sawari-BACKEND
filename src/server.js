require('dotenv').config();
const http = require('http');
const mongoose = require('mongoose');
const { Server } = require('socket.io');
const app = require('./app');
const { attachSocket } = require('./socket');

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
  const origins = (process.env.CLIENT_ORIGIN || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

  const io = new Server(server, {
    cors: { origin: origins.length ? origins : true, methods: ['GET', 'POST'], credentials: true }
  });
  attachSocket(io);
  app.set('io', io);

  server.listen(PORT, () => {
    console.log(`Sawari API + Socket.IO listening on http://localhost:${PORT}`);
  });
}

start().catch((e) => {
  console.error('Startup failed:', e.message);
  process.exit(1);
});
