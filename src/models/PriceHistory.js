import mongoose from 'mongoose';

const { Schema } = mongoose;

// One row per product option per day (UTC): the lowest, highest and latest
// price charged that day, and the "was" price the seller showed. It powers
// the fair price badge and the 30-day price history. Rows expire after 120
// days.
const priceHistorySchema = new Schema({
  variantId: { type: Schema.Types.ObjectId, ref: 'ProductVariant', required: true },
  productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
  currency: { type: String, required: true, uppercase: true, minlength: 3, maxlength: 3 },
  day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  lowMinor: { type: Number, required: true, min: 0 },
  highMinor: { type: Number, required: true, min: 0 },
  lastMinor: { type: Number, required: true, min: 0 },
  compareAtMinor: { type: Number, min: 0, default: 0 },
  expiresAt: { type: Date, required: true },
}, { timestamps: true });

priceHistorySchema.index({ variantId: 1, day: 1 }, { unique: true });
priceHistorySchema.index({ productId: 1, day: -1 });
priceHistorySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const PriceHistory = mongoose.model('PriceHistory', priceHistorySchema);
