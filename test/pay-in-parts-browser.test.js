import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const script = await fs.readFile(new URL('../public/pay-in-parts.js', import.meta.url), 'utf8');
const styles = await fs.readFile(new URL('../public/pay-in-parts.css', import.meta.url), 'utf8');
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Product</title><link rel="stylesheet" href="/pay-in-parts.css"></head><body>
<main><h1>Samsung Galaxy A15</h1><div class="option-chips"><button type="button" class="active" data-preview-option="var_128">128 GB</button><button type="button" data-preview-option="var_256">256 GB</button></div><div id="preview"></div></main><script src="/pay-in-parts.js"></script></body></html>`;
const offer = (signedIn, priceMinor = 450_000) => ({ offer: { priceMinor, currency: 'UGX', depositMinor: priceMinor / 4, defaultWeeks: 4,
  options: [[2, 0.375], [4, 0.1875], [6, 0.125], [8, 0.09375]].map(([weeks, share]) => ({ weeks, depositMinor: priceMinor / 4, partMinor: Math.ceil(priceMinor * share / 100) * 100 })) },
plan: null, signedIn, currency: 'UGX', csrfToken: 'csrf-1' });

for (const signedIn of [false, true]) {
  test(`the pay-in-parts box ${signedIn ? 'starts a plan for the chosen option and weeks' : 'asks a guest to sign in first'}`, { timeout: 40_000 }, async () => {
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
    try {
      const ctx = await browser.newContext({ viewport: { width: 380, height: 820 } });
      const posts = [], reads = [];
      await ctx.route('https://shop.example/**', route => {
        const request = route.request(), url = new URL(request.url());
        if (url.pathname === '/pay-in-parts.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
        if (url.pathname === '/pay-in-parts.css') return route.fulfill({ contentType: 'text/css', body: styles });
        if (url.pathname === '/api/v1/pay-in-parts/products/prd_phone') {
          reads.push(url.searchParams.get('variant'));
          return route.fulfill({ contentType: 'application/json', body: JSON.stringify(offer(signedIn, url.searchParams.get('variant') === 'var_256' ? 520_000 : 450_000)) });
        }
        if (request.method() === 'POST') {
          posts.push({ path: url.pathname, csrf: request.headers()['x-csrf-token'], body: request.postDataJSON() });
          return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ plan: 'ppl_new', checkoutUrl: 'https://shop.example/pay/wtu_1' }) });
        }
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: page });
      });
      const tab = await ctx.newPage();
      const errors = [];
      tab.on('pageerror', error => errors.push(error.message));
      await tab.goto('https://shop.example/products/prd_phone');
      await tab.evaluate(() => { document.querySelector('#preview').innerHTML = '<div class="cm-parts-offer" data-pay-parts data-product-id="prd_phone" hidden></div>'; });
      const box = tab.locator('[data-pay-parts]');
      await expect(box.locator('.cm-parts-head strong')).toHaveText(/Pay UGX\s?112,500 today/);
      await expect(box.locator('p').first()).toHaveText(/Then 4 weekly parts of about UGX\s?84,400\./);
      await box.getByRole('button', { name: '8 weeks' }).click();
      await expect(box.getByRole('button', { name: '8 weeks' })).toHaveAttribute('aria-pressed', 'true');
      await expect(box.locator('p').first()).toHaveText(/Then 8 weekly parts of about UGX\s?42,200\./);
      assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing overflows on a phone');
      if (!signedIn) {
        assert.equal(await box.getByRole('link', { name: 'Sign in to pay in parts' }).getAttribute('href'), '/login?next=%2Fproducts%2Fprd_phone');
        assert.equal(await box.locator('[data-parts-start]').count(), 0);
      } else {
        // Another option has another price, so the box follows the chosen option.
        await tab.evaluate(() => { document.querySelector('[data-preview-option="var_128"]').classList.remove('active'); document.querySelector('[data-preview-option="var_256"]').classList.add('active'); });
        await tab.click('[data-preview-option="var_256"]');
        await expect(box.locator('.cm-parts-head strong')).toHaveText(/Pay UGX\s?130,000 today/);
        await box.getByRole('button', { name: '2 weeks' }).click();
        await box.getByRole('button', { name: 'Start paying in parts' }).click();
        await tab.waitForURL('https://shop.example/pay/wtu_1');
        assert.deepEqual(posts, [{ path: '/api/v1/pay-in-parts', csrf: 'csrf-1', body: { productId: 'prd_phone', variantId: 'var_256', weeks: 2 } }]);
        assert.deepEqual(reads, ['var_128', 'var_256']);
      }
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}
