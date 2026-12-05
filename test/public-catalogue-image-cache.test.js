import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.MEDIA_STORAGE_DRIVER = 'filesystem';
const { ProductMedia } = await import('../src/models/index.js');
const { createPublicCatalogueImageCache } = await import('../src/services/public-catalogue-image-cache.js');
const { default: publicCatalogueMedia } = await import('../src/routes/public-catalogue-media.js');

test('public image bytes are cached only within the revision and capacity limits', async () => {
  const fixture = body => ({ body: Buffer.from(body) });
  let now = 0;
  let reads = 0;
  let fail = true;
  const cache = createPublicCatalogueImageCache({
    read: async () => {
      reads += 1;
      if (fail) throw new Error('storage unavailable');
      return fixture('one');
    },
    now: () => now,
    ttlMs: 10,
    maxBytes: 6,
    maxEntries: 2,
  });
  const first = cache.load('one.webp', 'v1');
  assert.equal(cache.load('one.webp', 'v1'), first);
  await assert.rejects(first, /storage unavailable/);
  fail = false;
  const object = await cache.load('one.webp', 'v1');
  assert.equal(reads, 2);
  cache.set('one.webp', 'v1', object);
  cache.set('two.webp', 'v1', fixture('two'));
  assert.equal(cache.get('one.webp', 'v2'), null);
  assert.equal(cache.get('one.webp', 'v1'), object);
  cache.set('three.webp', 'v1', fixture('123'));
  assert.equal(cache.get('two.webp', 'v1'), null);
  cache.set('huge.webp', 'v1', fixture('exceeds the budget'));
  assert.equal(cache.get('huge.webp', 'v1'), null);
  now = 10;
  assert.equal(cache.get('one.webp', 'v1'), null);
});

test('public image authorization stays current on cache hits, fresh reads, HEAD and HTTP revalidation', async t => {
  const server = express();
  server.use(publicCatalogueMedia);
  server.use((_request, response) => response.status(404).end());
  server.use((error, _request, response, _next) => response.status(error.status || 500).end());
  const route = '/media/catalogue/med_cached_image';
  const thumb = route + '?size=thumb';
  const originalReadFile = fs.readFile;
  const original = Buffer.from('original image bytes');
  let thumbnail = Buffer.from('thumbnail image bytes');
  let published = true;
  let checks = 0;
  let reads = 0;
  let withdrawOnOriginal = false;
  let thumbnailMissing = false;
  let row = {
    _id: 'cache-fixture',
    publicId: 'med_cached_image',
    storageKey: 'fixture/original.webp',
    thumbnailStorageKey: 'fixture/thumbnail.webp',
    checksumSha256: 'a'.repeat(64),
    updatedAt: new Date(0),
    _product: {},
    _category: { restricted: false },
    _store: {},
  };
  t.mock.method(ProductMedia, 'aggregate', async () => {
    checks += 1;
    return published ? [row] : [];
  });
  t.mock.method(fs, 'readFile', async (filename, ...args) => {
    const name = path.basename(String(filename));
    if (name === 'thumbnail.webp') {
      reads += 1;
      if (thumbnailMissing) throw Object.assign(new Error('missing thumbnail'), { code: 'ENOENT' });
      return thumbnail;
    }
    if (name === 'original.webp') {
      reads += 1;
      if (withdrawOnOriginal) published = false;
      return original;
    }
    return originalReadFile(filename, ...args);
  });

  const cold = await request(server).get(thumb).expect(200);
  assert.deepEqual(cold.body, thumbnail);
  assert.match(cold.headers['cache-control'], /^public,/);
  assert.equal(checks, 2);
  assert.equal(reads, 1);

  const warm = await request(server).get(thumb).expect(200);
  assert.deepEqual(warm.body, thumbnail);
  assert.equal(checks, 3);
  assert.equal(reads, 1);
  await request(server).get(thumb).set('If-None-Match', warm.headers.etag).expect(304);
  const head = await request(server).head(thumb).expect(200);
  assert.equal(head.text, undefined);
  assert.equal(head.headers['content-length'], String(thumbnail.length));
  assert.equal(checks, 5);
  assert.equal(reads, 1);

  published = false;
  await request(server).get(thumb).set('If-None-Match', warm.headers.etag).expect(404);
  assert.equal(checks, 6);
  assert.equal(reads, 1);

  published = true;
  withdrawOnOriginal = true;
  await request(server).get(route).expect(404);
  assert.equal(checks, 8);
  assert.equal(reads, 2);

  published = true;
  thumbnail = Buffer.from('new thumbnail bytes using the same storage key');
  row = { ...row, updatedAt: new Date(100) };
  const refreshed = await request(server).get(thumb).set('If-None-Match', warm.headers.etag).expect(200);
  assert.deepEqual(refreshed.body, thumbnail);
  assert.notEqual(refreshed.headers.etag, warm.headers.etag);
  assert.equal(checks, 10);
  assert.equal(reads, 3);

  withdrawOnOriginal = false;
  thumbnailMissing = true;
  row = { ...row, updatedAt: new Date(200) };
  const fallback = await request(server).get(thumb).expect(200);
  assert.deepEqual(fallback.body, original);
  thumbnailMissing = false;
  const restored = await request(server).get(thumb).expect(200);
  assert.deepEqual(restored.body, thumbnail);
  assert.equal(checks, 14);
  assert.equal(reads, 6);
});
