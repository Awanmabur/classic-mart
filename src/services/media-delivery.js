import { readMediaObject } from './object-storage.js';

export function sendMediaObject(response, object, {
  cacheControl = 'private, no-store',
  contentType = 'image/webp',
  contentDisposition = '',
} = {}) {
  response.setHeader('Cache-Control', cacheControl);
  response.setHeader('Content-Type', contentType || object.contentType || 'application/octet-stream');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (contentDisposition) response.setHeader('Content-Disposition', contentDisposition);
  if (object.etag) response.setHeader('ETag', object.etag);
  return response.send(object.body);
}

export async function sendStoredMedia(response, storageKey, {
  authorize,
  readObject = readMediaObject,
  ...options
} = {}) {
  const object = await readObject(storageKey);
  if (authorize) await authorize(storageKey, object);
  return sendMediaObject(response, object, options);
}
