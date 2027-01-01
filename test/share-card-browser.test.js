import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { chromium, expect } from '@playwright/test';

const script = await fs.readFile(new URL('../public/approved-dashboard/share-card.js', import.meta.url), 'utf8');
const styles = await fs.readFile(new URL('../public/approved-dashboard/seller-fidelity.css', import.meta.url), 'utf8');
const productImage = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#2f6fdb' } }).png().toBuffer();
const link = 'https://shop.example/products/prd_share_card?country=UG';
const qr = await QRCode.toBuffer(link, { type: 'png', width: 480, margin: 1 });
// The panel as views/partials/seller-products-live.ejs draws it.
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Share card</title>
<link rel="stylesheet" href="/seller-fidelity.css"><style>:root{--orange:#ff6500;--orange-dark:#ea5600;--orange-soft:#fff2e8}body{font-family:Arial,sans-serif;margin:16px}</style></head><body>
<section class="panel seller-share-card" id="share-card" data-share-card data-title="Leather office shoes for long working days" data-price="95000" data-old-price="120000" data-currency="UGX" data-locale="en-UG" data-shop="Akello Shoes" data-image="/product.png" data-link="${link}" data-qr="/seller/products/prd_share_card/share-qr.png">
<span class="eyebrow">Sell on social media</span><h2>Share card</h2>
<div class="seller-share-sizes" role="group" aria-label="Picture size"><button type="button" data-share-size="story" aria-pressed="true">Status and TikTok</button><button type="button" data-share-size="square" aria-pressed="false">Facebook post</button></div>
<canvas class="seller-share-preview" data-share-canvas width="1080" height="1920" role="img" aria-label="Share card preview">Share card preview</canvas>
<div class="seller-share-actions"><button type="button" data-share-send>Share picture</button><button type="button" data-share-download>Download picture</button><button type="button" data-share-caption>Copy caption</button></div>
<p class="seller-share-status" data-share-status role="status"></p></section>
<script src="/share-card.js"></script></body></html>`;

async function open(browser, { share = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 900 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
  const qrRequests = [];
  await ctx.route('https://shop.example/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/share-card.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
    if (url.pathname === '/seller-fidelity.css') return route.fulfill({ contentType: 'text/css', body: styles });
    if (url.pathname === '/product.png') return route.fulfill({ contentType: 'image/png', body: productImage });
    if (url.pathname === '/seller/products/prd_share_card/share-qr.png') { qrRequests.push(url.pathname); return route.fulfill({ contentType: 'image/png', body: qr }); }
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: page });
  });
  const tab = await ctx.newPage();
  const errors = [];
  tab.on('pageerror', error => errors.push(String(error)));
  if (share) {
    await tab.addInitScript(() => {
      window.shared = [];
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: data => Array.isArray(data?.files) && data.files.length > 0 });
      Object.defineProperty(navigator, 'share', { configurable: true,
        value: async data => { window.shared.push({ text: data.text, files: data.files.map(file => ({ name: file.name, type: file.type, size: file.size })) }); } });
    });
  } else {
    await tab.addInitScript(() => { Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined }); });
  }
  await tab.goto('https://shop.example/seller/products/prd_share_card');
  return { ctx, tab, errors, qrRequests };
}

// Reads one pixel of the drawn picture.
const pixel = (tab, x, y) => tab.evaluate(([px, py]) => [...document.querySelector('[data-share-canvas]').getContext('2d').getImageData(px, py, 1, 1).data], [x, y]);

test('the share card draws the product, price, shop and scan code, and shares it from a phone', { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    const { ctx, tab, errors, qrRequests } = await open(browser);
    const canvas = tab.locator('[data-share-canvas]');
    // Story size first: the product photo (blue) sits in the white card, the scan code below.
    await expect.poll(() => pixel(tab, 540, 700), { timeout: 20_000 }).toEqual([47, 111, 219, 255]);
    assert.deepEqual(await tab.evaluate(() => [document.querySelector('canvas').width, document.querySelector('canvas').height]), [1080, 1920]);
    const darkInCode = await tab.evaluate(() => {
      const data = document.querySelector('canvas').getContext('2d').getImageData(105, 1585, 250, 250).data;
      let dark = 0;
      for (let index = 0; index < data.length; index += 4) if (data[index] < 60 && data[index + 1] < 60 && data[index + 2] < 60) dark += 1;
      return dark;
    });
    assert.ok(darkInCode > 5000, `the scan code is drawn (${darkInCode} dark pixels)`);
    assert.equal(qrRequests.length, 1);
    // Orange brand background behind the title.
    const background = await pixel(tab, 20, 20);
    assert.ok(background[0] > 240 && background[1] > 90 && background[1] < 130 && background[2] < 20, String(background));
    const shot = await canvas.screenshot();
    assert.ok(shot.length > 1000);

    await tab.getByRole('button', { name: 'Facebook post' }).click();
    await expect(tab.getByRole('button', { name: 'Facebook post' })).toHaveAttribute('aria-pressed', 'true');
    await expect(tab.getByRole('button', { name: 'Status and TikTok' })).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => tab.evaluate(() => document.querySelector('canvas').height), { timeout: 20_000 }).toBe(1080);
    await expect.poll(() => pixel(tab, 340, 490), { timeout: 20_000 }).toEqual([47, 111, 219, 255]);

    await tab.getByRole('button', { name: 'Share picture' }).click();
    // Under a busy machine the picture can take a few seconds to encode.
    await expect.poll(() => tab.evaluate(() => window.shared.length), { timeout: 20_000 }).toBe(1);
    const shared = await tab.evaluate(() => window.shared[0]);
    assert.equal(shared.files.length, 1);
    assert.equal(shared.files[0].type, 'image/png');
    assert.equal(shared.files[0].name, 'leather-office-shoes-for-long-working-da-square.png');
    assert.ok(shared.files[0].size > 10_000);
    assert.match(shared.text, /Leather office shoes for long working days · USh\s?95,000 · Akello Shoes/);
    assert.ok(shared.text.endsWith(`Order here. No account needed. ${link}`));
    await expect(tab.locator('[data-share-status]')).toHaveText('Shared. Thank you for selling on Classic Mart.', { timeout: 20_000 });

    await tab.getByRole('button', { name: 'Copy caption' }).click();
    await expect(tab.locator('[data-share-status]')).toHaveText('Caption copied. Paste it under your post.');
    assert.equal(await tab.evaluate(() => navigator.clipboard.readText()), shared.text);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('a computer that cannot share pictures downloads the card instead', { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    const { ctx, tab, errors } = await open(browser, { share: false });
    await expect.poll(() => pixel(tab, 540, 700), { timeout: 20_000 }).toEqual([47, 111, 219, 255]);
    for (const name of ['Share picture', 'Download picture']) {
      const download = tab.waitForEvent('download');
      await tab.getByRole('button', { name }).click();
      const file = await download;
      assert.equal(file.suggestedFilename(), 'leather-office-shoes-for-long-working-da-story.png');
      const saved = await fs.readFile(await file.path());
      const meta = await sharp(saved).metadata();
      assert.deepEqual([meta.format, meta.width, meta.height], ['png', 1080, 1920]);
    }
    await expect(tab.locator('[data-share-status]')).toHaveText('Picture saved. Post it from your phone gallery.', { timeout: 20_000 });
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    await browser.close();
  }
});
