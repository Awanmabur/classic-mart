import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const script = await fs.readFile(new URL('../public/voice-concierge.js', import.meta.url), 'utf8');
const styles = await fs.readFile(new URL('../public/voice-concierge.css', import.meta.url), 'utf8');
const launcherName = 'Talk to Classic, your shopping assistant';
const phrases = {
  welcome: 'Hello and welcome to Classic Mart!', welcome_back: 'Welcome back!', tap_to_talk: 'Tap to talk', type_here: 'Or type here',
  listening: 'Listening…', thinking: 'One moment…', tap_continue: 'Tap anywhere to continue', voice_unsupported: 'Type instead.',
  form_done: 'The form is filled.', type_password: 'Type your password yourself.', ask_name: 'What is your full name?',
  ask_email: 'What is your email address?', ask_phone: 'What is your phone number?', stop: 'Okay.', not_understood: 'Sorry.',
};
const products = [
  { id: 'prd_a', name: 'Leather office shoes', price: 95000, currency: 'UGX', stock: 4, image: '/media/a.jpg', variantId: 'var_a', href: '/products/prd_a?country=UG' },
  { id: 'prd_b', name: 'Nike running shoes', price: 180000, currency: 'UGX', stock: 2, image: '/media/b.jpg', variantId: 'var_b', href: '/products/prd_b?country=UG' },
];

function setup() {
  window.starts = 0; window.spoken = []; window.added = [];
  window.SpeechRecognition = class {
    start() { window.starts++; window.recognition = this; this.onstart?.(); }
    stop() { this.onend?.(); }
    abort() {}
  };
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  Object.defineProperty(window, 'speechSynthesis', { value: {
    cancel() {}, getVoices() { return []; },
    speak(utterance) { window.spoken.push(utterance.text); setTimeout(() => { utterance.onstart?.(); utterance.onend?.(); }, 5); },
  } });
  window.hear = text => window.recognition?.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: true })] });
  window.ClassicMartCart = { add: (product, quantity) => { window.added.push([product.id, product.variantId, quantity]); return Promise.resolve(); } };
}
const page = body => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/assistant.css"><script defer src="/assistant.js"></script></head><body><main>${body}</main></body></html>`;
const signup = '<h1>Create account</h1><form><label>Full name<input id="signUpName" name="name" required></label><label>Email<input id="signUpEmail" name="email" type="email" required></label><label>Phone<input id="signUpPhone" name="phone" type="tel" required></label><label>Password<input id="signUpPassword" name="password" type="password" required></label><button type="submit">Create</button></form>';

async function withBrowser(work) {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try { await work(browser); } finally { await browser.close(); }
}
async function context(browser, origin, handlers = {}, options = {}) {
  const ctx = await browser.newContext(options);
  await ctx.addInitScript(setup);
  const calls = { session: 0, commands: [] };
  await ctx.route(`${origin}/**`, route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/assistant.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: styles });
    if (url.pathname === '/assistant.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
    if (url.pathname === '/api/v1/assistant/session') {
      calls.session++;
      return route.fulfill({ json: { csrfToken: 'assistant-csrf', country: { code: 'UG', currency: 'UGX', locale: 'en-UG' }, language: url.searchParams.get('language') || 'en', phrases, signedIn: false, seller: false } });
    }
    if (url.pathname === '/api/v1/assistant/command') {
      assert.equal(route.request().headers()['x-csrf-token'], 'assistant-csrf');
      const body = route.request().postDataJSON();
      calls.commands.push(body);
      return route.fulfill({ json: handlers.command ? handlers.command(body) : { intent: 'unknown', language: 'en', say: 'Sorry.', actions: [], products: [] } });
    }
    if (url.pathname.startsWith('/media/')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>' });
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: handlers.html || page('<h1>Classic Mart</h1><p>Shop everything for everyone in one place.</p>') });
  });
  return { ctx, calls };
}

test('first visit shows a welcome with languages; a tap greets in that language and starts listening', { timeout: 40_000 }, async () => {
  await withBrowser(async browser => {
    for (const viewport of [{ width: 1366, height: 900 }, { width: 360, height: 740 }]) {
      const { ctx, calls } = await context(browser, 'https://welcome.example', {}, { viewport });
      const tab = await ctx.newPage(), errors = [];
      tab.on('pageerror', error => errors.push(error.message));
      await tab.goto('https://welcome.example/');
      const welcome = tab.getByRole('region', { name: 'Classic shopping assistant welcome' });
      await expect(welcome).toBeVisible();
      assert.equal(await tab.evaluate(() => window.starts), 0, 'the microphone never starts before a tap');
      assert.equal(calls.session, 0, 'an ordinary page view creates no assistant session');
      const box = await welcome.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= viewport.width && box.y >= 0 && box.y + box.height <= viewport.height);
      await tab.getByRole('button', { name: 'Kiswahili' }).click();
      await expect.poll(() => tab.evaluate(() => window.spoken[0])).toBe(phrases.welcome);
      await expect.poll(() => tab.evaluate(() => window.starts)).toBe(1);
      const panel = tab.getByRole('region', { name: 'Classic shopping assistant' });
      await expect(panel).toBeVisible();
      await expect(tab.locator('.cm-assistant-language-select')).toHaveValue('sw');
      const axe = await new AxeBuilder({ page: tab }).include('#cmAssistantPanel').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
      assert.deepEqual(axe.violations.map(row => ({ id: row.id, nodes: row.nodes.map(node => node.target) })), []);
      await tab.reload();
      await tab.waitForTimeout(1200);
      await expect(welcome).toBeHidden();
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });
});

test('spoken search shows numbered results, and "add the second one" puts that product in the cart', { timeout: 40_000 }, async () => {
  await withBrowser(async browser => {
    const { ctx, calls } = await context(browser, 'https://shop.example', {
      command(body) {
        if (/shoes/.test(body.text)) return { intent: 'search', language: 'en', say: 'I found 2 matches for shoes.', products, query: 'shoes', maxPrice: null, actions: [{ type: 'show_results', append: false }] };
        if (/second/.test(body.text)) return { intent: 'add_to_cart', language: 'en', say: '', products: [], actions: [{ type: 'add_to_cart', index: 2, quantity: 1 }], templates: { added: 'Done! {name} is in your cart.', which_product: 'Which product?' } };
        return { intent: 'unknown', language: 'en', say: 'Sorry.', actions: [], products: [] };
      },
    });
    const tab = await ctx.newPage();
    await tab.goto('https://shop.example/');
    await tab.getByRole('button', { name: launcherName }).click();
    await expect.poll(() => tab.evaluate(() => window.starts)).toBeGreaterThan(0);
    await expect(tab.locator('.cm-assistant-panel')).toHaveAttribute('data-state', 'listening');
    await tab.evaluate(() => window.hear('find shoes'));
    await expect(tab.locator('.cm-assistant-card')).toHaveCount(2);
    await expect(tab.locator('.cm-assistant-card').nth(1)).toContainText('Nike running shoes');
    await expect(tab.locator('.cm-assistant-card').nth(1)).toContainText('180,000');
    await expect(tab.locator('.cm-assistant-panel')).toHaveAttribute('data-state', 'listening');
    await tab.evaluate(() => window.hear('add the second one to my cart'));
    await expect.poll(() => tab.evaluate(() => window.added)).toEqual([['prd_b', 'var_b', 1]]);
    await expect.poll(() => tab.evaluate(() => window.spoken.at(-1))).toBe('Done! Nike running shoes is in your cart.');
    assert.equal(calls.commands[1].context.resultCount, 2);
    // Typed requests work without a microphone, in any language.
    await tab.getByLabel('Message Classic').fill('nataka viatu');
    await tab.getByRole('button', { name: 'Send message' }).click();
    await expect.poll(() => calls.commands.length).toBe(3);
    // Results stay with the visitor on the next page.
    await tab.reload();
    await tab.getByRole('button', { name: launcherName }).click();
    await expect(tab.locator('.cm-assistant-card')).toHaveCount(2);
    await tab.getByRole('button', { name: 'Close assistant' }).click();
    await expect(tab.locator('#cmAssistantPanel')).toBeHidden();
    await ctx.close();
  });
});

test('seller signup is filled by voice, but the password is never asked for out loud', { timeout: 40_000 }, async () => {
  await withBrowser(async browser => {
    const { ctx } = await context(browser, 'https://sell.example', { html: page(signup) });
    const tab = await ctx.newPage();
    await tab.goto('https://sell.example/');
    await tab.evaluate(() => sessionStorage.setItem('classic-mart:assistant:v1', JSON.stringify({ mode: 'seller_signup', modeStarted: Date.now(), conversation: true, updatedAt: Date.now() })));
    await tab.goto('https://sell.example/signup');
    const answer = async text => {
      await expect(tab.locator('.cm-assistant-panel')).toHaveAttribute('data-state', 'listening');
      await tab.evaluate(value => window.hear(value), text);
    };
    await expect.poll(() => tab.evaluate(() => window.spoken.at(-1))).toBe(phrases.ask_name);
    await answer('Grace Nakato');
    await answer('grace at example dot com');
    await answer('0701 234 567');
    await expect(tab.locator('#signUpName')).toHaveValue('Grace Nakato');
    await expect(tab.locator('#signUpEmail')).toHaveValue('grace@example.com');
    await expect(tab.locator('#signUpPhone')).toHaveValue('0701234567');
    await expect(tab.locator('#signUpPassword')).toBeFocused();
    await expect(tab.locator('#signUpPassword')).toHaveValue('');
    assert.ok((await tab.evaluate(() => window.spoken.at(-1))).startsWith(phrases.type_password));
    await expect(tab.locator('#cmAssistantPanel')).toBeHidden();
    await ctx.close();
  });
});

test('without speech support the assistant still works by typing', { timeout: 30_000 }, async () => {
  await withBrowser(async browser => {
    const { ctx, calls } = await context(browser, 'https://typed.example');
    await ctx.addInitScript(() => { window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined; });
    const tab = await ctx.newPage();
    await tab.goto('https://typed.example/');
    await tab.getByRole('button', { name: launcherName }).click();
    await expect(tab.locator('.cm-assistant-status')).toContainText('Type instead.');
    await tab.getByLabel('Message Classic').fill('help');
    await tab.keyboard.press('Enter');
    await expect.poll(() => calls.commands.length).toBe(1);
    await ctx.close();
  });
});
