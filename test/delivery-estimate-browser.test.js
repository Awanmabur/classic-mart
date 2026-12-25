import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const script = await fs.readFile(new URL('../public/delivery-estimate.js', import.meta.url), 'utf8');
const styles = await fs.readFile(new URL('../public/delivery-estimate.css', import.meta.url), 'utf8');
// A catalogue card (as views/partials/catalogue-cards.ejs draws it) and a
// product preview that opens later, as product-preview.js draws it.
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Delivery</title><link rel="stylesheet" href="/delivery-estimate.css"></head><body>
<div class="catalog-card-meta"><span data-delivery-line data-price="45000"><img src="/truck.svg" alt=""> <span data-delivery-text>Delivery at checkout</span></span><span>25 in stock</span></div>
<div class="catalog-card-meta" id="expensive"><span data-delivery-line data-price="250000"><img src="/truck.svg" alt=""> <span data-delivery-text>Delivery at checkout</span></span><span>3 in stock</span></div>
<button id="open" type="button">Open preview</button><div id="modal"></div>
<script src="/delivery-estimate.js"></script>
<script src="/open.js"></script></body></html>`;
const opener = `document.querySelector('#open').addEventListener('click', () => {
  document.querySelector('#modal').innerHTML = '<div class="product-modal-copy"><div class="preview-price-row"><strong>USh 45,000</strong></div><div class="cm-delivery-box" data-delivery-box data-price="45000" hidden></div></div>';
});`;
const base = { country: 'UG', currency: 'UGX', locale: 'en-UG', cities: ['Entebbe', 'Kampala'], available: true, today: '2026-12-22',
  freeStandardThreshold: 200000, cheapestStandardFee: 5000, pickupPoints: 0, known: false, standard: null, express: null };
const answers = {
  '': { ...base, city: '' },
  Kampala: { ...base, city: 'Kampala', known: true, pickupPoints: 2, standard: { fee: 5000, slaHours: 120, by: '2026-12-27' }, express: { fee: 10000, slaHours: 24, by: '2026-12-23' } },
  Gulu: { ...base, city: 'Gulu' },
};

test('every product says when it arrives and what delivery costs, for the town the shopper picks', { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1024, height: 800 }, locale: 'en-GB' });
    const asked = [];
    await ctx.route('https://shop.example/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/delivery-estimate.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      if (url.pathname === '/open.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: opener });
      if (url.pathname === '/delivery-estimate.css') return route.fulfill({ contentType: 'text/css', body: styles });
      if (url.pathname === '/truck.svg' || url.pathname === '/assets/icons/truck-fast.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
      if (url.pathname === '/api/v1/delivery/estimate') {
        const city = url.searchParams.get('city') || '';
        asked.push(city);
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(answers[city] || { ...base, city }) });
      }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: page });
    });
    const tab = await ctx.newPage();
    const errors = [];
    tab.on('pageerror', error => errors.push(String(error)));
    await tab.goto('https://shop.example/products');
    const cheapCard = tab.locator('[data-delivery-text]').first();
    const dearCard = tab.locator('#expensive [data-delivery-text]');
    // No town yet: the lowest fee, and free delivery above the threshold.
    await expect(cheapCard).toHaveText('Delivery from USh 5,000');
    await expect(dearCard).toHaveText('Free delivery');

    await tab.getByRole('button', { name: 'Open preview' }).click();
    const box = tab.locator('[data-delivery-box]');
    await expect(box).toBeVisible();
    await expect(box.locator('[data-delivery-headline]')).toHaveText('Choose your town to see the delivery cost and date');
    await expect(box).toContainText('Delivery from USh 5,000');
    await expect(box).toContainText('Free delivery on orders over USh 200,000');
    const select = box.getByLabel('Deliver to');
    await expect(select.locator('option')).toHaveText(['Choose your town', 'Entebbe', 'Kampala']);

    await select.selectOption('Kampala');
    await expect(box.locator('[data-delivery-headline]')).toHaveText('Arrives by Sun, 27 Dec');
    await expect(box).toContainText('Delivery to Kampala: USh 5,000');
    await expect(box).toContainText('Express tomorrow: USh 10,000');
    await expect(box).toContainText('2 pickup points in Kampala');
    await expect(box.getByLabel('Deliver to')).toBeFocused();
    await expect(cheapCard).toHaveText('By 27 Dec · USh 5,000');
    await expect(dearCard).toHaveText('By 27 Dec · Free delivery');
    assert.equal(await tab.evaluate(() => localStorage.getItem('classic-mart:delivery-city:v1')), 'Kampala');

    // The town is remembered on the next page.
    await tab.reload();
    await expect(tab.locator('[data-delivery-text]').first()).toHaveText('By 27 Dec · USh 5,000');
    assert.equal(asked.at(-1), 'Kampala');

    // A town with no delivery zone is told so, not promised a date.
    await tab.getByRole('button', { name: 'Open preview' }).click();
    await tab.locator('[data-delivery-box]').getByLabel('Deliver to').selectOption('');
    await expect(tab.locator('[data-delivery-headline]')).toHaveText('Choose your town to see the delivery cost and date');
    assert.equal(await tab.evaluate(() => localStorage.getItem('classic-mart:delivery-city:v1')), null);
    await tab.evaluate(() => localStorage.setItem('classic-mart:delivery-city:v1', 'Gulu'));
    await tab.reload();
    await tab.getByRole('button', { name: 'Open preview' }).click();
    await expect(tab.locator('[data-delivery-headline]')).toHaveText('We do not deliver to Gulu yet. Choose a nearby town.');
    await expect(tab.locator('[data-delivery-box]').getByLabel('Deliver to')).toHaveValue('Gulu');
    await expect(tab.locator('[data-delivery-text]').first()).toHaveText('Delivery at checkout');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
