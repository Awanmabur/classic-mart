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

// A page whose assistant answers in pieces, the way the server streams them.
function streamedAnswers() {
  const real = window.fetch;
  window.asked = [];
  window.fetch = (url, options = {}) => {
    if (!String(url).endsWith('/assistant/command')) return real(url, options);
    const body = JSON.parse(options.body), encoder = new TextEncoder();
    window.asked.push(body);
    const stream = new ReadableStream({
      start(controller) {
        const send = value => controller.enqueue(encoder.encode(JSON.stringify(value) + '\n'));
        options.signal?.addEventListener('abort', () => { window.stopped = (window.stopped || 0) + 1; controller.error(new DOMException('stopped', 'AbortError')); });
        const product = { id: 'prd_a', name: 'Leather office shoes', price: 95000, currency: 'UGX', stock: 4, image: '', variantId: 'var_a', options: 2, href: '/products/prd_a' };
        window.next = { send, product, done: reply => { send({ type: 'done', reply: { intent: 'answer', language: 'en', products: [], actions: [], templates: {}, ...reply } }); controller.close(); } };
      },
    });
    return Promise.resolve(new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } }));
  };
}

test('answers appear as they are written, a new message interrupts, and the talk carries on across pages', { timeout: 40_000 }, async () => {
  await withBrowser(async browser => {
    const { ctx } = await context(browser, 'https://stream.example', { html: page('<h1>Classic Mart</h1>') });
    await ctx.addInitScript(streamedAnswers);
    const tab = await ctx.newPage(), errors = [];
    tab.on('pageerror', error => errors.push(error.message));
    await tab.goto('https://stream.example/');
    await tab.evaluate(() => { window.ClassicMartCart.getItems = () => [{ id: 'var_z', quantity: 2, product: { id: 'prd_z', name: 'Rice 25kg' } }]; window.ClassicMartCart.remove = async id => { window.removed = id; }; });
    await tab.getByRole('button', { name: launcherName }).click();
    await expect(tab.locator('.cm-assistant-suggestion').first()).toBeVisible();
    const type = async text => { await tab.getByLabel('Message Classic').fill(text); await tab.keyboard.press('Enter'); };
    await type('shoes for a wedding');
    await expect(tab.locator('.cm-assistant-typing')).toBeVisible();
    const spokenBefore = await tab.evaluate(() => window.spoken.length);
    await tab.evaluate(() => { window.next.send({ type: 'products', products: [window.next.product] }); window.next.send({ type: 'text', text: 'These leather ' }); });
    await expect(tab.locator('.cm-assistant-card')).toHaveCount(1);
    await expect(tab.locator('.cm-assistant-card-add')).toHaveText('Choose');
    await expect(tab.locator('.cm-assistant-bubble.is-classic').last()).toHaveText('These leather');
    // A new message does not wait for the old answer.
    await type('no, take the rice out of my cart');
    await expect.poll(() => tab.evaluate(() => window.stopped)).toBe(1);
    await expect.poll(() => tab.evaluate(() => window.asked.length)).toBe(2);
    const second = await tab.evaluate(() => window.asked[1].context);
    assert.deepEqual(second.cart, [{ name: 'Rice 25kg', quantity: 2, productId: 'prd_z', variantId: 'var_z' }]);
    assert.deepEqual(second.results.map(row => [row.id, row.options]), [['prd_a', 2]]);
    assert.ok(second.history.some(row => row.role === 'shopper' && row.text === 'shoes for a wedding'));
    await tab.evaluate(() => window.next.done({ say: '', actions: [{ type: 'remove_from_cart', index: 1, productId: 'prd_z', variantId: 'var_z', name: 'Rice 25kg', quantity: 0 }], templates: { removed: '{name} is out of your cart.' }, suggestions: ['Show me more'] }));
    await expect(tab.locator('.cm-assistant-bubble').last()).toHaveText('Rice 25kg is out of your cart.');
    assert.equal(await tab.evaluate(() => window.removed), 'var_z');
    assert.equal(await tab.evaluate(() => window.spoken.length), spokenBefore, 'a typed message gets a written answer');
    await tab.getByRole('button', { name: 'Show me more' }).click();
    await expect.poll(() => tab.evaluate(() => window.asked.length)).toBe(3);
    await tab.evaluate(() => { window.next.send({ type: 'text', text: 'Opening your cart.' }); window.next.done({ say: 'Opening your cart.', actions: [{ type: 'navigate', href: '/cart' }] }); });
    await tab.waitForURL('https://stream.example/cart');
    await expect(tab.locator('#cmAssistantPanel')).toBeVisible();
    await expect(tab.locator('.cm-assistant-bubble').last()).toHaveText('Opening your cart.');
    await expect(tab.locator('.cm-assistant-bubble').first()).toHaveText('shoes for a wedding');
    const axe = await new AxeBuilder({ page: tab }).include('#cmAssistantPanel').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    assert.deepEqual(axe.violations.map(row => row.id), []);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
});

test('half way through a form a question is answered, then the form goes on, and personal details stay on the page', { timeout: 40_000 }, async () => {
  await withBrowser(async browser => {
    const { ctx, calls } = await context(browser, 'https://form.example', { html: page(signup), command: () => ({ intent: 'answer', language: 'en', say: 'It is free to sell.', actions: [], products: [] }) });
    const tab = await ctx.newPage();
    await tab.goto('https://form.example/');
    await tab.evaluate(() => sessionStorage.setItem('classic-mart:assistant:v1', JSON.stringify({ mode: 'seller_signup', modeStarted: Date.now(), conversation: true, updatedAt: Date.now() })));
    await tab.goto('https://form.example/signup');
    const answer = async text => { await expect(tab.locator('.cm-assistant-panel')).toHaveAttribute('data-state', 'listening'); await tab.evaluate(value => window.hear(value), text); };
    const lastSaid = () => tab.evaluate(() => window.spoken.at(-1));
    await answer('My name is Grace Nakato.');
    await expect(tab.locator('#signUpName')).toHaveValue('Grace Nakato');
    await expect.poll(lastSaid).toBe(phrases.ask_email);
    await answer('how much does it cost to sell?');
    await expect.poll(() => tab.evaluate(() => window.spoken.slice(-2).join(' '))).toBe(`It is free to sell. ${phrases.ask_email}`);
    assert.equal(calls.commands[0].context.asking, phrases.ask_email);
    assert.ok(!JSON.stringify(calls.commands).includes('Grace'), 'form answers are not sent with the conversation');
    await answer('hmm');
    await expect.poll(lastSaid).toContain('What is your email address?');
    await expect(tab.locator('#signUpEmail')).toHaveValue('');
    await answer('grace at example dot com');
    await expect(tab.locator('#signUpEmail')).toHaveValue('grace@example.com');
    await ctx.close();
  });
});

test('a browser that cannot hear speech records one sentence and sends it to be understood', { timeout: 40_000 }, async () => {
  await withBrowser(async browser => {
    const { ctx, calls } = await context(browser, 'https://record.example', { command: () => ({ intent: 'answer', language: 'en', say: 'Here are shoes.', actions: [], products: [] }) });
    let heard = null;
    await ctx.route('https://record.example/api/v1/assistant/session**', route => route.fulfill({ json: { csrfToken: 'assistant-csrf', country: { code: 'UG', currency: 'UGX' }, language: 'en', phrases, canHear: true } }));
    await ctx.route('https://record.example/api/v1/assistant/listen', route => { heard = { type: route.request().headers()['content-type'], token: route.request().headers()['x-csrf-token'] }; return route.fulfill({ json: { text: 'nataka viatu' } }); });
    await ctx.addInitScript(() => {
      window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined;
      window.AudioContext = undefined; window.webkitAudioContext = undefined;
      window.tracks = 0;
      navigator.mediaDevices.getUserMedia = async () => { window.tracks++; return { getTracks: () => [{ stop() { window.tracks--; } }] }; };
      window.MediaRecorder = class { constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm;codecs=opus'; } start() { this.state = 'recording'; } stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['sound']) }); this.onstop(); } static isTypeSupported() { return true; } };
    });
    const tab = await ctx.newPage();
    await tab.goto('https://record.example/');
    await tab.getByRole('button', { name: launcherName }).click();
    await expect(tab.locator('.cm-assistant-panel')).toHaveAttribute('data-state', 'listening');
    await tab.getByRole('button', { name: 'Speak to Classic' }).click();
    await expect.poll(() => calls.commands[0]?.text).toBe('nataka viatu');
    assert.match(heard.type, /multipart\/form-data/);
    assert.equal(heard.token, 'assistant-csrf');
    await expect.poll(() => tab.evaluate(() => window.spoken.at(-1))).toBe('Here are shoes.');
    await ctx.close();
  });
});
