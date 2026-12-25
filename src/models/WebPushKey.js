import mongoose from 'mongoose';

const { Schema } = mongoose;

// The server's own key pair for signing phone alerts (VAPID). Made once and
// shared by every app instance; the private half is stored encrypted.
const schema = new Schema({
  name: { type: String, required: true, unique: true, immutable: true },
  publicKey: { type: String, required: true, immutable: true },
  privateKeyEncrypted: { type: String, required: true, immutable: true, select: false },
}, { timestamps: true });

export const WebPushKey = mongoose.model('WebPushKey', schema);
