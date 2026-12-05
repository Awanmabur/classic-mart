import { readMediaObject } from './object-storage.js';

const maximumObjectBytes = 512 * 1024;

export function publicCatalogueImageRevision(media) {
  return JSON.stringify([
    media._id, media.storageKey, media.thumbnailStorageKey, media.updatedAt, media.checksumSha256,
  ]);
}

// Cache only bytes. Every request must still confirm current publication.
export function createPublicCatalogueImageCache({
  read = readMediaObject,
  now = Date.now,
  ttlMs = 60_000,
  maxBytes = 32 * 1024 * 1024,
  maxEntries = 512,
} = {}) {
  const entries = new Map();
  const pendingReads = new Map();
  let totalBytes = 0;
  const cacheKey = (key, revision) => JSON.stringify([key, revision]);

  function remove(id, entry) {
    entries.delete(id);
    totalBytes -= entry.object.body.length;
  }

  function get(key, revision) {
    const id = cacheKey(key, revision);
    const entry = entries.get(id);
    if (!entry) return null;
    if (entry.expiresAt <= now()) {
      remove(id, entry);
      return null;
    }
    entries.delete(id);
    entries.set(id, entry);
    return entry.object;
  }

  function load(key, revision) {
    const id = cacheKey(key, revision);
    const pending = pendingReads.get(id);
    if (pending) return pending;
    if (pendingReads.size >= maxEntries) return read(key);
    const reading = read(key).finally(() => pendingReads.delete(id));
    pendingReads.set(id, reading);
    return reading;
  }

  function set(key, revision, object) {
    const bytes = object.body.length;
    if (bytes > Math.min(maxBytes, maximumObjectBytes)) return;
    const id = cacheKey(key, revision);
    const previous = entries.get(id);
    if (previous) remove(id, previous);
    while (entries.size >= maxEntries || totalBytes + bytes > maxBytes) {
      const [oldestId, oldest] = entries.entries().next().value;
      remove(oldestId, oldest);
    }
    entries.set(id, { object, expiresAt: now() + ttlMs });
    totalBytes += bytes;
  }

  return { get, load, set };
}
