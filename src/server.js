require('dotenv').config();
const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { Server } = require('socket.io');
const { auth, UPLOAD_DIR } = require('./middleware');
const sockets = require('./sockets');
const jobs = require('./jobs');

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 24) {
  console.error('Set JWT_SECRET (24+ random characters) in .env');
  process.exit(1);
}

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
// Three separate front-end sites (client, owner, admin) may call this API. List them in .env, comma separated.
const origins = (process.env.CLIENT_ORIGIN || 'http://localhost:3001')
  .split(',').map(x => x.trim()).filter(Boolean);
app.use(cors({ origin: origins, credentials: true }));
app.use(express.json({ limit: '100kb' }));

app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/vehicles', require('./routes/vehicles'));
app.use('/api/bookings', require('./routes/bookings'));
app.use('/api/owner', require('./routes/owner'));
app.use('/api/client', require('./routes/client'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/complaints', require('./routes/complaints'));
app.use('/api/track', require('./routes/track'));        // public family tracking link

// Files: vehicle photos and profile pictures for any logged-in user; CNIC, license and plate images for admin only.
app.get('/api/files/:kind/:name', auth, (req, res) => {
  const kind = req.params.kind;
  if (!['public', 'private'].includes(kind)) return res.status(404).end();
  if (kind === 'private' && req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  const file = path.join(UPLOAD_DIR, kind, path.basename(req.params.name));
  fs.existsSync(file) ? res.sendFile(file) : res.status(404).end();
});

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {            // eslint-disable-line no-unused-vars
  if (err.name === 'MulterError' || /Only JPG/.test(err.message)) return res.status(400).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: origins, credentials: true } });
sockets.attach(io);
if (process.env.ENABLE_JOBS !== 'false') jobs.start();

const port = Number(process.env.PORT || 4000);
if (require.main === module) server.listen(port, () => console.log(`API running on port ${port}`));
module.exports = { app, server };
