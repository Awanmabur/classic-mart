import mongoose from 'mongoose';

const { Schema } = mongoose;

// A browser or installed app that asked for phone alerts. The push endpoint and
// its keys are stored encrypted and found by a keyed hash of the endpoint.
// Signed-in shoppers are linked by account; guests by the orders and product
// alerts they made on this device.
const schema = new Schema({
  publicId: { type: String, required: true, unique: true, immutable: true, index: true },
  endpointHash: { type: String, required: true, unique: true, index: true },
  endpointHost: { type: String, required: true, maxlength: 120 },
  subscriptionEncrypted: { type: String, required: true, select: false },
  userId: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  orderPublicIds: { type: [String], default: [] },
  country: { type: String, uppercase: true, minlength: 2, maxlength: 2 },
  language: { type: String, enum: ['en', 'sw', 'lg', 'fr', 'ar'], default: 'en' },
  status: { type: String, enum: ['active', 'invalid', 'revoked'], default: 'active', index: true },
  failureCount: { type: Number, min: 0, max: 50, default: 0 },
  lastSentAt: { type: Date, default: null },
  lastSeenAt: { type: Date, default: Date.now },
  // Forgotten a while after the device stops asking for alerts.
  expiresAt: { type: Date, required: true },
}, { timestamps: true });

schema.index({ orderPublicIds: 1, status: 1 });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const WebPushSubscription = mongoose.model('WebPushSubscription', schema);
