// Socket.io: a permanent two-way connection between the browser and the server.
// The server can PUSH news to the page instantly (new quote, new message, bus location) without the page asking again and again.
const jwt = require('jsonwebtoken');
const db = require('./db');
const rt = require('./realtime');
const { loadBooking, canSee } = require('./bookingUtils');
const { recordLocation } = require('./tracking');

function attach(io) {
  rt.init(io);

  // 1. Every connection must prove who it is with the same login token used for the REST API.
  io.use(async (socket, next) => {
    try {
      const p = jwt.verify(socket.handshake.auth.token, process.env.JWT_SECRET);
      const { rows } = await db.query('SELECT id, role, full_name, status FROM users WHERE id=$1', [p.id]);
      if (!rows[0] || rows[0].status === 'blocked') return next(new Error('unauthorized'));
      socket.user = rows[0];
      next();
    } catch (e) { next(new Error('unauthorized')); }
  });

  io.on('connection', socket => {
    socket.join(`user:${socket.user.id}`);          // personal room: notifications arrive here

    // 2. A page opens a booking: join its room to get live offers, status changes and chat messages.
    socket.on('join-booking', async (bookingId, ack) => {
      const b = await loadBooking(bookingId);
      if (!b || !canSee(socket.user, b)) return ack && ack({ error: 'Not allowed' });
      socket.join(`booking:${b.id}`);
      ack && ack({ ok: true });
    });

    // 3. Same for the live map. Only the client, the vehicle's owner and the admin can watch.
    socket.on('join-trip', async (bookingId, ack) => {
      const b = await loadBooking(bookingId);
      if (!b || !canSee(socket.user, b)) return ack && ack({ error: 'Not allowed' });
      socket.join(`trip:${b.id}`);
      ack && ack({ ok: true });
    });

    // 4. The driver's phone (owner account) or the client sends its position during an active trip.
    socket.on('location', async ({ bookingId, lat, lng } = {}, ack) => {
      try {
        const b = await loadBooking(bookingId);
        if (!b || socket.user.role === 'admin' || !canSee(socket.user, b)) return ack && ack({ error: 'Not allowed' });
        const out = await recordLocation(b, socket.user, lat, lng);
        ack && ack(out);
      } catch (e) { ack && ack({ error: 'Failed' }); }
    });
  });
}

module.exports = { attach };
