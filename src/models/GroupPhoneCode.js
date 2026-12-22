import mongoose from 'mongoose';

const { Schema } = mongoose;

// A text-message code that proves a shopper holds the phone number they give
// to join a group. Only keyed hashes are kept, and rows vanish after a day,
// which is also how long they count towards the sending limits.
const schema = new Schema({
  phoneHash: { type: String, required: true, maxlength: 128, index: true },
  // This browser, so a code works only where it was asked for.
  browserHash: { type: String, required: true, maxlength: 128, index: true },
  codeHash: { type: String, required: true, maxlength: 128, select: false },
  // The group, or the product a new group is for.
  target: { type: String, required: true, maxlength: 120 },
  attempts: { type: Number, default: 0, min: 0, max: 10 },
  expiresAt: { type: Date, required: true },
  consumedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now, index: { expires: 24 * 60 * 60 } },
});
schema.index({ browserHash: 1, phoneHash: 1, createdAt: -1 });

export const GroupPhoneCode = mongoose.model('GroupPhoneCode', schema);
