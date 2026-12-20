import { mongoUriOption } from './mongo-uri.js';

// Launch-gate findings for unencrypted data-service connections (SEC-233,
// SEC-264, SEC-274). A deployment that keeps traffic on a private network
// may acknowledge that explicitly instead of enabling TLS.
export function dataTransportFindings({ mongoUri = '', redisUrl = '', allowPlaintextPrivateNetwork = false } = {}) {
  if (allowPlaintextPrivateNetwork) return [];
  const findings = [];
  const mongo = String(mongoUri || '').trim();
  if (mongo && !/^mongodb\+srv:\/\//i.test(mongo)) {
    const tls = ['tls', 'ssl'].some(key => String(mongoUriOption(mongo, key)).toLowerCase() === 'true');
    if (!tls) findings.push('MONGO_URI does not enable TLS (use mongodb+srv:// or tls=true)');
  }
  const redis = String(redisUrl || '').trim();
  if (redis && !/^rediss:\/\//i.test(redis)) findings.push('REDIS_URL does not use TLS (rediss://)');
  return findings;
}
