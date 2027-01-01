import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const script = await fs.readFile(new URL('../public/gift.js', import.meta.url), 'utf8');
const styles = await fs.readFile(new URL('../public/gift.css', import.meta.url), 'utf8');
// The receiver's form as views/gift.ejs draws it.
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Gift</title><link rel="stylesheet" href="/gift.css"></head><body>
<main><div class="cm-gift-page"><section class="cm-gift-items"><h2>What is coming</h2></section><aside class="cm-gift-actions">
<form id="giftForm" data-gift-form data-token="gift-link-for-tests-only" novalidate><input id="giftCsrf" type="hidden" value="csrf-9"/>
<label>Address<input name="address" maxlength="240"/></label><label>Nearest landmark<input name="landmark" maxlength="120"/></label>
<div class="cm-gift-locate"><button type="button" data-gift-locate><span>Share my location</span></button><small data-gift-location role="status"></small></div>
<label>Best day to receive it<input name="day" type="date" required min="2026-01-01" max="2099-12-31"/></label>
<label>Best time<select name="window"><option value="morning">Morning</option><option value="any" selected>Any time of day</option></select></label>
<label>Another number the rider can call<input name="otherPhone" type="tel"/></label><label>Note for the rider<input name="riderNote"/></label>
<label>Want a different size or colour?<input name="optionRequest"/></label><button type="submit">Confirm delivery</button><p data-gift-status role="status"></p></form>
</aside></div></main><script src="/gift.js"></script></body></html>`;

test('the receiver chooses where and when; a landmark is enough, and a map pin travels along', { timeout: 40_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 380, height: 820 }, permissions: ['geolocation'], geolocation: { latitude: 0.347596, longitude: 32.58252, accuracy: 18 } });
    const posts = [];
    let reloads = 0;
    await ctx.route('https://shop.example/**', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.pathname === '/gift.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      if (url.pathname === '/gift.css') return route.fulfill({ contentType: 'text/css', body: styles });
      if (request.method() === 'POST') {
        posts.push({ path: url.pathname, csrf: request.headers()['x-csrf-token'], body: request.postDataJSON() });
        return posts.length === 1
          ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { message: 'This gift is not paid for yet. Try again a little later.' } }) })
          : route.fulfill({ contentType: 'application/json', body: JSON.stringify({ gift: { status: 'confirmed' } }) });
      }
      reloads += 1;
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: page });
    });
    const tab = await ctx.newPage();
    const errors = [];
    tab.on('pageerror', error => errors.push(error.message));
    await tab.goto('https://shop.example/gift/gift-link-for-tests-only');
    const form = tab.locator('#giftForm'), status = form.locator('[data-gift-status]');
    // An address or a landmark is needed, and a day.
    await form.getByRole('button', { name: 'Confirm delivery' }).click();
    await expect(status).toHaveText('Add the address or the nearest landmark.');
    await form.getByLabel('Nearest landmark').fill('Opposite the church, blue gate');
    await form.getByRole('button', { name: 'Confirm delivery' }).click();
    await expect(form.getByLabel('Best day to receive it')).toBeFocused();
    assert.equal(posts.length, 0);
    await form.getByLabel('Best day to receive it').fill('2099-02-14');
    await form.getByLabel('Best time').selectOption('morning');
    await form.getByRole('button', { name: 'Share my location' }).click();
    await expect(form.locator('[data-gift-location]')).toHaveText('Location pinned (within about 18 m). The rider gets a map link.');
    await form.getByLabel('Want a different size or colour?').fill('Size M if you have it');
    // A refusal is shown and the button comes back.
    await form.getByRole('button', { name: 'Confirm delivery' }).click();
    await expect(status).toHaveText('This gift is not paid for yet. Try again a little later.');
    await expect(form.getByRole('button', { name: 'Confirm delivery' })).toBeEnabled();
    await form.getByRole('button', { name: 'Confirm delivery' }).click();
    await expect.poll(() => reloads).toBe(2);
    assert.deepEqual(posts[1], { path: '/api/v1/gifts/gift-link-for-tests-only', csrf: 'csrf-9', body: { address: '', landmark: 'Opposite the church, blue gate', day: '2099-02-14',
      window: 'morning', otherPhone: '', riderNote: '', optionRequest: 'Size M if you have it', pin: { lat: 0.3476, lng: 32.58252, accuracy: 18 } } });
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing overflows on a phone');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
