import mongoose from 'mongoose';
const { Schema }=mongoose;
const schema=new Schema({publicId:{type:String,required:true,unique:true,immutable:true,index:true},country:{type:String,required:true,uppercase:true,index:true},name:{type:String,required:true,maxlength:140},city:{type:String,required:true,index:true,maxlength:120},address:{type:String,required:true,maxlength:300},phone:{type:String,maxlength:32,default:''},active:{type:Boolean,default:true,index:true},openingHours:{type:String,maxlength:300,default:''}},{timestamps:true,optimisticConcurrency:true});
schema.index({country:1,city:1,active:1});
// Neighbourhood pickup agents: a local shop that holds parcels for buyers
// nearby. The shop owner applies, the market's administrator approves, and
// the shop earns a fee for each parcel a buyer collects there.
schema.add({
  kind:{type:String,enum:['classic','agent'],default:'classic',index:true},
  agent:{
    type:new Schema({
      userId:{type:Schema.Types.ObjectId,ref:'User',required:true},
      shopType:{type:String,maxlength:80,default:''},
      status:{type:String,enum:['pending','approved','rejected','suspended'],default:'pending'},
      feeMinor:{type:Number,min:0,max:1e12,default:0},
      currency:{type:String,uppercase:true,maxlength:3,default:''},
      appliedAt:{type:Date,default:Date.now},
      decidedAt:Date,
      decidedByUserId:{type:Schema.Types.ObjectId,ref:'User'},
      decisionNote:{type:String,maxlength:500,default:''},
    },{_id:false}),
    default:undefined,
  },
});
schema.index({'agent.userId':1},{unique:true,partialFilterExpression:{kind:'agent'}});
schema.index({country:1,kind:1,'agent.status':1});
schema.add({checkoutReadRevision:{type:Number,min:0,select:false}});
export const PickupPoint=mongoose.model('PickupPoint',schema);
