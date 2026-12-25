import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const script = await fs.readFile(new URL('../public/group-buy.js', import.meta.url), 'utf8');
const styles = await fs.readFile(new URL('../public/group-buy.css', import.meta.url), 'utf8');
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Product</title><link rel="stylesheet" href="/group-buy.css"></head><body>
<main><h1>Pishori Rice 5 kg</h1><div id="preview"></div></main><script src="/group-buy.js"></script></body></html>`;
const offer = { offer: { groupPriceMinor: 18000, regularPriceMinor: 21000, currency: 'UGX', groupSize: 3, savingPercent: 14 },
  groups: [{ token: 'tok_amina', leader: 'Amina', joined: 2, spotsLeft: 1, minutesLeft: 190 }], mine: null, join: { mode: 'code' }, csrfToken: 'csrf-1' };

test('a product shows the group price and open groups, and a place needs a first name and a phone number confirmed by a text code', { timeout: 40_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 380, height: 820 } });
    const posts = [];
    await ctx.route('https://shop.example/**', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.pathname === '/group-buy.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      if (url.pathname === '/group-buy.css') return route.fulfill({ contentType: 'text/css', body: styles });
      if (url.pathname === '/api/v1/group-buys/products/prd_rice') return route.fulfill({ contentType: 'application/json', body: JSON.stringify(offer) });
      if (url.pathname === '/api/v1/group-buys/products/prd_member') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...offer, join: { mode: 'account', phoneEnding: '789' } }) });
      if (url.pathname === '/api/v1/group-buys/products/prd_guest') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...offer, join: { mode: 'sign_in' } }) });
      if (url.pathname === '/api/v1/group-buys/products/prd_plain') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ offer: null, groups: [], mine: null, csrfToken: 'csrf-1' }) });
      if (request.method() === 'POST') {
        posts.push({ path: url.pathname, csrf: request.headers()['x-csrf-token'], body: request.postDataJSON() });
        if (url.pathname === '/api/v1/group-buys/phone-code') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ sent: true, phoneEnding: '456' }) });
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
    await expect(box.locator('p').first()).toHaveText('Save 14% when 3 people buy together. Joining is free. We text you a code: one place per phone number.');
    const join = box.getByRole('button', { name: /Join Amina's group/ });
    await expect(join.locator('small span').first()).toHaveText('1 spot left');
    await expect(join.locator('small span').last()).toHaveText('3 h left');
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing overflows on a phone');

    // Joining asks for a first name and a phone number, texts a code, then opens the group.
    await join.click();
    const name = box.getByLabel('Your first name');
    await expect(name).toBeFocused();
    await name.fill('Brian');
    await box.getByLabel('Your phone number').fill('0772 123 456');
    const code = box.getByLabel('The 6-digit code we texted you');
    await expect(code).toBeHidden();
    await box.getByRole('button', { name: 'Text me a code' }).click();
    await expect(code).toBeVisible();
    await expect(code).toBeFocused();
    await expect(box.locator('[data-group-sent]')).toHaveText('We texted a code to the number ending 456.');
    // Changing the number goes back a step; the new number needs its own code.
    await box.getByLabel('Your phone number').fill('0772 123 457');
    await expect(code).toBeHidden();
    await expect(box.getByRole('button', { name: 'Text me a code' })).toBeVisible();
    await box.getByLabel('Your phone number').fill('0772 123 456');
    await box.getByRole('button', { name: 'Text me a code' }).click();
    await code.fill('123456');
    await box.getByRole('button', { name: 'Join the group' }).click();
    await tab.waitForURL('https://shop.example/group/tok_new');
    assert.deepEqual(posts, [
      { path: '/api/v1/group-buys/phone-code', csrf: 'csrf-1', body: { phone: '0772 123 456', token: 'tok_amina' } },
      { path: '/api/v1/group-buys/phone-code', csrf: 'csrf-1', body: { phone: '0772 123 456', token: 'tok_amina' } },
      { path: '/api/v1/group-buys/tok_amina/join', csrf: 'csrf-1', body: { name: 'Brian', phone: '0772 123 456', code: '123456' } },
    ]);

    // A signed-in shopper with a confirmed number skips the code.
    posts.length = 0;
    await tab.goto('https://shop.example/products/prd_member');
    await tab.evaluate(() => { document.querySelector('#preview').innerHTML = '<div class="cm-group-offer" data-group-buy data-product-id="prd_member" hidden></div>'; });
    const member = tab.locator('[data-product-id="prd_member"]');
    await member.getByRole('button', { name: 'Start a group' }).click();
    await expect(member.getByLabel('Your phone number')).toHaveCount(0);
    await expect(member.locator('.cm-group-name small')).toHaveText('Your place uses your confirmed phone number ending 789.');
    await member.getByLabel('Your first name').fill('Amina');
    await member.getByRole('button', { name: 'Start the group' }).click();
    await tab.waitForURL('https://shop.example/group/tok_new');
    assert.deepEqual(posts, [{ path: '/api/v1/group-buys', csrf: 'csrf-1', body: { productId: 'prd_member', name: 'Amina' } }]);

    // While text messages are off, a guest is sent to sign in.
    await tab.goto('https://shop.example/products/prd_guest');
    await tab.evaluate(() => { document.querySelector('#preview').innerHTML = '<div class="cm-group-offer" data-group-buy data-product-id="prd_guest" hidden></div>'; });
    const guest = tab.locator('[data-product-id="prd_guest"]');
    await expect(guest.locator('p').first()).toHaveText('Save 14% when 3 people buy together. Joining is free. Sign in to take a place.');
    await guest.getByRole('button', { name: 'Start a group' }).click();
    await expect(guest.getByRole('link', { name: 'Sign in to join' })).toHaveAttribute('href', '/login?next=%2Fproducts%2Fprd_guest');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
