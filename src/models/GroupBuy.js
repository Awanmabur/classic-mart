import mongoose from 'mongoose';

const { Schema } = mongoose;

const memberSchema = new Schema({
  // A hash of the member's account or browser, never shown.
  key: { type: String, required: true, maxlength: 128 },
  userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  name: { type: String, required: true, trim: true, maxlength: 40 },
  // A keyed hash of the phone number that holds this place: one place per
  // number in a group, and one open group per number for a product.
  phoneHash: { type: String, default: '', maxlength: 128 },
  joinedAt: { type: Date, default: Date.now },
  pushSubscriptionId: { type: Schema.Types.ObjectId, ref: 'WebPushSubscription', default: null },
  // The member's own one-time group price, made when the group fills.
  promotionId: { type: Schema.Types.ObjectId, ref: 'SellerPromotion', default: null },
  codeEncrypted: { type: String, default: '', select: false },
}, { _id: false });

// One group of friends buying together. Nobody pays to join: when the group
// fills, each member gets one purchase at the group price for 48 hours.
const schema = new Schema({
  publicId: { type: String, required: true, unique: true, immutable: true, index: true },
  token: { type: String, required: true, unique: true, immutable: true },
  dealId: { type: Schema.Types.ObjectId, ref: 'GroupDeal', required: true, immutable: true, index: true },
  storePublicId: { type: String, required: true, immutable: true },
  productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true, immutable: true },
  productPublicId: { type: String, required: true, immutable: true, index: true },
  country: { type: String, required: true, uppercase: true, minlength: 2, maxlength: 2, immutable: true },
  currency: { type: String, required: true, uppercase: true, maxlength: 3, immutable: true },
  title: { type: String, required: true, maxlength: 200, immutable: true },
  groupPriceMinor: { type: Number, required: true, min: 0, immutable: true },
  regularPriceMinor: { type: Number, required: true, min: 0, immutable: true },
  groupSize: { type: Number, required: true, min: 2, max: 20, immutable: true },
  members: { type: [memberSchema], default: [] },
  status: { type: String, enum: ['open', 'complete', 'expired', 'cancelled'], default: 'open', index: true },
  expiresAt: { type: Date, required: true, index: true },
  completedAt: Date,
  priceUntil: Date,
}, { timestamps: true, optimisticConcurrency: true });
schema.index({ productPublicId: 1, status: 1, expiresAt: 1 });
schema.index({ 'members.userId': 1 });
schema.index({ dealId: 1, 'members.phoneHash': 1 });

export const GroupBuy = mongoose.model('GroupBuy', schema);
