import mongoose from 'mongoose';

const { Schema } = mongoose;

// A seller's group price: when enough shoppers join one group, each of them
// can buy one item at this price for a short time.
const schema = new Schema({
  publicId: { type: String, required: true, unique: true, immutable: true, index: true },
  storeId: { type: Schema.Types.ObjectId, ref: 'Store', required: true, immutable: true, index: true },
  storePublicId: { type: String, required: true, immutable: true },
  country: { type: String, required: true, uppercase: true, minlength: 2, maxlength: 2, immutable: true },
  currency: { type: String, required: true, uppercase: true, maxlength: 3, immutable: true },
  productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true, immutable: true },
  productPublicId: { type: String, required: true, immutable: true, index: true },
  title: { type: String, required: true, maxlength: 200 },
  groupPriceMinor: { type: Number, required: true, min: 0, max: 2_000_000_000 },
  groupSize: { type: Number, required: true, min: 2, max: 20 },
  windowHours: { type: Number, required: true, enum: [24, 48, 72] },
  status: { type: String, enum: ['active', 'paused', 'ended'], default: 'active', index: true },
  groupsStarted: { type: Number, min: 0, default: 0 },
  groupsCompleted: { type: Number, min: 0, default: 0 },
  createdByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
}, { timestamps: true, optimisticConcurrency: true });
schema.index({ storeId: 1, status: 1, createdAt: -1 });
// One live group price per product.
schema.index({ productId: 1 }, { unique: true, partialFilterExpression: { status: { $in: ['active', 'paused'] } } });

export const GroupDeal = mongoose.model('GroupDeal', schema);
