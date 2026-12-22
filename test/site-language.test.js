import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import express from 'express';
import { chromium, expect } from '@playwright/test';
import { parseSiteStrings, siteDictionary, siteDictionaryScript, siteStringProblems, SITE_LANGUAGES, TRANSLATED_LANGUAGES } from '../src/i18n/site-language.js';
import siteLanguageRoutes from '../src/routes/site-language.js';

const script = await fs.readFile(new URL('../public/site-language.js', import.meta.url), 'utf8');
const source = await fs.readFile(new URL('../src/i18n/site-strings.txt', import.meta.url), 'utf8');

test('every site word has a Kiswahili, Luganda, French and Arabic translation with the same placeholders', () => {
  assert.deepEqual(siteStringProblems(), []);
  const parsed = parseSiteStrings(source);
  assert.deepEqual(parsed.columns, ['en', 'sw', 'lg', 'fr', 'ar']);
  assert.deepEqual(TRANSLATED_LANGUAGES, ['sw', 'lg', 'fr', 'ar']);
  assert.equal(SITE_LANGUAGES.find(language => language.code === 'ar').rtl, true);
  const counts = TRANSLATED_LANGUAGES.map(code => Object.keys(parsed.dictionaries[code]).length);
  assert.ok(counts[0] > 700, `expected the shopping words to be covered, found ${counts[0]}`);
  assert.equal(new Set(counts).size, 1, 'each language translates every row');
  for (const english of ['Add to cart', 'Buy now', 'Search', 'Sign in', 'Checkout', 'Place order', 'Cart', 'Wishlist', 'Track Order', '{name} added to cart', 'Step {n} of {total}']) {
    for (const code of TRANSLATED_LANGUAGES) assert.ok(siteDictionary(code)[english], `${code} translates "${english}"`);
  }
  assert.equal(siteDictionary('sw')['Add to cart'], 'Weka kwenye kikapu');
  assert.equal(siteDictionary('ar')['Buy now'], 'اشترِ الآن');
  assert.equal(siteDictionary('en'), null);
});

test('the word list rejects rows with missing columns, lost placeholders and repeats', () => {
  const { problems } = parseSiteStrings([
    'en | sw | fr',
    'Add to cart | Weka kwenye kikapu',
    '{name} added | {name} imewekwa | ajouté',
    'Search | Tafuta | Rechercher',
    'Search | Tafuta | Chercher',
  ].join('\n'));
  assert.equal(problems.length, 3);
  assert.match(problems[0], /expected 3 columns/);
  assert.match(problems[1], /fr must keep \{name\}/);
  assert.match(problems[2], /"Search" appears twice/);
});

test('each language is served as a small cacheable script and unknown languages are not found', async () => {
  const app = express();
  app.use(siteLanguageRoutes);
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${base}/i18n/sw.js`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/javascript/);
    assert.match(response.headers.get('cache-control'), /public/);
    const body = await response.text();
    assert.equal(body, siteDictionaryScript('sw').body);
    assert.doesNotMatch(body, /<\/script/i);
    const window = {};
    new Function('window', body)(window);
    assert.equal(window.ClassicMartDictionaries.sw.Search, 'Tafuta');
    const again = await fetch(`${base}/i18n/sw.js`, { headers: { 'If-None-Match': response.headers.get('etag'), 'Cache-Control': 'max-age=0' } });
    assert.equal(again.status, 304);
    for (const path of ['/i18n/en.js', '/i18n/xx.js', '/i18n/..%2Fsecrets.js']) assert.equal((await fetch(base + path)).status, 404, path);
  } finally {
    server.close();
  }
});

const dictionaries = {
  sw: siteDictionary('sw'),
  ar: siteDictionary('ar'),
};
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shopping Cart</title><script src="/site-language.js"></script></head><body>
<header><button type="button" id="languageButton"><span data-site-language-code>EN</span> | UGX</button>
<a href="/cart" aria-label="Cart — your basket, open cart and checkout">Cart</a>
<input type="search" placeholder="Search for products, brands and more..."></header>
<main><h1>Shopping Cart</h1><p class="count">Step 1 of 3</p>
<article><h3 translate="no">Leather office shoes</h3><button class="add">Add to cart</button></article>
<p>Shop products from verified sellers with secure checkout and support. Sell your products, or join eligible product promotion campaigns to earn commissions on qualifying sales without holding stock.</p>
<p class="tiles">Similar products</p>
<textarea placeholder="Your review">Add to cart</textarea>
<form id="checkout" action="/done"><button type="submit">Place order</button></form>
<button type="button" data-site-language-choice="ar">العربية</button>
<select data-site-language-select><option value="en">English</option><option value="sw">Kiswahili</option><option value="ar">العربية</option></select>
<div id="toasts"></div></main></body></html>`;

test('the chosen language translates the page, new messages and attributes, keeps forms working and restores English', { timeout: 40_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ locale: 'en-US' });
    let dictionaryRequests = 0;
    await ctx.route('https://shop.example/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/site-language.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      const match = url.pathname.match(/^\/i18n\/(\w+)\.js$/);
      if (match) {
        dictionaryRequests += 1;
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: `(window.ClassicMartDictionaries=window.ClassicMartDictionaries||{})[${JSON.stringify(match[1])}]=${JSON.stringify(dictionaries[match[1]])};` });
      }
      if (url.pathname === '/done') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Done</title><p>Order placed</p>' });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: page });
    });
    const tab = await ctx.newPage();
    const errors = [];
    tab.on('pageerror', error => errors.push(error.message));
    await tab.goto('https://shop.example/cart');
    // A browser in English shows the page as written and loads no word list.
    await expect(tab.locator('.add')).toHaveText('Add to cart');
    assert.equal(dictionaryRequests, 0);
    assert.equal(await tab.evaluate(() => document.documentElement.lang), 'en');

    await tab.locator('select[data-site-language-select]').selectOption('sw');
    await expect(tab.locator('.add')).toHaveText('Weka kwenye kikapu');
    await expect(tab.locator('h1')).toHaveText('Kikapu cha Ununuzi');
    await expect(tab.locator('.count')).toHaveText('Hatua 1 kati ya 3');
    await expect(tab.locator('[data-site-language-code]')).toHaveText('SW');
    await expect(tab).toHaveTitle('Kikapu cha Ununuzi');
    assert.equal(await tab.locator('input[type=search]').getAttribute('placeholder'), 'Tafuta bidhaa, chapa na zaidi...');
    assert.equal(await tab.locator('a[href="/cart"]').getAttribute('aria-label'), dictionaries.sw['Cart — your basket, open cart and checkout']);
    assert.equal(await tab.locator('textarea').getAttribute('placeholder'), 'Maoni yako', 'a field label is translated');
    assert.equal(await tab.locator('textarea').inputValue(), 'Add to cart', 'what people type is never changed');
    await expect(tab.locator('h3')).toHaveText('Leather office shoes');
    await expect(tab.locator('.tiles')).toHaveText('Similar products', 'a count template needs a number');
    assert.equal(await tab.evaluate(() => document.querySelectorAll('main p')[1].textContent.startsWith('Nunua bidhaa kutoka')), true);
    assert.equal(await tab.evaluate(() => [localStorage.getItem('classic-mart:site-language'), JSON.parse(localStorage.getItem('classic-mart:assistant-prefs:v1')).language, document.cookie]).then(value => value.join(' ')), 'sw sw cm_lang=sw');

    // Messages added later are translated too, with the product name kept.
    await tab.evaluate(() => { const toast = document.createElement('p'); toast.className = 'toast'; toast.textContent = 'Leather office shoes added to cart'; document.querySelector('#toasts').append(toast); });
    await expect(tab.locator('.toast')).toHaveText('Leather office shoes imewekwa kikapuni');
    // Page code that rewrites a translated text in English gets it translated again.
    await tab.evaluate(() => { document.querySelector('.count').firstChild.nodeValue = 'Step 2 of 3'; });
    await expect(tab.locator('.count')).toHaveText('Hatua 2 kati ya 3');

    // Arabic reads right to left.
    await tab.getByRole('button', { name: 'العربية' }).click();
    await expect(tab.locator('.add')).toHaveText('أضف إلى السلة');
    assert.deepEqual(await tab.evaluate(() => [document.documentElement.lang, document.documentElement.dir]), ['ar', 'rtl']);

    // Back to English puts every original word back.
    await tab.evaluate(() => window.ClassicMartLanguage.set('en'));
    await expect(tab.locator('.add')).toHaveText('Add to cart');
    await expect(tab.locator('.count')).toHaveText('Step 2 of 3');
    await expect(tab.locator('.toast')).toHaveText('Leather office shoes added to cart');
    await expect(tab).toHaveTitle('Shopping Cart');
    assert.equal(await tab.locator('input[type=search]').getAttribute('placeholder'), 'Search for products, brands and more...');
    assert.deepEqual(await tab.evaluate(() => [document.documentElement.lang, document.documentElement.dir]), ['en', 'ltr']);

    // The choice is remembered on the next visit, and ordinary buttons still submit forms.
    await tab.evaluate(() => window.ClassicMartLanguage.set('sw'));
    await tab.reload();
    await expect(tab.locator('.add')).toHaveText('Weka kwenye kikapu');
    await tab.getByRole('button', { name: 'Weka oda' }).click();
    await expect(tab.locator('p')).toHaveText('Order placed');
    assert.deepEqual(errors, []);
    await ctx.close();

    // A first visit from a Kiswahili phone opens in Kiswahili.
    const swahili = await browser.newContext({ locale: 'sw-KE' });
    await swahili.route('https://shop.example/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/site-language.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      if (url.pathname === '/i18n/sw.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: `(window.ClassicMartDictionaries=window.ClassicMartDictionaries||{}).sw=${JSON.stringify(dictionaries.sw)};` });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: page });
    });
    const phone = await swahili.newPage();
    await phone.goto('https://shop.example/');
    await expect(phone.locator('.add')).toHaveText('Weka kwenye kikapu');
    await swahili.close();
  } finally {
    await browser.close();
  }
});
