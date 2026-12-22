import mongoose from 'mongoose';

const { Schema } = mongoose;

// Where the rider is while a parcel is with them, so the buyer can follow it.
// One row per delivery, replaced on each update, removed when the parcel
// leaves the rider's hands, and forgotten 30 minutes after the last update.
const schema = new Schema({
  shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', required: true, unique: true, immutable: true },
  shipmentPublicId: { type: String, required: true, immutable: true },
  orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, immutable: true, index: true },
  orderPublicId: { type: String, required: true, immutable: true, index: true },
  deliveryUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true, index: true },
  country: { type: String, required: true, uppercase: true, minlength: 2, maxlength: 2 },
  lat: { type: Number, required: true, min: -90, max: 90 },
  lng: { type: Number, required: true, min: -180, max: 180 },
  accuracyM: { type: Number, min: 0, max: 100_000, default: 0 },
  headingDeg: { type: Number, min: 0, max: 360, default: null },
  speedKph: { type: Number, min: 0, max: 400, default: null },
  recordedAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
}, { timestamps: true });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RiderLocation = mongoose.model('RiderLocation', schema);
