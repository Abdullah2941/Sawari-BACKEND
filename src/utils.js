const crypto=require('crypto');
const bcrypt=require('bcryptjs');
const jwt=require('jsonwebtoken');
const {User,Notification,AuditLog}=require('./models');
const sign=u=>jwt.sign({id:String(u._id),role:u.role},process.env.JWT_SECRET,{expiresIn:'7d'});
const safe=u=>({id:String(u._id),full_name:u.full_name,email:u.email,role:u.role,status:u.status,phone:u.phone,address:u.address,language:u.language});
const hash=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
async function notify(io,userId,type,title,body='',link=''){
 const n=await Notification.create({user_id:userId,type,title,body,link});
 if(io) io.to('user:'+String(userId)).emit('notification',{id:String(n._id),type,title,body,link});
 return n;
}
async function audit(req,action,details={}){const u=req.user;if(u) await AuditLog.create({user_id:u._id,role:u.role,full_name:u.full_name,email:u.email,action,details,ip:req.ip});}
function publicBooking(b,v,client,owner,role){
 const o={...b.toObject(),id:String(b._id),vehicle_id:String(b.vehicle_id),client_id:String(b.client_id),owner_id:String(b.owner_id),
 vehicle_type:v?.type||'bus',type:v?.type||'bus',plate_number:v?.plate_number||'',client_name:client?.full_name||'',owner_name:owner?.full_name||'',
 payment:{status:b.payment_status||'pending',method:b.payment_method,amount:b.agreed_amount,reference:b.payment_reference||null}};
 if(role!=='client'){delete o.start_code;delete o.share_token;delete o.suggested_amount;delete o.suggestion;}
 if(role==='client'&&!['booked','in_progress'].includes(b.status)){delete o.start_code;delete o.share_token;}
 if(role==='client'){delete o.suggested_amount;delete o.suggestion;}
 return o;
}
module.exports={sign,safe,hash,notify,audit,publicBooking,bcrypt};
