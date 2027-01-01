import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const script = await fs.readFile(new URL('../public/chat-translate.js', import.meta.url), 'utf8');
const styles = await fs.readFile(new URL('../public/chat-translate.css', import.meta.url), 'utf8');
// The language the site is shown in, as site-language.js exposes it.
const language = `window.siteLanguage = 'sw';
window.ClassicMartLanguage = { get current() { return window.siteLanguage; } };
window.switchLanguage = code => { window.siteLanguage = code; window.dispatchEvent(new CustomEvent('classicmart:languagechange', { detail: { language: code } })); };`;
const line = (index, lang, mine, who, text) => `<p class="chat-line" data-chat-message data-thread="contact_1" data-index="${index}" data-lang="${lang}" data-mine="${mine}"><strong>${who}:</strong> <span data-chat-text translate="no">${text}</span></p>`;
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="csrf-token" content="token-1"><title>Messages</title><link rel="stylesheet" href="/chat-translate.css"></head><body>
<article>${line(0, 'sw', 'true', 'You', 'Je, mna viatu saizi 42?')}${line(1, 'en', 'false', 'Seller', 'Yes, size 42 is in stock.')}${line(2, '', 'false', 'Seller', 'Old message')}${line(3, 'sw', 'false', 'Seller', 'Karibu tena')}${line(4, 'fr', 'false', 'Seller', 'Merci beaucoup')}${line(5, 'ar', 'false', 'Seller', 'شكرا')}
<form data-chat-form action="/reply" method="post"><input type="hidden" name="lang" value="" data-chat-lang><textarea name="message"></textarea><button type="submit">Send reply</button></form></article>
<script src="/language.js"></script><script src="/chat-translate.js"></script></body></html>`;
const NAMES = { en: 'English', sw: 'Kiswahili', lg: 'Luganda', fr: 'Français', ar: 'العربية' };

test('chat messages from the other side are shown in the reader\'s language, with the original one tap away', { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 900 } });
    const asked = [];
    let posted = null;
    await ctx.route('https://shop.example/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/chat-translate.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      if (url.pathname === '/language.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: language });
      if (url.pathname === '/chat-translate.css') return route.fulfill({ contentType: 'text/css', body: styles });
      if (url.pathname === '/reply') { posted = route.request().postData(); return route.fulfill({ contentType: 'text/html', body: '<p>Sent</p>' }); }
      const match = /^\/api\/v1\/messages\/contact_1\/translate$/.exec(url.pathname);
      if (match) {
        const body = JSON.parse(route.request().postData());
        asked.push(`${body.index}:${body.to}`);
        assert.equal(route.request().headers()['x-csrf-token'], 'token-1');
        const from = { 0: 'sw', 1: 'en', 2: '', 3: 'sw', 4: 'fr', 5: 'ar' }[body.index];
        if (body.index === 4) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'TRANSLATION_NOT_ALLOWED', message: 'No' } }) });
        if (body.index === 5) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'AI_PROVIDER_UNAVAILABLE', message: 'Off' } }) });
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ text: `[${body.to}] message ${body.index}`, translated: true, from, fromName: NAMES[from] || '', to: body.to, toName: NAMES[body.to] }) });
      }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: page });
    });
    const tab = await ctx.newPage();
    const errors = [];
    tab.on('pageerror', error => errors.push(String(error)));
    await tab.goto('https://shop.example/account/messages');
    const lines = tab.locator('[data-chat-message]');

    // The seller's English reply is shown in Kiswahili, labelled, with the original one tap away.
    const english = lines.nth(1);
    await expect(english.locator('[data-chat-text]')).toHaveText('[sw] message 1');
    await expect(english.locator('[data-chat-text]')).toHaveAttribute('lang', 'sw');
    await expect(english.locator('.chat-translated')).toContainText('Translated from Kiingereza');
    await english.getByRole('button', { name: 'Show original' }).click();
    await expect(english.locator('[data-chat-text]')).toHaveText('Yes, size 42 is in stock.');
    await english.getByRole('button', { name: 'Show translation' }).click();
    await expect(english.locator('[data-chat-text]')).toHaveText('[sw] message 1');
    // My own message and a message already in Kiswahili stay as written.
    await expect(lines.nth(0).locator('[data-chat-text]')).toHaveText('Je, mna viatu saizi 42?');
    await expect(lines.nth(3).locator('[data-chat-text]')).toHaveText('Karibu tena');
    await expect(lines.nth(3).locator('button')).toHaveCount(0);
    // A writer who keeps their words out of AI: the reader is told why.
    await expect(lines.nth(4)).toContainText('This message can only be shown as it was written.');
    // When the service is off, the page says so once and offers to try again by hand.
    await expect(tab.locator('.chat-translate-notice')).toHaveText('Translation is not available right now, so messages show as they were written.');
    await expect(tab.locator('.chat-translate-notice')).toHaveCount(1);
    await expect(lines.nth(5).getByRole('button', { name: 'Translate' })).toBeVisible();
    // An older message with no known language is translated only when asked.
    const old = lines.nth(2);
    await expect(old.locator('[data-chat-text]')).toHaveText('Old message');
    await old.getByRole('button', { name: 'Translate' }).click();
    await expect(old.locator('[data-chat-text]')).toHaveText('[sw] message 2');
    await expect(old.locator('.chat-translated')).toHaveText(/^Translated · Show original$/);
    assert.deepEqual(asked.sort(), ['1:sw', '2:sw', '4:sw', '5:sw']);

    // Switching the site to English shows the English reply as written and translates the Kiswahili one.
    asked.length = 0;
    await tab.evaluate(() => window.switchLanguage('en'));
    await expect(english.locator('[data-chat-text]')).toHaveText('Yes, size 42 is in stock.');
    await expect(english.locator('.chat-translated')).toHaveCount(0);
    await expect(lines.nth(3).locator('[data-chat-text]')).toHaveText('[en] message 3');
    await expect(lines.nth(3).locator('.chat-translated')).toContainText('Translated from Kiswahili');
    await expect(old.locator('[data-chat-text]')).toHaveText('Old message');
    await expect(old.getByRole('button', { name: 'Translate' })).toBeVisible();
    assert.ok(!asked.includes('1:en') && asked.includes('3:en'));

    // My reply is saved with the language I am writing in.
    await expect(tab.locator('input[data-chat-lang]')).toHaveValue('en');
    await tab.locator('textarea').fill('Thank you');
    await tab.getByRole('button', { name: 'Send reply' }).click();
    await expect(tab.locator('body')).toHaveText('Sent');
    assert.match(posted, /lang=en/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
