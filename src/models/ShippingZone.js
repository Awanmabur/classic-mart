import mongoose from 'mongoose';
const { Schema }=mongoose;
const shippingZoneSchema=new Schema({
 publicId:{type:String,required:true,unique:true,immutable:true,index:true},
 country:{type:String,required:true,uppercase:true,minlength:2,maxlength:2,index:true},
 name:{type:String,required:true,trim:true,maxlength:120},
 cities:{type:[String],default:[]},
 standardFeeMinor:{type:Number,required:true,min:0,max:1e12},
 expressFeeMinor:{type:Number,min:0,max:1e12,default:0},
 currency:{type:String,required:true,uppercase:true,minlength:3,maxlength:3},
 standardSlaHours:{type:Number,min:1,max:720,default:120},
 expressSlaHours:{type:Number,min:1,max:240,default:48},
 active:{type:Boolean,default:true,index:true},
 // Share delivery with neighbours: on the chosen weekdays one rider trip
 // carries every shared order in this area, so each buyer pays a lower fee.
 // Orders placed before the cut-off hour (country time) join the next day's
 // trip; later orders join the trip after that.
 sharedDelivery:{
  enabled:{type:Boolean,default:false},
  feeMinor:{type:Number,min:0,max:1e12,default:0},
  weekdays:{type:[{type:Number,min:0,max:6}],default:[]},
  cutoffHour:{type:Number,min:0,max:23,default:18},
 },
},{timestamps:true});
shippingZoneSchema.index({country:1,name:1},{unique:true});
shippingZoneSchema.add({checkoutReadRevision:{type:Number,min:0,select:false}});
export const ShippingZone=mongoose.model('ShippingZone',shippingZoneSchema);
