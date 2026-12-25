import mongoose from 'mongoose';

const { Schema } = mongoose;

// One shopper's WhatsApp or SMS conversation with Classic Mart. The phone
// number is kept only as a keyed hash: replies go to the number on the
// incoming message.
const resultSchema = new Schema({
  productId: { type: String, required: true, maxlength: 80 },
  name: { type: String, required: true, maxlength: 180 },
  price: { type: Number, min: 0, default: 0 },
}, { _id: false });

const lineSchema = new Schema({
  productId: { type: String, required: true, maxlength: 80 },
  variantId: { type: String, required: true, maxlength: 80 },
  name: { type: String, required: true, maxlength: 180 },
  price: { type: Number, min: 0, default: 0 },
  quantity: { type: Number, required: true, min: 1, max: 20 },
}, { _id: false });

const schema = new Schema({
  phoneHash: { type: String, required: true, unique: true, immutable: true },
  channel: { type: String, enum: ['whatsapp', 'sms'], default: 'whatsapp', immutable: true },
  country: { type: String, required: true, uppercase: true, minlength: 2, maxlength: 2 },
  language: { type: String, enum: ['en', 'sw', 'lg', 'fr', 'ar'], default: 'en' },
  // Set once the shopper picks a language; until then it follows their words.
  languageChosen: { type: Boolean, default: false },
  lastQuery: { type: String, maxlength: 120, default: '' },
  lastProductId: { type: String, maxlength: 80, default: '' },
  // The options shown last, so a typed "2" picks the second one.
  choices: { type: [{ type: String, maxlength: 200 }], default: [], validate: { validator: rows => rows.length <= 10, message: 'At most 10 choices are kept.' } },
  lastMaxPrice: { type: Number, min: 0, default: null },
  results: { type: [resultSchema], default: [], validate: { validator: rows => rows.length <= 10, message: 'At most 10 results are kept.' } },
  cart: { type: [lineSchema], default: [], validate: { validator: rows => rows.length <= 20, message: 'A chat cart holds at most 20 lines.' } },
  // How many results of the last search were shown, so "more" carries on.
  resultsShown: { type: Number, min: 0, default: 0 },
  // The last few lines said, so the assistant can follow the conversation.
  history: { type: [new Schema({ role: { type: String, enum: ['shopper', 'assistant'], required: true }, text: { type: String, required: true, maxlength: 500 } }, { _id: false })], default: [],
    validate: { validator: rows => rows.length <= 10, message: 'At most 10 lines are kept.' } },
  // Encrypted: the order being finished in the chat, and the name, address
  // and email of the last one so the shopper need not type them again.
  checkout: { type: String, maxlength: 20_000, default: '' },
  saved: { type: String, maxlength: 4000, default: '' },
  messageCount: { type: Number, min: 0, default: 0 },
  windowStartedAt: { type: Date, default: null },
  windowCount: { type: Number, min: 0, default: 0 },
  lastInboundAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true },
}, { timestamps: true });

schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const ShopChat = mongoose.model('ShopChat', schema);
