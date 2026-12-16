import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { chromium, expect } from '@playwright/test';

const source = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const mobileCss = source('public/approved-dashboard/mobile-header.css');
const sharedAssets = source('views/partials/flash-assets.ejs');
const previewJs = source('public/product-preview.js');
const previewData = source('public/product-sharing.js');
const modalCss = source('public/platform-polish.css');
const dashboard = source('views/approved-dashboard.ejs');

test('approved dashboard includes the cross-role phone header without a global loader', () => {
  assert.match(dashboard, /approved-dashboard\/mobile-header\.css/);
  assert.match(mobileCss, /max-width:\s*760px/);
  assert.match(mobileCss, /\.topbar #searchForm\s*\{\s*display:\s*none !important/);
  assert.match(mobileCss, /\.topbar \.dashboard-brand-logo/);
  assert.match(mobileCss, /\.topbar \.mobile-menu/);
  assert.doesNotMatch(sharedAssets, /loading-feedback/);
  assert.doesNotMatch(modalCss, /cmPreviewSpin/);
  assert.doesNotMatch(modalCss, /body \.product-badge\.badge-red/);
});

test('single-product preview does not block on full catalog and still validates current product before rendering', () => {
  const start = previewJs.indexOf('async function openProduct(');
  const end = previewJs.indexOf('async function addSelectedToCart', start);
  const body = previewJs.slice(start, end);
  assert.ok(body.indexOf('openModal(returnFocus)') < body.indexOf('ClassicMartProductPreviewData.load(id)'));
  assert.doesNotMatch(body, /await ensureCatalogue\(\)/);
  assert.match(previewData, /payload\.product\?\.id !== id/);
  assert.match(body, /renderProduct\(product\)/);
  assert.match(body, /const catalogueTask =/);
  assert.match(body, /configureToolbar\(product\)/);
});

test('product preview shares overlapping requests and refreshes again on a later open', async () => {
  const requests = [];
  const window = {};
  vm.runInNewContext(previewData, {
    window,
    document: { addEventListener() {} },
    fetch(url, options) {
      const { promise, resolve } = Promise.withResolvers();
      requests.push({ url, options, resolve });
      return promise;
    },
  });
  const { load } = window.ClassicMartProductPreviewData;
  const first = load('prd_example');
  assert.equal(load('prd_example'), first);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.cache, 'no-store');
  requests[0].resolve({ ok: true, json: async () => ({ product: { id: 'prd_example', price: 500 } }) });
  assert.equal((await first).price, 500);
  const next = load('prd_example');
  assert.equal(requests.length, 2);
  requests[1].resolve({ ok: true, json: async () => ({ product: { id: 'prd_other' } }) });
  await assert.rejects(next, /could not be refreshed/);
});

test('mobile dashboard header preserves logo left, AI then menu right, and hides search', { timeout: 30_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    for (const workspace of ['customer', 'seller', 'admin']) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>*{box-sizing:border-box}body{margin:0}.topbar{position:fixed;top:0;width:100%;height:88px;display:grid;grid-template-columns:260px 1fr auto}.brand-area,.top-actions{display:flex;align-items:center}.mobile-menu{display:none}.dashboard-brand-logo{width:188px;height:60px}.search{display:flex}.ai-button{width:90px;height:42px}.dashboard{padding:150px 12px}</style><style>'+mobileCss+'</style></head><body data-dashboard-workspace="'+workspace+'"><header class="topbar"><div class="brand-area"><a class="dashboard-brand" href="/"><img class="dashboard-brand-logo" alt="Classic Mart" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E"></a></div><form id="searchForm" class="search"><input aria-label="Search dashboard"></form><div class="top-actions"><button id="classicAiBtn" class="ai-button"><span>AI</span></button><button id="mobileMenuBtn" class="mobile-menu" aria-label="Open navigation">Menu</button><button class="categories-button">Categories</button></div></header><main class="dashboard">Content</main></body></html>');
      const search = page.locator('#searchForm');
      await expect(search).toBeHidden();
      const logo = await page.locator('.dashboard-brand-logo').boundingBox();
      const ai = await page.locator('#classicAiBtn').boundingBox();
      const menu = await page.locator('#mobileMenuBtn').boundingBox();
      assert.ok(logo.x < ai.x && ai.x < menu.x, 'logo / AI / menu order: ' + workspace);
      assert.ok(menu.x + menu.width <= 390 && logo.x >= 0);
      assert.ok(!await page.evaluate(() => document.documentElement.scrollWidth > innerWidth));
      await page.close();
    }
  } finally { await browser.close(); }
});

test('approved cart palette stays orange, while genuine delivered or verified statuses remain semantic', () => {
  const storefront = source('public/storefront-pages.css');
  const dashboardCss = source('public/approved-dashboard/styles.css');
  const rule = (css, selector) => {
    const start = css.indexOf(selector + ' {');
    assert.ok(start >= 0, 'Expected selector: ' + selector);
    return css.slice(start, css.indexOf('}', start) + 1);
  };
  for (const selector of ['.checkout-step.complete b', '.checkout-step.complete strong', '.checkout-step-line.complete', '.cart-coupon-status']) {
    const actual = rule(storefront, selector);
    assert.doesNotMatch(actual, /#(?:159c6a|137a55|16804e)\b/i, selector + ' must not be green');
  }
  for (const selector of ['.deal-badge', '.free-text', '.cart-layout .secure-checkout svg']) {
    assert.doesNotMatch(rule(dashboardCss, selector), /#(?:16863b|e4f7e9)\b/i, selector + ' uses approved orange palette');
  }
  assert.match(rule(storefront, '.checkout-step.complete b'), /var\(--orange/);
  assert.match(rule(dashboardCss, '.free-text'), /var\(--blue\)/);
  assert.match(rule(dashboardCss, '.cart-layout .secure-checkout svg'), /var\(--blue\)/);
  assert.match(rule(dashboardCss, '.secure-checkout svg'), /#16863b/, 'other verified/security indicators retain the approved status palette');
  assert.match(rule(dashboardCss, '.status-pill.delivered'), /#16863b/, 'real delivery success remains distinguishable');
});
