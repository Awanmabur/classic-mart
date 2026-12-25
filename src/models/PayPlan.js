import mongoose from 'mongoose';

const { Schema } = mongoose;

// Pay in parts: a shopper pays for one item bit by bit into their own Classic
// Wallet, then checks out with the wallet when it is all paid. The money is
// theirs the whole time; the plan only keeps count and sends reminders.
const partSchema = new Schema({
  number: { type: Number, required: true, min: 0, max: 12 },
  dueAt: { type: Date, required: true },
  amountMinor: { type: Number, required: true, min: 1 },
}, { _id: false });

const schema = new Schema({
  publicId: { type: String, required: true, unique: true, immutable: true, index: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true, index: true },
  userPublicId: { type: String, required: true, immutable: true, maxlength: 100 },
  country: { type: String, required: true, uppercase: true, minlength: 2, maxlength: 2, immutable: true },
  currency: { type: String, required: true, uppercase: true, minlength: 3, maxlength: 3, immutable: true },
  productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true, immutable: true },
  productPublicId: { type: String, required: true, immutable: true, maxlength: 100 },
  variantId: { type: Schema.Types.ObjectId, ref: 'ProductVariant', required: true, immutable: true },
  variantPublicId: { type: String, required: true, immutable: true, maxlength: 100 },
  title: { type: String, required: true, trim: true, maxlength: 200 },
  variantTitle: { type: String, trim: true, maxlength: 120, default: '' },
  quantity: { type: Number, required: true, min: 1, max: 5, immutable: true },
  priceMinor: { type: Number, required: true, min: 1, immutable: true },
  totalMinor: { type: Number, required: true, min: 1, immutable: true },
  depositMinor: { type: Number, required: true, min: 1, immutable: true },
  weeks: { type: Number, required: true, enum: [2, 4, 6, 8], immutable: true },
  schedule: { type: [partSchema], required: true },
  status: { type: String, enum: ['awaiting_deposit', 'active', 'ready', 'completed', 'cancelled'], default: 'awaiting_deposit', index: true },
  paidMinor: { type: Number, default: 0, min: 0 },
  lastPaidAt: Date,
  readyAt: Date,
  remindedPart: { type: Number, default: 0, min: 0 },
  orderPublicId: { type: String, maxlength: 100, default: '' },
  completedAt: Date,
  cancelledAt: Date,
}, { timestamps: true, optimisticConcurrency: true });

schema.index({ userId: 1, status: 1, createdAt: -1 });
schema.index({ status: 1, 'schedule.dueAt': 1 });

export const PayPlan = mongoose.model('PayPlan', schema);
