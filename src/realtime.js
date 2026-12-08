// Thin wrapper around Socket.io so routes can push live updates without knowing about sockets.
let io = null;
module.exports = {
  init(instance) { io = instance; },
  toUser(userId, event, data) { if (io) io.to(`user:${userId}`).emit(event, data); },
  toBooking(bookingId, event, data) { if (io) io.to(`booking:${bookingId}`).emit(event, data); },
  toTrip(bookingId, event, data) { if (io) io.to(`trip:${bookingId}`).emit(event, data); }
};
