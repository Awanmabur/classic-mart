import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const script = await fs.readFile(new URL('../public/track-order.js', import.meta.url), 'utf8');
const styles = await fs.readFile(new URL('../public/delivery-live.css', import.meta.url), 'utf8');
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Track order</title><link rel="stylesheet" href="/delivery-live.css"></head><body>
<main><form id="trackPageForm"><input id="trackPageInput"><input id="trackIdentity"><input type="hidden" id="trackCsrf" value="t"><button>Track</button><p class="form-status"></p></form>
<section id="trackingPageResult"></section></main><script src="/track-order.js"></script></body></html>`;
const order = { id: 'ord_live1234', status: 'paid', displayStatus: 'On the way', paymentState: 'paid', fulfillmentState: 'shipped', items: [{ title: 'Pishori Rice', quantity: 1 }],
  totals: { totalMinor: 12000, currency: 'UGX' }, canMutate: false, isGuest: false, documents: [], sellerShipments: [], timeline: [], shipment: { id: 'shp_1', status: 'in_transit' } };
const onTheWay = { status: 'in_transit', rider: { name: 'Musa', phone: '+256772000111', transport: 'motorcycle', vehicle: 'UBX 123A' },
  location: { lat: 0.34761, lng: 32.5625, accuracyM: 18, at: new Date().toISOString() }, destination: { lat: 0.3476, lng: 32.5825 }, distanceKm: 2.2, etaMinutes: 6, photo: null, refreshSeconds: 20 };
const delivered = { status: 'delivered', rider: null, location: null, destination: null, distanceKm: null, etaMinutes: null, photo: { href: '/api/v1/orders/ord_live1234/delivery-photo', at: new Date().toISOString() }, refreshSeconds: null };
// A 1x1 transparent PNG stands in for the photo.
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

test('the tracking page shows the rider, a one-tap call, how far away they are, then the photo at the door', { timeout: 40_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 860 } });
    let state = onTheWay, liveCalls = 0;
    await ctx.route('https://shop.example/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/track-order.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      if (url.pathname === '/delivery-live.css') return route.fulfill({ contentType: 'text/css', body: styles });
      if (url.pathname === '/api/v1/orders/ord_live1234') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ order }) });
      if (url.pathname === '/api/v1/orders/ord_live1234/delivery-live') { liveCalls += 1; return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ delivery: state }) }); }
      if (url.pathname === '/api/v1/orders/ord_live1234/delivery-photo') return route.fulfill({ contentType: 'image/png', body: pixel });
      if (url.pathname === '/assets/icons/box.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: page });
    });
    const tab = await ctx.newPage();
    const errors = [];
    tab.on('pageerror', error => errors.push(error.message));
    await tab.clock.install();
    await tab.goto('https://shop.example/track-order?order=ord_live1234');
    const card = tab.locator('[data-delivery-live]');
    await expect(card.locator('h3')).toHaveText('Your rider is on the way');
    await expect(card.locator('.cm-delivery-rider strong')).toHaveText('Musa');
    await expect(card.locator('.cm-delivery-rider p')).toHaveText('Motorcycle · UBX 123A');
    const call = card.getByRole('link', { name: 'Call Musa' });
    assert.equal(await call.getAttribute('href'), 'tel:+256772000111');
    await expect(card.locator('.cm-delivery-eta strong')).toHaveText('About 6 min away');
    await expect(card.locator('.cm-delivery-eta span')).toHaveText('2.2 km from your pin');
    await expect(card.getByRole('img', { name: 'Where your rider is now' })).toBeVisible();
    await expect(card.locator('.cm-delivery-meta span')).toHaveText('Updated just now');
    assert.equal(await card.getByRole('link', { name: 'Open in Maps' }).getAttribute('href'), 'https://www.google.com/maps?q=0.34761%2C32.5625');
    const box = await call.boundingBox();
    assert.ok(box.height >= 44, 'a call button big enough for a thumb');
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing overflows on a phone');
    assert.equal(liveCalls, 1);

    // It refreshes every 20 seconds while the rider is on the way, then stops once delivered.
    state = delivered;
    await tab.clock.runFor(21_000);
    await expect(card.locator('h3')).toHaveText('Delivered');
    await expect(card.getByRole('img', { name: 'Photo taken at delivery' })).toBeVisible();
    assert.equal(liveCalls, 2);
    await tab.clock.runFor(120_000);
    assert.equal(liveCalls, 2, 'no more polling after delivery');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
