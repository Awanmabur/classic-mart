import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret-with-at-least-32-characters';
process.env.TOKEN_PEPPER = 'test-token-pepper-with-at-least-32-characters';

const { absoluteSessionLifetime, SESSION_ABSOLUTE_MS } = await import('../src/middleware/auth.js');
const { sameOriginReturn } = await import('../src/services/shopping-country.js');
const { dataTransportFindings } = await import('../src/core/data-transport.js');
const { env } = await import('../src/config/env.js');
const read = path => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('browser sessions have an absolute lifetime, shorter for privileged staff', () => {
  assert.equal(absoluteSessionLifetime({ role: 'customer' }), SESSION_ABSOLUTE_MS.standard);
  assert.equal(absoluteSessionLifetime({ role: 'super_admin' }), SESSION_ABSOLUTE_MS.privileged);
  assert.ok(SESSION_ABSOLUTE_MS.privileged <= 12 * 60 * 60_000);
  assert.ok(SESSION_ABSOLUTE_MS.standard <= 30 * 24 * 60 * 60_000);
  assert.match(read('src/routes/identity.js'), /request\.session\.authenticatedAt = Date\.now\(\);/);
  assert.match(read('src/middleware/auth.js'), /Date\.now\(\) - request\.session\.authenticatedAt > absoluteSessionLifetime\(actor\)/);
});

test('mobile refresh rotation cannot extend a session past its absolute limit', () => {
  const source = read('src/services/stage11.js');
  assert.match(source, /MOBILE_ABSOLUTE_MS = 90 \* 24 \* 60 \* 60_000/);
  assert.match(source, /Math\.min\(Date\.now\(\)\+REFRESH_MS,new Date\(session\.createdAt\|\|Date\.now\(\)\)\.getTime\(\)\+MOBILE_ABSOLUTE_MS\)/);
});

test('referer returns stay on this origin and refuse look-alike hosts', () => {
  const origin = new URL(env.baseUrl).origin;
  assert.equal(sameOriginReturn(`${origin}/products?q=tea#top`, '/x'), '/products?q=tea#top');
  assert.equal(sameOriginReturn(`${origin}.evil.test/steal`, '/x'), '/x');
  assert.equal(sameOriginReturn('//evil.test/steal', '/x'), '/x');
  assert.equal(sameOriginReturn(`${origin.replace('://', '://user:pass@')}/`, '/x'), '/x');
  assert.equal(sameOriginReturn(undefined, '/x'), '/x');
  assert.doesNotMatch(read('src/routes/account.js'), /get\('referer'\)\?\.startsWith/);
});

test('launch gate flags unencrypted database and cache connections unless acknowledged', () => {
  assert.deepEqual(dataTransportFindings({ mongoUri: 'mongodb+srv://u:p@cluster.example/db', redisUrl: 'rediss://cache.example:6380' }), []);
  assert.deepEqual(dataTransportFindings({ mongoUri: 'mongodb://db.example:27017/db?tls=true', redisUrl: '' }), []);
  const findings = dataTransportFindings({ mongoUri: 'mongodb://db.example:27017/db', redisUrl: 'redis://cache.example:6379' });
  assert.equal(findings.length, 2);
  assert.deepEqual(dataTransportFindings({ mongoUri: 'mongodb://db.example:27017/db', redisUrl: 'redis://x', allowPlaintextPrivateNetwork: true }), []);
  assert.match(read('scripts/launch-check.js'), /dataTransportFindings\(/);
});

test('CI scans full history for secrets and promotion waits for it', () => {
  const ci = read('.github/workflows/ci.yml');
  assert.match(ci, /secret-scan:[\s\S]*fetch-depth: 0[\s\S]*sha256sum -c -[\s\S]*gitleaks git --no-banner --redact --exit-code 1/);
  assert.match(ci, /needs: \[verify, secret-scan, signing-preflight\]/);
});
