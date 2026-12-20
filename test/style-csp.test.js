import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret-with-at-least-32-characters';
process.env.TOKEN_PEPPER = 'test-token-pepper-with-at-least-32-characters';
process.env.REDIS_URL = '';

const { createApp } = await import('../src/app.js');
const { percentClass, percentUtilityCss } = await import('../src/core/percent-class.js');
const app = createApp(null);
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);

test('style CSP allows only same-origin stylesheets and nonced style blocks', async () => {
  const response = await request(app).get('/health/live').expect(200);
  const csp = response.headers['content-security-policy'];
  const styleSrc = /style-src ([^;]+)/.exec(csp)?.[1] || '';
  assert.doesNotMatch(styleSrc, /unsafe-inline/);
  assert.match(styleSrc, /^'self' 'nonce-[A-Za-z0-9+/=]+'$/);
});

test('templates and browser scripts carry no inline style attributes', () => {
  const offenders = [...walk('views'), ...walk('public').filter(file => /\.(js|html)$/.test(file))]
    .filter(file => /\sstyle=(?:\\?["'`])/.test(fs.readFileSync(file, 'utf8')));
  assert.deepEqual(offenders, []);
  const unnonced = walk('views').filter(file => /<style(?![^>]*\snonce=)/.test(fs.readFileSync(file, 'utf8')));
  assert.deepEqual(unnonced, []);
});

test('bar values map to whole-percent utility classes that the stylesheets define', () => {
  assert.equal(percentClass('w', 37.4), 'u-w-37');
  assert.equal(percentClass('h', 37.6), 'u-h-38');
  assert.equal(percentClass('w', 140), 'u-w-100');
  assert.equal(percentClass('w', -3), 'u-w-0');
  for (const missing of [undefined, null, '', NaN, Infinity, 'abc']) assert.equal(percentClass('w', missing), '', String(missing));
  const dashboard = fs.readFileSync('public/approved-dashboard/utilities.css', 'utf8');
  assert.ok(dashboard.includes(percentUtilityCss()), 'dashboard utility stylesheet holds every width and height step');
  assert.match(fs.readFileSync('views/approved-dashboard.ejs', 'utf8'), /\/approved-dashboard\/utilities\.css/);
  const storefront = fs.readFileSync('public/styles.css', 'utf8');
  for (let value = 0; value <= 100; value += 1) assert.ok(storefront.includes(`.u-w-${value}{width:${value}%!important}`), `storefront u-w-${value}`);
});

test('templates use no inline event handlers, which the script CSP blocks', () => {
  const offenders = walk('views').filter(file => /<[a-z][^>]*\son[a-z]+=["']/i.test(fs.readFileSync(file, 'utf8')));
  assert.deepEqual(offenders, []);
});
