import mongoose from 'mongoose';

const { Schema } = mongoose;

// An order sent as a gift. The giver pays; the receiver opens a private link,
// chooses where and when to receive it, and never sees a price.
const schema = new Schema({
  publicId: { type: String, required: true, unique: true, immutable: true },
  orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, unique: true, immutable: true },
  orderPublicId: { type: String, required: true, unique: true, immutable: true },
  // The link's secret: a keyed hash to find it, and an encrypted copy so the
  // giver can share the link again from their order.
  tokenHash: { type: String, required: true, unique: true, immutable: true, maxlength: 128 },
  tokenEncrypted: { type: String, required: true, select: false },
  from: { type: String, required: true, trim: true, maxlength: 60 },
  message: { type: String, trim: true, maxlength: 200, default: '' },
  receiverName: { type: String, required: true, trim: true, maxlength: 120 },
  city: { type: String, required: true, trim: true, maxlength: 120 },
  status: { type: String, enum: ['waiting', 'confirmed'], default: 'waiting', index: true },
  // What the receiver chose.
  address: { type: String, trim: true, maxlength: 240, default: '' },
  landmark: { type: String, trim: true, maxlength: 120, default: '' },
  pin: { type: new Schema({ lat: Number, lng: Number, accuracy: Number }, { _id: false }), default: null },
  day: { type: String, maxlength: 10, default: '' },
  window: { type: String, enum: ['', 'morning', 'afternoon', 'evening', 'any'], default: '' },
  otherPhone: { type: String, maxlength: 32, default: '' },
  riderNote: { type: String, trim: true, maxlength: 200, default: '' },
  // A different size or colour, asked of the seller in words; never swapped automatically.
  optionRequest: { type: String, trim: true, maxlength: 160, default: '' },
  confirmedAt: Date,
  remindedAt: Date,
}, { timestamps: true, optimisticConcurrency: true });

export const GiftOrder = mongoose.model('GiftOrder', schema);
