import { createHash, randomUUID } from 'node:crypto';
import { requireRedisCommand } from '../core/redis-command.js';

const LOCAL_TTL_MS = 30_000;
const LOCAL_STALE_TTL_MS = 5 * 60_000;
const SHARED_REFRESH_MS = 15_000;
const SHARED_TTL_MS = 30_000;
const REDIS_TIMEOUT_MS = 100;
const MAX_SHARED_BYTES = 1_000_000;

// Return only the snapshot revision to readers that already have its contents.
const READ_SNAPSHOT = `
  local epoch = redis.call('GET', KEYS[1]) or ''
  local snapshotEpoch = redis.call('HGET', KEYS[2], 'epoch') or ''
  if epoch == '' or snapshotEpoch ~= epoch then return {epoch, '', ''} end
  local revision = redis.call('HGET', KEYS[2], 'revision') or ''
  if revision == ARGV[1] then return {epoch, revision, ''} end
  return {epoch, revision, redis.call('HGET', KEYS[2], 'value') or ''}
`;

// A fill may only replace the generation and revision observed before its
// database read. A missing generation gets a random value so an evicted key
// cannot make an earlier snapshot current again.
const WRITE_SNAPSHOT = `
  local epoch = redis.call('GET', KEYS[1]) or ''
  if epoch ~= ARGV[1] then return 0 end
  local snapshotEpoch = redis.call('HGET', KEYS[2], 'epoch') or ''
  local revision = ''
  if epoch ~= '' and snapshotEpoch == epoch then
    revision = redis.call('HGET', KEYS[2], 'revision') or ''
  end
  if revision ~= ARGV[2] then return 0 end
  if epoch == '' then redis.call('SET', KEYS[1], ARGV[3]) end
  redis.call('HSET', KEYS[2], 'epoch', ARGV[3], 'revision', ARGV[4], 'value', ARGV[5])
  redis.call('PEXPIRE', KEYS[2], ARGV[6])
  return 1
`;

const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 24);

function marketKey(country) {
  return digest(JSON.stringify([
    country.code, country.currency, country.name, country.locale, country.policyVersion,
    country.returnWindowDays, country.freeStandardShippingThresholdMinor, country.delivery, country.payments,
  ]));
}

function readSnapshot(raw, country) {
  if (!raw || Buffer.byteLength(raw) > MAX_SHARED_BYTES) return null;
  try {
    const { value, time } = JSON.parse(raw);
    if (!Number.isFinite(time)
      || value?.country?.code !== country.code || value.country.currency !== country.currency
      || !['products', 'categories', 'brands', 'sellers'].every(key => Array.isArray(value[key]))) return null;
    for (const product of value.products) {
      product.publishedAt = product.publishedAt ? new Date(product.publishedAt) : undefined;
      if (product.seller?.verifiedAt) product.seller.verifiedAt = new Date(product.seller.verifiedAt);
    }
    for (const seller of value.sellers) {
      if (seller.verifiedAt) seller.verifiedAt = new Date(seller.verifiedAt);
      seller.reviewScoreTotal = undefined;
    }
    return { value, time };
  } catch {
    return null;
  }
}

export function createStorefrontCache({ load, ready, getClient, database, build, now = Date.now }) {
  // The database namespace prevents stores sharing a Redis deployment from
  // reading each other's snapshots. One Redis Cluster slot keeps the reads and
  // generation check atomic. Generations are shared between release versions.
  const prefix = `classic-mart:{storefront-${digest(database)}}`;
  const epochKey = `${prefix}:epoch`;
  const version = digest(build);
  const local = new Map();
  const loads = new Map();
  let localGeneration = 0;
  let sharedInvalidation;
  let bypassUntil = 0;
  let retrySharedAfter = 0;

  async function redisCommand(operation) {
    if (!ready()) return null;
    try {
      return await requireRedisCommand(async signal => {
        const client = await getClient();
        if (!client?.isReady || signal.aborted) return null;
        return operation(client.withCommandOptions({ abortSignal: signal }));
      }, { timeoutMs: REDIS_TIMEOUT_MS });
    } catch {
      return null;
    }
  }

  function coalesce(key, work) {
    if (loads.has(key)) return loads.get(key);
    const request = work().finally(() => {
      if (loads.get(key) === request) loads.delete(key);
    });
    loads.set(key, request);
    return request;
  }

  async function loadLocal(country, market) {
    const generation = localGeneration;
    const value = await load(country);
    if (generation === localGeneration) local.set(country.code, { market, value, time: now() });
    return value;
  }

  function getLocal(country, market) {
    const cached = local.get(country.code);
    const age = cached?.market === market ? now() - cached.time : Infinity;
    if (age < LOCAL_TTL_MS) return cached.value;
    const request = coalesce(market, () => loadLocal(country, market));
    if (age >= LOCAL_STALE_TTL_MS) return request;
    void request.catch(() => {});
    return cached.value;
  }

  function fillShared(country, market, entryKey, epoch, revision) {
    return coalesce(`${market}:${epoch}:${revision}`, async () => {
      const generation = localGeneration;
      const value = await load(country);
      if (generation !== localGeneration) return value;
      const time = now();
      const nextEpoch = epoch || randomUUID();
      const nextRevision = randomUUID();
      const written = await redisCommand(async client => {
        const snapshot = JSON.stringify({ time, value });
        if (Buffer.byteLength(snapshot) > MAX_SHARED_BYTES) return 'local';
        return client.sendCommand([
          'EVAL', WRITE_SNAPSHOT, '2', epochKey, entryKey, epoch, revision, nextEpoch, nextRevision, snapshot, String(SHARED_TTL_MS),
        ]);
      });
      if (generation === localGeneration && written !== 0) {
        local.set(country.code, { market, value, time, epoch: written === 1 ? nextEpoch : epoch,
          revision: written === 1 ? nextRevision : '', localOnly: written !== 1 });
      }
      return value;
    });
  }

  async function getShared(country, market) {
    const generation = localGeneration;
    const entryKey = `${prefix}:v1:${version}:${market}`;
    await sharedInvalidation;
    const previous = local.get(country.code);
    const current = previous?.market === market ? previous : null;
    const result = now() < bypassUntil ? null : await redisCommand(client => client.sendCommand([
      'EVAL', READ_SNAPSHOT, '2', epochKey, entryKey, current?.revision || '',
    ]));
    if (!result) {
      retrySharedAfter = now() + 2_000;
      return getLocal(country, market);
    }
    const [epoch, revision, raw] = result;
    if (!revision && current?.localOnly && current.epoch === epoch && now() - current.time < SHARED_REFRESH_MS) return current.value;
    const cached = revision && current?.revision === revision ? current : readSnapshot(raw, country);
    if (!cached) return fillShared(country, market, entryKey, epoch, revision);
    if (cached !== current && generation === localGeneration) local.set(country.code, { ...cached, market, epoch, revision });
    if (now() - cached.time >= SHARED_REFRESH_MS) void fillShared(country, market, entryKey, epoch, revision).catch(() => {});
    return cached.value;
  }

  function get(country) {
    const market = marketKey(country);
    if (!ready() || now() < Math.max(bypassUntil, retrySharedAfter)) return getLocal(country, market);
    return getShared(country, market);
  }

  function clearLocal() {
    localGeneration += 1;
    loads.clear();
    local.clear();
  }

  function invalidate() {
    clearLocal();
    if (!ready()) {
      bypassUntil = now() + SHARED_TTL_MS;
      return;
    }
    const invalidation = redisCommand(client => client.set(epochKey, randomUUID())).then(result => {
      if (!result) bypassUntil = now() + SHARED_TTL_MS;
    }).finally(() => {
      if (sharedInvalidation === invalidation) sharedInvalidation = undefined;
    });
    sharedInvalidation = invalidation;
    return invalidation;
  }

  return { get, clearLocal, invalidate };
}
