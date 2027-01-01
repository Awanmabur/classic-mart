import mongoose from 'mongoose';

const { Schema } = mongoose;

const storeSchema = new Schema(
  {
    publicId: {
      type: String,
      required: true,
      unique: true,
      immutable: true,
      index: true,
    },
    ownerUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
      index: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 140 },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 100,
      index: true,
    },
    description: { type: String, trim: true, maxlength: 1_500, default: '' },
    country: {
      type: String,
      required: true,
      uppercase: true,
      minlength: 2,
      maxlength: 2,
      index: true,
    },
    currency: {
      type: String,
      required: true,
      uppercase: true,
      minlength: 3,
      maxlength: 3,
    },
    operations: {
      primaryCategory: { type: String, trim: true, maxlength: 100, default: '' },
      pickupCity: { type: String, trim: true, maxlength: 120, default: '' },
      supportEmail: { type: String, trim: true, lowercase: true, maxlength: 254, default: '' },
      supportPhone: { type: String, trim: true, maxlength: 32, default: '' },
      fulfillmentMode: { type: String, enum: ['merchant', 'warehouse', 'hybrid'], default: 'merchant' },
    },
    status: {
      type: String,
      enum: ['pending_verification', 'verified', 'suspended', 'closed'],
      default: 'pending_verification',
      index: true,
    },
    verifiedAt: Date,
    // Opened without a staff check of the seller's documents.
    autoApproved: { type: Boolean },
    suspendedAt: Date,
    suspensionReason: { type: String, maxlength: 1000, default: '' },
    suspendedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, optimisticConcurrency: true },
);

storeSchema.index({ country: 1, status: 1, createdAt: -1 });

storeSchema.add({ moderationEvidenceReadRevision: { type: Number, min: 0, select: false } });
storeSchema.add({ checkoutReadRevision: { type: Number, min: 0, select: false } });
// Seller trust score, measured by the worker from parcels, returns, reviews
// and answered questions. See src/services/seller-trust.js.
storeSchema.add({ trust: { type: new Schema({
  score: { type: Number, min: 0, max: 100, default: null },
  level: { type: String, enum: ['new', 'fair', 'good', 'very_good', 'excellent'], default: 'new' },
  deliveredOrders: { type: Number, min: 0, default: 0 },
  shippedTracked: { type: Number, min: 0, default: 0 },
  onTimePct: { type: Number, min: 0, max: 100, default: null },
  ratingAverage: { type: Number, min: 0, max: 5, default: null },
  ratingCount: { type: Number, min: 0, default: 0 },
  problemReturnPct: { type: Number, min: 0, max: 100, default: null },
  questionsTracked: { type: Number, min: 0, default: 0 },
  answerPct: { type: Number, min: 0, max: 100, default: null },
  computedAt: Date,
}, { _id: false }), default: undefined } });
storeSchema.index({ status: 1, 'trust.computedAt': 1 });

export const Store = mongoose.model('Store', storeSchema);
