import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret-with-at-least-32-characters';
process.env.TOKEN_PEPPER = 'test-token-pepper-with-at-least-32-characters';
process.env.REDIS_URL = '';

const { createApp, PERMISSIONS_POLICY } = await import('../src/app.js');
const { summarizeCspReports } = await import('../src/routes/security-reporting.js');
const app = createApp(null);

test('every response restricts browser capabilities and names a CSP report endpoint', async () => {
  const response = await request(app).get('/health/live').expect(200);
  assert.equal(response.headers['permissions-policy'], PERMISSIONS_POLICY);
  for (const denied of ['payment=()', 'usb=()', 'browsing-topics=()']) assert.ok(PERMISSIONS_POLICY.includes(denied), denied);
  // Voice search, photo search, delivery location pins and passkeys stay available to this origin only.
  for (const allowed of ['microphone=(self)', 'camera=(self)', 'geolocation=(self)', 'publickey-credentials-get=(self)']) assert.ok(PERMISSIONS_POLICY.includes(allowed), allowed);
  assert.equal(response.headers['reporting-endpoints'], 'csp-endpoint="/csp-report"');
  const csp = response.headers['content-security-policy'];
  assert.match(csp, /report-uri \/csp-report/);
  assert.match(csp, /report-to csp-endpoint/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /script-src 'self' 'nonce-[^']+'/);
});

test('security.txt publishes an RFC 9116 contact with a future expiry', async () => {
  const response = await request(app).get('/.well-known/security.txt').expect(200);
  assert.match(response.headers['content-type'], /^text\/plain/);
  assert.match(response.text, /^Contact: mailto:\S+@\S+$/m);
  const expires = /^Expires: (\S+)$/m.exec(response.text)?.[1];
  const remaining = new Date(expires).getTime() - Date.now();
  assert.ok(remaining > 30 * 86_400_000 && remaining < 366 * 86_400_000, 'expiry is within a year');
  assert.match(response.text, /^Canonical: https?:\/\/\S+\/\.well-known\/security\.txt$/m);
  await request(app).get('/security.txt').expect(301).expect('location', '/.well-known/security.txt');
});

test('CSP reports are accepted without a session or CSRF token and return no content', async () => {
  const legacy = { 'csp-report': { 'document-uri': 'http://localhost:3000/reset-password?token=secret', 'violated-directive': 'style-src-attr', 'blocked-uri': 'inline' } };
  const response = await request(app).post('/csp-report').set('content-type', 'application/csp-report').send(JSON.stringify(legacy)).expect(204);
  assert.equal(response.headers['set-cookie'], undefined);
  const modern = [{ type: 'csp-violation', body: { documentURL: 'http://localhost:3000/products', blockedURL: 'https://evil.example/x.js?k=v', effectiveDirective: 'script-src-elem', disposition: 'enforce' } }];
  await request(app).post('/csp-report').set('content-type', 'application/reports+json').send(JSON.stringify(modern)).expect(204);
});

test('CSP report summaries drop query strings and ignore unrelated payloads', () => {
  const [legacy] = summarizeCspReports({ 'csp-report': { 'document-uri': 'http://localhost:3000/reset-password?token=secret', 'violated-directive': 'style-src-attr', 'blocked-uri': 'inline' } });
  assert.deepEqual(legacy, { directive: 'style-src-attr', blocked: 'inline', document: '/reset-password', disposition: '' });
  const [modern] = summarizeCspReports([{ type: 'csp-violation', body: { documentURL: 'http://localhost:3000/p?x=1', blockedURL: 'https://evil.example/x.js?k=v', effectiveDirective: 'script-src-elem' } }]);
  assert.equal(modern.blocked, 'https://evil.example/x.js');
  assert.equal(modern.document, '/p');
  assert.deepEqual(summarizeCspReports([{ type: 'deprecation', body: {} }, null, 'text']), []);
  assert.equal(summarizeCspReports(Array.from({ length: 50 }, () => ({ 'csp-report': {} }))).length, 10);
});

test('inline-style reporting is off unless explicitly enabled', async () => {
  const response = await request(app).get('/health/live').expect(200);
  assert.equal(response.headers['content-security-policy-report-only'], undefined);
  assert.match(response.headers['content-security-policy'], /style-src 'self' 'unsafe-inline'/);
});
