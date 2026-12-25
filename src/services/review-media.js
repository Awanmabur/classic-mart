import crypto from 'node:crypto';
import mongoose from 'mongoose';
import multer from 'multer';
import { env } from '../config/env.js';
import { AppError } from '../core/errors.js';
import { publicId } from '../core/ids.js';
import { Review } from '../models/index.js';
import { prepareProductImage } from './media.js';
import { scanUpload } from './malware.js';
import { deleteMediaObject, putMediaObject, readMediaObject } from './object-storage.js';

// Photo and video reviews. A buyer adds up to four photos and one short video
// to their new review. Photos are re-encoded, which drops their hidden location
// data. Phone videos carry location in their metadata boxes; those boxes are
// blanked in place before the file is kept. A file is public only while its
// review is published.

export const REVIEW_PHOTOS = 4;
export const REVIEW_VIDEOS = 1;
export const REVIEW_VIDEO_BYTES = 30 * 1024 * 1024;
export const REVIEW_VIDEO_SECONDS = 60;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);
const VIDEO_TYPES = new Set(['video/mp4', 'video/quicktime', 'video/webm']);

export const uploadReviewMedia = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: REVIEW_VIDEO_BYTES, files: 1, fields: 4 },
  fileFilter(_request, file, callback) {
    if (!IMAGE_TYPES.has(file.mimetype) && !VIDEO_TYPES.has(file.mimetype)) {
      return callback(new AppError('Add a photo (JPEG, PNG, WebP or AVIF) or a video (MP4, MOV or WebM).', 422, 'REVIEW_MEDIA_TYPE_INVALID'));
    }
    return callback(null, true);
  },
}).single('file');

// MP4 and MOV files are a tree of boxes. User data ("udta") and metadata
// ("meta") boxes hold the recording place, device and owner. Renaming them to
// "free" keeps every byte offset valid, so the video still plays.
const CONTAINER_BOXES = new Set(['moov', 'trak', 'mdia', 'minf', 'edts', 'dinf', 'stbl']);
export function blankVideoMetadata(buffer) {
  const found = { boxes: 0, blanked: 0, durationSeconds: null, sawMovie: false };
  function walk(start, end, depth) {
    let offset = start;
    while (offset + 8 <= end) {
      let size = buffer.readUInt32BE(offset), header = 8;
      const type = buffer.toString('latin1', offset + 4, offset + 8);
      if (size === 1) {
        if (offset + 16 > end) break;
        const large = buffer.readBigUInt64BE(offset + 8);
        if (large > BigInt(end - offset)) break;
        size = Number(large); header = 16;
      } else if (size === 0) size = end - offset;
      if (size < header || offset + size > end) break;
      found.boxes += 1;
      if (type === 'udta' || type === 'meta') { buffer.write('free', offset + 4, 'latin1'); found.blanked += 1; }
      else if (type === 'mvhd' && size >= header + 32) {
        const version = buffer.readUInt8(offset + header);
        const timescale = buffer.readUInt32BE(offset + header + (version === 1 ? 20 : 12));
        const duration = version === 1 ? Number(buffer.readBigUInt64BE(offset + header + 24)) : buffer.readUInt32BE(offset + header + 16);
        if (timescale > 0) found.durationSeconds = duration / timescale;
      } else if (CONTAINER_BOXES.has(type) && depth < 6) {
        if (type === 'moov') found.sawMovie = true;
        walk(offset + header, offset + size, depth + 1);
      }
      offset += size;
    }
  }
  walk(0, buffer.length, 0);
  return found;
}

function videoKind(buffer) {
  if (buffer.length >= 12 && ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(buffer.toString('latin1', 4, 8))) return 'mp4';
  if (buffer.length >= 4 && buffer.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  return '';
}

async function prepareVideo(file, review) {
  const buffer = Buffer.from(file.buffer);
  const kind = videoKind(buffer);
  if (!kind) throw new AppError('The video could not be read. Record it again or choose an MP4, MOV or WebM file.', 422, 'REVIEW_VIDEO_INVALID');
  await scanUpload(buffer);
  if (kind === 'mp4') {
    const info = blankVideoMetadata(buffer);
    if (!info.sawMovie) throw new AppError('The video could not be read. Record it again or choose an MP4, MOV or WebM file.', 422, 'REVIEW_VIDEO_INVALID');
    if (info.durationSeconds !== null && info.durationSeconds > REVIEW_VIDEO_SECONDS + 0.5) throw new AppError(`Keep the video to ${REVIEW_VIDEO_SECONDS} seconds or less.`, 422, 'REVIEW_VIDEO_TOO_LONG');
  }
  const mimeType = kind === 'webm' ? 'video/webm' : 'video/mp4';
  const storageKey = `review-${review.publicId}/${crypto.randomUUID()}.${kind === 'webm' ? 'webm' : 'mp4'}`;
  await putMediaObject(storageKey, buffer, { contentType: mimeType, cacheControl: 'private, no-store' });
  return { kind: 'video', storageKey, thumbnailStorageKey: '', mimeType, width: 0, height: 0, sizeBytes: buffer.length };
}

async function preparePhoto(file, review) {
  if (file.size > 8 * 1024 * 1024) throw new AppError('Photos can be up to 8 MB.', 422, 'REVIEW_PHOTO_TOO_LARGE');
  const prepared = await prepareProductImage(file, `review-${review.publicId}`);
  return { kind: 'image', storageKey: prepared.storageKey, thumbnailStorageKey: prepared.thumbnailStorageKey, mimeType: prepared.mimeType,
    width: prepared.width, height: prepared.height, sizeBytes: prepared.sizeBytes };
}

// The files follow the review one by one. A review that went live at once takes
// them for a short time, unless staff have already decided on it.
function openForMedia(review) {
  if (review.status === 'pending') return true;
  return !env.approvals.manual && review.status === 'published' && !review.moderatedAt && Date.now() - new Date(review.createdAt).getTime() < 30 * 60_000;
}

// Adds one photo or video to the buyer's own new review.
export async function addReviewMedia(request, reviewId, file) {
  if (!file?.buffer?.length) throw new AppError('Choose a photo or a video.', 422, 'REVIEW_MEDIA_REQUIRED');
  const review = await Review.findOne({ publicId: String(reviewId || '').slice(0, 100), userId: request.user._id }).lean();
  if (!review) throw new AppError('Review not found.', 404, 'REVIEW_NOT_FOUND');
  if (!openForMedia(review)) throw new AppError('Photos and videos can only be added when you send the review.', 409, 'REVIEW_MEDIA_CLOSED');
  const kind = VIDEO_TYPES.has(file.mimetype) ? 'video' : 'image';
  const limit = kind === 'video' ? REVIEW_VIDEOS : REVIEW_PHOTOS;
  if ((review.media || []).filter(row => row.kind === kind).length >= limit) {
    throw new AppError(kind === 'video' ? 'A review can have one video.' : `A review can have up to ${REVIEW_PHOTOS} photos.`, 409, 'REVIEW_MEDIA_FULL');
  }
  const prepared = kind === 'video' ? await prepareVideo(file, review) : await preparePhoto(file, review);
  const entry = { publicId: publicId('rvm'), ...prepared, createdAt: new Date() };
  const saved = await Review.updateOne(mongoose.trusted({ _id: review._id, userId: request.user._id, status: review.status,
    $expr: { $lt: [{ $size: { $filter: { input: { $ifNull: ['$media', []] }, cond: { $eq: ['$$this.kind', kind] } } } }, limit] } }), { $push: { media: entry } });
  if (saved.modifiedCount !== 1) {
    await Promise.all([deleteMediaObject(entry.storageKey), entry.thumbnailStorageKey ? deleteMediaObject(entry.thumbnailStorageKey) : null].filter(Boolean)).catch(() => {});
    throw new AppError('The review changed while the file was uploading. Reload and try again.', 409, 'REVIEW_MEDIA_CONFLICT');
  }
  return { id: entry.publicId, kind: entry.kind };
}

export function reviewMediaHref(reviewPublicId, mediaPublicId, { thumb = false } = {}) {
  return `/reviews/${encodeURIComponent(reviewPublicId)}/media/${encodeURIComponent(mediaPublicId)}${thumb ? '?size=thumb' : ''}`;
}

// A published review as a shopper sees it, with links to its photos and video.
export function publicReviewView(row) {
  return {
    publicId: row.publicId, rating: row.rating, title: row.title, body: row.body, verifiedPurchase: row.verifiedPurchase, publishedAt: row.publishedAt,
    ...(row.createdAt ? { createdAt: row.createdAt } : {}),
    media: (row.media || []).map(media => ({ id: media.publicId, kind: media.kind, src: reviewMediaHref(row.publicId, media.publicId),
      thumb: media.kind === 'image' ? reviewMediaHref(row.publicId, media.publicId, { thumb: true }) : '' })),
  };
}

// Loads one stored file for a review the reader may see: published reviews
// for everyone, a pending one only for its author.
export async function reviewMediaFile(request, reviewId, mediaId, { thumb = false, moderationScope = null } = {}) {
  const review = await Review.findOne({ publicId: String(reviewId || '').slice(0, 100), ...(moderationScope || {}) }).lean();
  const ownPending = review && request.user?._id && String(review.userId) === String(request.user._id);
  if (!review || (!moderationScope && review.status !== 'published' && !ownPending)) throw new AppError('Photo not found.', 404, 'REVIEW_MEDIA_NOT_FOUND');
  const media = (review.media || []).find(row => row.publicId === String(mediaId || ''));
  if (!media) throw new AppError('Photo not found.', 404, 'REVIEW_MEDIA_NOT_FOUND');
  const key = thumb && media.thumbnailStorageKey ? media.thumbnailStorageKey : media.storageKey;
  let stored;
  try { stored = await readMediaObject(key); } catch (error) { if (error.code === 'MEDIA_OBJECT_NOT_FOUND') throw new AppError('Photo not found.', 404, 'REVIEW_MEDIA_NOT_FOUND'); throw error; }
  return { body: stored.body, mimeType: media.mimeType, published: review.status === 'published' };
}

// Sends a stored file, with byte ranges so videos can seek.
export function sendReviewMedia(request, response, file) {
  const total = file.body.length;
  response.set({ 'Content-Type': file.mimeType, 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline', 'Accept-Ranges': 'bytes',
    'Cache-Control': file.published ? 'public, max-age=300' : 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin' });
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.range || ''));
  if (!range || (!range[1] && !range[2])) return response.send(file.body);
  let start = range[1] ? Number(range[1]) : Math.max(0, total - Number(range[2]));
  let end = range[1] && range[2] ? Number(range[2]) : total - 1;
  end = Math.min(end, total - 1);
  if (!Number.isSafeInteger(start) || start > end || start >= total) return response.status(416).set('Content-Range', `bytes */${total}`).end();
  start = Math.max(0, start);
  return response.status(206).set('Content-Range', `bytes ${start}-${end}/${total}`).send(file.body.subarray(start, end + 1));
}
