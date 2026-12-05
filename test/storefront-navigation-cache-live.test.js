import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import mongoose from 'mongoose';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.REDIS_URL = '';
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;
if (uri) process.env.MONGO_URI = uri;

test('only signed-out storefront browsing can reuse HTML in the browser', { skip: !uri, timeout: 60_000 }, async () => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /test|verification/i);
  await mongoose.connect(uri, {
    dbName: 'cm_navigation_cache_test_' + randomUUID().replaceAll('-', ''),
    autoCreate: false,
    autoIndex: false,
  });
  try {
    const { createApp } = await import('../src/app.js');
    const app = createApp(null);
    const guest = request(app);
    for (const path of ['/', '/products', '/categories']) {
      const response = await guest.get(path).expect(200);
      assert.equal(response.headers['cache-control'], 'private, max-age=10, must-revalidate');
      assert.match(response.headers.vary, /\bCookie\b/);
      assert.match(response.headers.vary, /\bCF-IPCountry\b/);
      assert.equal(response.headers.pragma, undefined);
      assert.equal(response.headers['set-cookie'], undefined);
    }

    const browser = request.agent(app);
    const country = await browser.get('/products?country=UG').expect(200);
    assert.match(country.headers['cache-control'], /\bno-store\b/);
    assert.match(country.headers['set-cookie'][0], /^cm_country=UG;/);
    const switched = await browser.get('/').expect(200);
    assert.match(switched.headers['cache-control'], /\bmax-age=10\b/);

    const login = await browser.get('/login').expect(200);
    assert.match(login.headers['cache-control'], /\bno-store\b/);
    assert.ok(login.headers['set-cookie'].some(cookie => cookie.startsWith('cm.sid=')));
    for (const path of ['/', '/products', '/categories', '/cart']) {
      const response = await browser.get(path).expect(200);
      assert.match(response.headers['cache-control'], /\bno-store\b/);
    }
    assert.match((await guest.head('/products').expect(200)).headers['cache-control'], /\bno-store\b/);
    assert.match((await guest.get('/products/prd_missing').expect(404)).headers['cache-control'], /\bno-store\b/);
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
