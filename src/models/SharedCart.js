import mongoose from 'mongoose';

const { Schema } = mongoose;

// A read-only copy of a shopper's cart that someone else can open and pay for.
// The link carries a random token; only its keyed hash is stored here.
const itemSchema = new Schema({
  productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
  variantId: { type: Schema.Types.ObjectId, ref: 'ProductVariant', required: true },
  quantity: { type: Number, required: true, min: 1, max: 99 },
}, { _id: false });

const recipientSchema = new Schema({
  fullName: { type: String, trim: true, maxlength: 120, default: '' },
  phone: { type: String, trim: true, maxlength: 32, default: '' },
  address: { type: String, trim: true, maxlength: 240, default: '' },
  city: { type: String, trim: true, maxlength: 120, default: '' },
  note: { type: String, trim: true, maxlength: 500, default: '' },
}, { _id: false });

const schema = new Schema({
  publicId: { type: String, required: true, unique: true, immutable: true, index: true },
  tokenHash: { type: String, required: true, unique: true, immutable: true, index: true },
  country: { type: String, required: true, uppercase: true, minlength: 2, maxlength: 2, immutable: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
  items: { type: [itemSchema], default: [], validate: { validator: rows => rows.length > 0 && rows.length <= 50, message: 'A shared cart holds 1 to 50 items.' } },
  // Where the cart was made: a shopper asking someone to pay, or the shopper's
  // own cart from a WhatsApp or SMS chat, opened on the site to pay.
  source: { type: String, enum: ['share', 'whatsapp', 'sms'], default: 'share', immutable: true },
  requesterName: { type: String, trim: true, maxlength: 60, default: '' },
  message: { type: String, trim: true, maxlength: 280, default: '' },
  deliverTo: { type: recipientSchema, default: null },
  openCount: { type: Number, default: 0, min: 0 },
  claimCount: { type: Number, default: 0, min: 0 },
  expiresAt: { type: Date, required: true },
}, { timestamps: true });

schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const SharedCart = mongoose.model('SharedCart', schema);
