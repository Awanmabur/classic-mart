import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const script = await fs.readFile(new URL('../public/group-buy.js', import.meta.url), 'utf8');
const styles = await fs.readFile(new URL('../public/group-buy.css', import.meta.url), 'utf8');
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Product</title><link rel="stylesheet" href="/group-buy.css"></head><body>
<main><h1>Pishori Rice 5 kg</h1><div id="preview"></div></main><script src="/group-buy.js"></script></body></html>`;
const offer = { offer: { groupPriceMinor: 18000, regularPriceMinor: 21000, currency: 'UGX', groupSize: 3, savingPercent: 14 },
  groups: [{ token: 'tok_amina', leader: 'Amina', joined: 2, spotsLeft: 1, minutesLeft: 190 }], mine: null, csrfToken: 'csrf-1' };

test('a product shows the group price, open groups to join, and asks only for a first name to start one', { timeout: 40_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 380, height: 820 } });
    const posts = [];
    await ctx.route('https://shop.example/**', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.pathname === '/group-buy.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      if (url.pathname === '/group-buy.css') return route.fulfill({ contentType: 'text/css', body: styles });
      if (url.pathname === '/api/v1/group-buys/products/prd_rice') return route.fulfill({ contentType: 'application/json', body: JSON.stringify(offer) });
      if (url.pathname === '/api/v1/group-buys/products/prd_plain') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ offer: null, groups: [], mine: null, csrfToken: 'csrf-1' }) });
      if (request.method() === 'POST') {
        posts.push({ path: url.pathname, csrf: request.headers()['x-csrf-token'], body: request.postDataJSON() });
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ group: { token: 'tok_new' } }) });
      }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: page });
    });
    const tab = await ctx.newPage();
    const errors = [];
    tab.on('pageerror', error => errors.push(error.message));
    await tab.goto('https://shop.example/products/prd_rice');
    // The box appears when a product preview is drawn, like the quick view does.
    await tab.evaluate(() => { document.querySelector('#preview').innerHTML = '<div data-group-buy data-product-id="prd_plain" hidden></div><div class="cm-group-offer" data-group-buy data-product-id="prd_rice" hidden></div>'; });
    const box = tab.locator('[data-product-id="prd_rice"]');
    await expect(box).toBeVisible();
    await expect(tab.locator('[data-product-id="prd_plain"]')).toBeHidden();
    await expect(box.locator('.cm-group-badge')).toHaveText('Buy together');
    await expect(box.locator('.cm-group-offer-head strong')).toHaveText(/UGX\s?18,000/);
    await expect(box.locator('p').first()).toHaveText('Save 14% when 3 people buy together. Joining is free and needs no account.');
    const join = box.getByRole('button', { name: /Join Amina's group/ });
    await expect(join.locator('small span').first()).toHaveText('1 spot left');
    await expect(join.locator('small span').last()).toHaveText('3 h left');
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing overflows on a phone');

    // Joining asks for a first name only, then opens the group.
    await join.click();
    const name = box.getByLabel('Your first name');
    await expect(name).toBeFocused();
    await name.fill('Brian');
    await box.getByRole('button', { name: 'Continue' }).click();
    await tab.waitForURL('https://shop.example/group/tok_new');
    assert.deepEqual(posts, [{ path: '/api/v1/group-buys/tok_amina/join', csrf: 'csrf-1', body: { name: 'Brian' } }]);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
