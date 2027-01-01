import mongoose from 'mongoose';

const { Schema } = mongoose;

// A price-drop or back-in-stock alert for a shopper without an account. The
// email is stored encrypted and looked up only by its keyed hash.
const schema = new Schema({
  publicId: { type: String, required: true, unique: true, immutable: true, index: true },
  emailHash: { type: String, required: true, index: true },
  emailCiphertext: { type: String, required: true },
  stopTokenHash: { type: String, required: true, unique: true, index: true },
  productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
  productPublicId: { type: String, required: true },
  country: { type: String, required: true, uppercase: true, minlength: 2, maxlength: 2 },
  type: { type: String, enum: ['price_drop', 'restock'], required: true },
  lastKnownPriceMinor: { type: Number, min: 0 },
  // A phone that also asked for this alert (optional).
  pushSubscriptionId: { type: Schema.Types.ObjectId, ref: 'WebPushSubscription', default: null },
  status: { type: String, enum: ['active', 'triggered', 'cancelled'], default: 'active', index: true },
  triggeredAt: Date,
  expiresAt: { type: Date, required: true },
}, { timestamps: true, optimisticConcurrency: true });

schema.index({ emailHash: 1, productId: 1, type: 1 }, { unique: true });
schema.index({ status: 1, updatedAt: 1 });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const GuestProductAlert = mongoose.model('GuestProductAlert', schema);
