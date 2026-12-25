import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const script = await fs.readFile(new URL('../public/app-alerts.js', import.meta.url), 'utf8');
const styles = await fs.readFile(new URL('../public/app-alerts.css', import.meta.url), 'utf8');
const newKey = () => { const keys = crypto.createECDH('prime256v1'); keys.generateKeys(); return keys.getPublicKey().toString('base64url'); };
const serverKey = newKey();
// What the browser would hand over for this phone, made fresh for each run.
const deviceKeys = { p256dh: newKey(), auth: crypto.randomBytes(16).toString('base64url') };

const page = (slot = '<div data-phone-alerts data-order-id="ord_test1234" hidden></div>') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Track order</title>
<link rel="stylesheet" href="/app-alerts.css"></head><body><header class="site-header"><a href="/">Classic Mart</a></header>
<main><h1>Your order</h1>${slot}</main><script src="/app-alerts.js" defer></script></body></html>`;

// Stands in for the browser's push service, which a test machine cannot reach.
const fakePush = ({ permission = 'default', grant = 'granted', push = true, userAgent = '' } = {}) => `(() => {
  let permission = ${JSON.stringify(permission)}, current = null;
  window.__calls = [];
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/test-device', options: { applicationServerKey: null },
    toJSON() { return { endpoint: this.endpoint, expirationTime: null, keys: ${JSON.stringify(deviceKeys)} }; },
    async unsubscribe() { current = null; window.__calls.push('unsubscribe'); return true; },
  };
  const registration = { pushManager: {
    async getSubscription() { return current; },
    async subscribe(options) { window.__calls.push(['subscribe', options.userVisibleOnly, options.applicationServerKey.length]); current = subscription; return subscription; },
  } };
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { async getRegistration() { return registration; }, async register() { return registration; }, ready: Promise.resolve(registration), addEventListener() {} } });
  ${push ? 'window.PushManager = function PushManager() {};' : 'delete window.PushManager;'}
  window.Notification = class { static get permission() { return permission; } static async requestPermission() { permission = ${JSON.stringify(grant)}; return permission; } };
  ${userAgent ? `Object.defineProperty(navigator, 'userAgent', { get: () => ${JSON.stringify(userAgent)} });` : ''}
})();`;

async function open(browser, { slot, push = {}, install = null, storage = {} } = {}) {
  const ctx = await browser.newContext({ locale: 'en-US' });
  const requests = [];
  await ctx.route('https://shop.example/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/app-alerts.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
    if (url.pathname === '/app-alerts.css') return route.fulfill({ contentType: 'text/css', body: styles });
    if (url.pathname === '/api/v1/web-push/key') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ publicKey: serverKey, csrfToken: 'csrf-test-token', signedIn: false }) });
    if (url.pathname.startsWith('/api/v1/web-push/')) {
      const body = JSON.parse(route.request().postData() || '{}');
      requests.push({ path: url.pathname, body, csrf: route.request().headers()['x-csrf-token'] });
      if (url.pathname.endsWith('/status')) {
        const followed = requests.some(row => row.path === '/api/v1/web-push/subscriptions' && row.body.orderId === body.orderId);
        const stopped = requests.some(row => row.path.endsWith('/stop'));
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ active: !stopped || followed, following: followed, account: false }) });
      }
      return route.fulfill({ status: url.pathname.endsWith('/subscriptions') ? 201 : 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: page(slot) });
  });
  await ctx.addInitScript(fakePush(push));
  await ctx.addInitScript(({ entries, install }) => {
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
    if (install) window.ClassicMartInstall = { available: () => true, prompt: async () => { window.__installAsked = true; return install === 'accept'; } };
  }, { entries: storage, install });
  const tab = await ctx.newPage();
  const errors = [];
  tab.on('pageerror', error => errors.push(error.message));
  return { ctx, tab, requests, errors };
}

test('a guest turns on alerts for an order in one tap, and can turn them off again', { timeout: 40_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    const { ctx, tab, requests, errors } = await open(browser);
    await tab.goto('https://shop.example/track-order?order=ord_test1234');
    const card = tab.locator('[data-phone-alerts]');
    await expect(card.locator('strong')).toHaveText('Get alerts on this phone');
    await expect(card).toContainText('No account needed');
    await card.getByRole('button', { name: 'Turn on alerts' }).click();
    await expect(card.locator('strong')).toHaveText('This phone gets alerts for this order');
    assert.deepEqual(await tab.evaluate(() => window.__calls), [['subscribe', true, 65]], 'a visible alert, signed for this server');
    const saved = requests.find(row => row.path === '/api/v1/web-push/subscriptions');
    assert.equal(saved.csrf, 'csrf-test-token');
    assert.equal(saved.body.orderId, 'ord_test1234');
    assert.equal(saved.body.language, 'en');
    assert.equal(saved.body.subscription.endpoint, 'https://fcm.googleapis.com/fcm/send/test-device');
    assert.equal(await tab.evaluate(() => localStorage.getItem('classic-mart:phone-alerts')), 'on');
    assert.equal(await tab.evaluate(() => window.ClassicMartPhoneAlerts.endpoint()), 'https://fcm.googleapis.com/fcm/send/test-device');

    await card.getByRole('button', { name: 'Turn off' }).click();
    await expect(card.getByRole('button', { name: 'Turn on alerts' })).toBeVisible();
    assert.deepEqual(requests.filter(row => row.path.endsWith('/stop')).map(row => row.body), [{ endpoint: 'https://fcm.googleapis.com/fcm/send/test-device' }]);
    assert.equal(await tab.evaluate(() => localStorage.getItem('classic-mart:phone-alerts')), 'off');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await browser.close(); }
});

test('blocked alerts and iPhone browsers get plain instructions instead of a button', { timeout: 40_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    const blocked = await open(browser, { push: { permission: 'denied' } });
    await blocked.tab.goto('https://shop.example/track-order');
    await expect(blocked.tab.locator('[data-phone-alerts] strong')).toHaveText('Alerts are blocked');
    assert.equal(await blocked.tab.locator('[data-phone-alerts] button').count(), 0);
    await blocked.ctx.close();

    const refused = await open(browser, { push: { grant: 'denied' } });
    await refused.tab.goto('https://shop.example/track-order');
    await refused.tab.getByRole('button', { name: 'Turn on alerts' }).click();
    await expect(refused.tab.locator('.cm-phone-alerts-error')).toHaveText('Alerts are blocked. Allow notifications for Classic Mart in your browser settings.');
    assert.equal(refused.requests.length, 0, 'nothing is saved when the shopper says no');
    await refused.ctx.close();

    const iphone = await open(browser, { push: { push: false, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' } });
    await iphone.tab.goto('https://shop.example/track-order');
    await expect(iphone.tab.locator('[data-phone-alerts] p')).toContainText('add Classic Mart to your Home Screen first');

    const desktop = await open(browser, { push: { push: false } });
    await desktop.tab.goto('https://shop.example/track-order');
    await expect(desktop.tab.locator('[data-phone-alerts]')).toBeHidden();
    assert.equal(await desktop.tab.evaluate(() => window.ClassicMartPhoneAlerts.supported()), false);
    await Promise.all([iphone.ctx.close(), desktop.ctx.close()]);
  } finally { await browser.close(); }
});

test('a returning shopper is offered "add to home screen" once, and "not now" is remembered', { timeout: 40_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    // The first visit to an ordinary page shows nothing.
    const first = await open(browser, { slot: '', install: 'accept' });
    await first.tab.clock.install();
    await first.tab.goto('https://shop.example/');
    await first.tab.clock.runFor(10_000);
    assert.equal(await first.tab.locator('.cm-install-sheet').count(), 0);
    await first.ctx.close();

    const returning = await open(browser, { slot: '', install: 'accept', storage: { 'classic-mart:visits': '1' } });
    await returning.tab.clock.install();
    await returning.tab.goto('https://shop.example/');
    await returning.tab.clock.runFor(10_000);
    const sheet = returning.tab.locator('.cm-install-sheet');
    await expect(sheet.locator('strong')).toHaveText('Put Classic Mart on your home screen');
    await sheet.getByRole('button', { name: 'Install' }).click();
    assert.equal(await returning.tab.evaluate(() => window.__installAsked), true);
    await returning.tab.clock.runFor(1000);
    await expect(sheet).toHaveCount(0);
    await returning.ctx.close();

    const later = await open(browser, { slot: '', install: 'decline', storage: { 'classic-mart:visits': '3' } });
    await later.tab.clock.install();
    await later.tab.goto('https://shop.example/');
    await later.tab.clock.runFor(10_000);
    await later.tab.locator('.cm-install-sheet').getByRole('button', { name: 'Not now' }).click();
    await later.tab.clock.runFor(1000);
    assert.ok(Number(await later.tab.evaluate(() => localStorage.getItem('classic-mart:install-dismissed'))) > 0);
    await later.tab.reload();
    await later.tab.clock.runFor(10_000);
    assert.equal(await later.tab.locator('.cm-install-sheet').count(), 0, 'not again for two weeks');
    assert.deepEqual(later.errors, []);
    await later.ctx.close();
  } finally { await browser.close(); }
});
