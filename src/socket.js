const jwt=require('jsonwebtoken');const {Booking}=require('./models');
function attachSocket(io){
 io.use((socket,next)=>{try{const token=socket.handshake.auth?.token;if(!token)return next(new Error('Authentication required'));socket.user=jwt.verify(token,process.env.JWT_SECRET);next();}catch(e){next(new Error('Invalid token'));}});
 io.on('connection',socket=>{
  socket.join('user:'+socket.user.id);
  socket.on('join-booking',async id=>{const b=await Booking.findById(id);if(b&&(socket.user.role==='admin'||String(b.client_id)===socket.user.id||String(b.owner_id)===socket.user.id))socket.join('booking:'+id);});
  socket.on('join-trip',async id=>{const b=await Booking.findById(id);if(b&&(socket.user.role==='admin'||String(b.client_id)===socket.user.id||String(b.owner_id)===socket.user.id))socket.join('trip:'+id);});
  socket.on('location',async p=>{try{const b=await Booking.findById(p.bookingId);if(!b||!['booked','in_progress'].includes(b.status)||![String(b.client_id),String(b.owner_id)].includes(socket.user.id))return;const loc={lat:Number(p.lat),lng:Number(p.lng),updated_at:new Date()};if(!Number.isFinite(loc.lat)||!Number.isFinite(loc.lng))return;b.last_location=loc;await b.save();io.to('trip:'+p.bookingId).emit('location',{bookingId:String(p.bookingId),...loc});}catch(e){}});
 });
}
module.exports={attachSocket};
