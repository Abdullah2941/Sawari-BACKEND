const mongoose = require('mongoose');
const opts = { timestamps: true, strict: false };
const userSchema = new mongoose.Schema({
  full_name:{type:String,required:true}, email:{type:String,required:true,lowercase:true,trim:true,unique:true,index:true},
  password_hash:{type:String,required:true}, role:{type:String,enum:['client','owner','admin'],required:true},
  phone:String,address:String,status:{type:String,default:'pending'},email_verified:{type:Boolean,default:false},
  otp_hash:String,otp_expires:Date,reset_hash:String,reset_expires:Date,language:{type:String,default:'en'},
  father_name:String,cnic:String,license_no:String,cnic_image:String,license_image:String,
  chat_strikes:{type:Number,default:0},profile_pic:String,banner:String
},opts);
const vehicleSchema = new mongoose.Schema({
  owner_id:{type:mongoose.Schema.Types.ObjectId,ref:'User',index:true},type:{type:String,enum:['bus','van','car']},
  plate_number:{type:String,index:true},seats:Number,description:String,has_ac:Boolean,has_sound:Boolean,
  photos:[String],status:{type:String,default:'pending'},excise_verified:{type:Boolean,default:false},
  registered_owner_name:String,plate_image:String,fitness_expiry:Date,insurance_expiry:Date,
  per_km:Number,per_day:Number,min_charge:Number,fixed_routes:[mongoose.Schema.Types.Mixed]
},opts);
const bookingSchema = new mongoose.Schema({
  vehicle_id:{type:mongoose.Schema.Types.ObjectId,ref:'Vehicle',index:true},client_id:{type:mongoose.Schema.Types.ObjectId,ref:'User',index:true},
  owner_id:{type:mongoose.Schema.Types.ObjectId,ref:'User',index:true},trip_date:Date,days:{type:Number,default:1},
  pickup_time:String,passengers:Number,pickup_location:String,destination:String,distance_km:Number,payment_method:String,
  notes:String,status:{type:String,default:'requested'},agreed_amount:Number,latest_offer:Number,latest_offer_by:String,
  suggested_amount:Number,suggestion:mongoose.Schema.Types.Mixed,start_code:String,share_token:String,
  payment_status:String,payment_reference:String,rating:Number,review:String,started_at:Date,completed_at:Date,
  last_location:mongoose.Schema.Types.Mixed
},opts);
const offerSchema = new mongoose.Schema({booking_id:{type:mongoose.Schema.Types.ObjectId,index:true},by_role:String,by_user:String,amount:Number,note:String,status:{type:String,default:'open'}},opts);
const messageSchema = new mongoose.Schema({booking_id:{type:mongoose.Schema.Types.ObjectId,index:true},sender_id:String,sender:String,body:String},opts);
const notificationSchema = new mongoose.Schema({user_id:{type:mongoose.Schema.Types.ObjectId,index:true},type:String,title:String,body:String,link:String,read:{type:Boolean,default:false}},opts);
const complaintSchema = new mongoose.Schema({booking_id:mongoose.Schema.Types.ObjectId,raised_by:mongoose.Schema.Types.ObjectId,against:mongoose.Schema.Types.ObjectId,category:String,description:String,status:{type:String,default:'open'}},opts);
const driverSchema = new mongoose.Schema({owner_id:mongoose.Schema.Types.ObjectId,full_name:String,cnic:String,phone:String,license_no:String,license_expiry:Date,monthly_salary:Number,vehicle_id:mongoose.Schema.Types.ObjectId,payments:[mongoose.Schema.Types.Mixed]},opts);
const paymentSchema = new mongoose.Schema({booking_id:mongoose.Schema.Types.ObjectId,owner_id:mongoose.Schema.Types.ObjectId,client_id:mongoose.Schema.Types.ObjectId,amount:Number,commission:Number,method:String,reference:String,status:{type:String,default:'pending'},held:Boolean,commission_settled:Boolean},opts);
const auditSchema = new mongoose.Schema({user_id:mongoose.Schema.Types.ObjectId,role:String,full_name:String,email:String,action:String,details:mongoose.Schema.Types.Mixed,ip:String},opts);
const model=(n,s)=>mongoose.models[n]||mongoose.model(n,s);
module.exports={User:model('User',userSchema),Vehicle:model('Vehicle',vehicleSchema),Booking:model('Booking',bookingSchema),Offer:model('Offer',offerSchema),Message:model('Message',messageSchema),Notification:model('Notification',notificationSchema),Complaint:model('Complaint',complaintSchema),Driver:model('Driver',driverSchema),Payment:model('Payment',paymentSchema),AuditLog:model('AuditLog',auditSchema)};
