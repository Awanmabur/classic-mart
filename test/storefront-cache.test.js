import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createClient } from 'redis';
import { createStorefrontCache } from '../src/services/storefront-cache.js';

const uganda = { code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG' };
const kenya = { code: 'KE', name: 'Kenya', currency: 'KES', locale: 'en-KE' };
const publishedAt = new Date('2026-11-01T10:00:00Z');

function catalogue(country, stock) {
  return {
    country,
    products: [{ id: `prd_${country.code.toLowerCase()}`, publishedAt, seller: { verifiedAt: publishedAt }, stock }],
    categories: [],
    brands: [],
    sellers: [{ verifiedAt: publishedAt, reviewScoreTotal: undefined }],
  };
}

function cache(load, overrides = {}) {
  return createStorefrontCache({ ready: () => false, getClient: () => null, database: randomUUID(), build: 'fixture', load, ...overrides });
}

test('local catalogue fallback coalesces requests and cannot repopulate with a pre-invalidation load', async () => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  let loads = 0;
  const storefront = cache(() => (++loads === 1 ? first.promise : second.promise));
  const old = storefront.get(uganda);
  assert.equal(storefront.get(uganda), old);
  storefront.invalidate();
  const fresh = storefront.get(uganda);
  assert.equal(loads, 2);
  second.resolve(catalogue(uganda, 0));
  assert.equal((await fresh).products[0].stock, 0);
  first.resolve(catalogue(uganda, 8));
  assert.equal((await old).products[0].stock, 8);
  assert.equal((await storefront.get(uganda)).products[0].stock, 0);
});

test('a stalled Redis command falls back to Mongo and does not delay the next local read', async () => {
  const stalled = Promise.withResolvers();
  let requests = 0;
  const client = { isReady: true, withCommandOptions: () => client, sendCommand: () => { requests += 1; return stalled.promise; } };
  const storefront = cache(country => catalogue(country, 3), { ready: () => true, getClient: () => client });
  assert.equal((await storefront.get(uganda)).products[0].stock, 3);
  assert.equal((await storefront.get(uganda)).products[0].stock, 3);
  assert.equal(requests, 1);
  stalled.reject(new Error('Redis connection closed before a reply'));
});

const redisUrl = process.env.CLASSIC_MART_TEST_REDIS_URL || process.env.CLASSIC_MART_LIVE_TEST_REDIS_URL;
test('Redis catalogue is shared by independent readers, refreshed and fenced by invalidation', { skip: !redisUrl, timeout: 5_000 }, async () => {
  const connection = new URL(redisUrl);
  assert.equal(connection.hostname, '127.0.0.1');
  const client = await createClient({ url: redisUrl, disableOfflineQueue: true }).connect();
  const database = randomUUID();
  const prefix = `classic-mart:{storefront-${createHash('sha256').update(database).digest('hex').slice(0, 24)}}`;
  let now = Date.now();
  const source = { ready: () => client.isReady, getClient: () => client, database, now: () => now };
  const oldLoad = Promise.withResolvers();
  const readStarted = Promise.withResolvers();
  let stock = 8;
  let loads = 0;
  let blockOldLoad = false;
  const first = cache(country => {
    loads += 1;
    if (blockOldLoad) { readStarted.resolve(); return oldLoad.promise; }
    return catalogue(country, stock);
  }, source);
  const second = cache(country => { loads += 1; return catalogue(country, stock); }, source);
  try {
    const warm = await first.get(uganda);
    const otherReader = await second.get(uganda);
    assert.deepEqual(otherReader, warm);
    assert.equal(await second.get(uganda), otherReader);
    assert.equal(loads, 1);
    assert.equal((await second.get(kenya)).country.currency, 'KES');
    assert.equal(loads, 2);

    await first.invalidate();
    blockOldLoad = true;
    const pending = first.get(uganda);
    await readStarted.promise;
    stock = 0;
    await second.invalidate();
    blockOldLoad = false;
    assert.equal((await first.get(uganda)).products[0].stock, 0, 'A new read must not wait for an older generation to finish loading.');
    assert.equal((await second.get(uganda)).products[0].stock, 0);
    oldLoad.resolve(catalogue(uganda, 8));
    assert.equal((await pending).products[0].stock, 8);
    assert.equal((await first.get(uganda)).products[0].stock, 0);
    assert.equal(loads, 4);

    const refresh = Promise.withResolvers();
    const queued = Promise.withResolvers();
    const third = cache(() => { queued.resolve(); return refresh.promise; }, source);
    now += 15_001;
    assert.equal((await third.get(uganda)).products[0].stock, 0);
    await queued.promise;
    refresh.resolve(catalogue(uganda, 12));
    await delay(20);
    assert.equal((await second.get(uganda)).products[0].stock, 12);

    const [entry] = await client.keys(`${prefix}:v1:*`);
    const ttl = await client.pTTL(entry);
    assert.ok(ttl > 0 && ttl <= 30_000);
    await client.pExpire(entry, 1);
    await delay(10);
    assert.equal(await client.exists(entry), 0);
  } finally {
    const keys = await client.keys(`${prefix}:*`);
    if (keys.length) await client.del(keys);
    client.destroy();
  }
});
