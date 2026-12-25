import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const script = await fs.readFile(new URL('../public/price-history.js', import.meta.url), 'utf8');
const styles = await fs.readFile(new URL('../public/price-history.css', import.meta.url), 'utf8');
// The preview's price row and options as product-preview.js draws them; the
// preview opens after the page has loaded.
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fair price</title><link rel="stylesheet" href="/price-history.css"></head><body>
<button id="open" type="button">Open preview</button><div id="modal"></div>
<script src="/price-history.js"></script><script src="/open.js"></script></body></html>`;
const opener = `document.querySelector('#open').addEventListener('click', () => {
  document.querySelector('#modal').innerHTML = '<div class="product-modal-copy"><div class="preview-price-row"><strong id="previewUnitPrice">USh 45,000</strong><del id="previewOldPrice">USh 70,000</del></div>'
    + '<div class="cm-price-history" data-price-history data-product-id="prd_kettle" hidden></div>'
    + '<div class="option-chips"><button type="button" data-preview-option="var_silver">Silver</button><button type="button" data-preview-option="var_black">Black</button></div></div>';
});`;
const days = (prices) => prices.map((price, index) => ({ day: `2026-12-${String(index + 1).padStart(2, '0')}`, price }));
const answers = {
  '': { productId: 'prd_kettle', variantId: 'var_silver', currency: 'UGX', locale: 'en-UG', price: 45000, days: days([50000, 50000, 50000, 48000, 45000]), trackedDays: 30,
    lowest: 45000, highest: 50000, usual: 50000, verdict: 'lowest', oldPrice: 70000, oldPriceReal: false },
  var_black: { productId: 'prd_kettle', variantId: 'var_black', currency: 'UGX', locale: 'en-UG', price: 60000, days: days([52000, 52000, 60000]), trackedDays: 30,
    lowest: 52000, highest: 60000, usual: 52000, verdict: 'above_usual', oldPrice: null, oldPriceReal: null },
  var_silver: null,
};

test('the fair price badge, the 30-day chart and the "was" price check', { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 800 } });
    const asked = [];
    await ctx.route('https://shop.example/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/price-history.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      if (url.pathname === '/open.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: opener });
      if (url.pathname === '/price-history.css') return route.fulfill({ contentType: 'text/css', body: styles });
      if (url.pathname.endsWith('.svg')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
      if (url.pathname === '/api/v1/storefront/products/prd_kettle/price-history') {
        const variant = url.searchParams.get('variant') || '';
        asked.push(variant);
        const answer = answers[variant];
        return answer ? route.fulfill({ contentType: 'application/json', body: JSON.stringify(answer) }) : route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
      }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: page });
    });
    const tab = await ctx.newPage();
    const errors = [];
    tab.on('pageerror', error => errors.push(String(error)));
    await tab.goto('https://shop.example/products/prd_kettle');
    await tab.getByRole('button', { name: 'Open preview' }).click();
    const slot = tab.locator('[data-price-history]');
    await expect(slot).toBeVisible();
    await expect(slot.locator('.cm-fair-badge')).toHaveText('Lowest price in 30 days');
    await expect(slot.locator('.cm-fair-badge')).toHaveClass(/is-good/);
    // The seller's "was" price was never charged: it is hidden and the shopper is told why.
    await expect(tab.locator('#previewOldPrice')).toBeHidden();
    await expect(slot).toContainText('The old price was not charged in the last 30 days, so we do not show it.');
    const details = slot.locator('details');
    await expect(details.locator('svg')).toBeHidden();
    await details.locator('summary').click();
    await expect(details.locator('svg')).toBeVisible();
    await expect(details.locator('svg')).toHaveAttribute('aria-label', 'Prices from the last 5 days');
    await expect(details).toContainText('Lowest USh 45,000 · Highest USh 50,000');
    await expect(details).toContainText('Usual price USh 50,000');
    const points = await details.locator('polyline').getAttribute('points');
    assert.equal(points.split(' ').length, 9, 'a step line: one corner for each change of day');

    // Another option has its own price and history.
    await tab.getByRole('button', { name: 'Black' }).click();
    await expect(slot.locator('.cm-fair-badge')).toHaveText('Higher than its usual price of USh 52,000');
    await expect(slot.locator('.cm-fair-badge')).toHaveClass(/is-high/);
    await expect(slot).not.toContainText('The old price was not charged');
    // An option without a history hides the box rather than guessing.
    await tab.getByRole('button', { name: 'Silver' }).click();
    await expect(slot).toBeHidden();
    assert.deepEqual(asked, ['', 'var_black', 'var_silver']);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
