import mongoose from 'mongoose';

const { Schema } = mongoose;

// How often a shopper can ask to be reminded to buy something again.
export const REPEAT_REMINDER_INTERVALS = Object.freeze([7, 14, 30, 60]);

const schema = new Schema({
  publicId: { type: String, required: true, unique: true, immutable: true, index: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true, index: true },
  country: { type: String, required: true, uppercase: true, minlength: 2, maxlength: 2 },
  productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
  productPublicId: { type: String, required: true, maxlength: 100 },
  variantId: { type: Schema.Types.ObjectId, ref: 'ProductVariant', required: true, immutable: true },
  variantPublicId: { type: String, required: true, maxlength: 100 },
  title: { type: String, required: true, trim: true, maxlength: 220 },
  quantity: { type: Number, min: 1, max: 99, default: 1 },
  intervalDays: { type: Number, required: true, enum: REPEAT_REMINDER_INTERVALS },
  status: { type: String, enum: ['active', 'paused'], default: 'active', index: true },
  nextDueAt: { type: Date, required: true },
  lastSentAt: Date,
  sentCount: { type: Number, min: 0, default: 0 },
}, { timestamps: true, optimisticConcurrency: true });

schema.index({ userId: 1, variantId: 1 }, { unique: true });
schema.index({ status: 1, nextDueAt: 1 });

export const RepeatReminder = mongoose.model('RepeatReminder', schema);
