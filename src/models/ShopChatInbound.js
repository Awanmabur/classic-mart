import mongoose from 'mongoose';

const { Schema } = mongoose;

// Each incoming WhatsApp or SMS message is handled once, even when the
// provider delivers it again. Only the message ID is kept, for a week.
const schema = new Schema({
  messageId: { type: String, required: true, unique: true, immutable: true, maxlength: 200 },
  receivedAt: { type: Date, required: true, default: Date.now },
  expiresAt: { type: Date, required: true },
}, { versionKey: false });

schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const ShopChatInbound = mongoose.model('ShopChatInbound', schema);
