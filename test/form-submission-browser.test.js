import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const script = await fs.readFile(new URL('../public/form-submission.js', import.meta.url), 'utf8');
const fixture = `<!doctype html><html><head><script defer src="/form-submission.js"></script></head><body>
<a id="next" href="/next">Next page</a>
<form id="save" action="/save" method="post"><input name="_csrf" value="fixture-csrf"><button name="intent" value="publish">Save record</button></form>
<form id="search" action="/search"><button>Search</button></form></body></html>`;

test('shared form handling keeps native submits intact and leaves browsing alone', { timeout: 30_000 }, async t => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  async function setup(t) {
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.addInitScript(() => { window.nativeFetch = window.fetch; });
    await page.route('https://forms.example/**', route => {
      if (new URL(route.request().url()).pathname === '/form-submission.js') {
        return route.fulfill({ contentType: 'text/javascript', body: script });
      }
      return route.fulfill({ contentType: 'text/html', body: fixture });
    });
    await page.goto('https://forms.example/');
    return page;
  }

  try {
    await t.test('an in-flight fetch does not replace native Fetch or show a shared spinner', async t => {
      const page = await setup(t);
      let pending;
      await page.route('https://forms.example/background', route => { pending = route; });
      await page.evaluate(() => { window.background = fetch('/background').then(response => response.text()); });
      await expect.poll(() => Boolean(pending)).toBe(true);
      assert.equal(await page.evaluate(() => window.fetch === window.nativeFetch), true);
      await expect(page.locator('[data-platform-loading]')).toHaveCount(0);
      await pending.fulfill({ body: 'ready' });
      assert.equal(await page.evaluate(() => window.background), 'ready');
    });

    await t.test('a pending POST preserves the submitter and prevents a repeat submission', async t => {
      const page = await setup(t);
      const requests = [];
      const observations = [];
      page.on('console', message => {
        if (message.text().startsWith('FORM_STATE:')) observations.push(message.text().slice('FORM_STATE:'.length));
      });
      await page.route('https://forms.example/save', route => { requests.push(route); });
      await page.evaluate(() => {
        const form = document.querySelector('#save');
        const button = form.querySelector('button');
        setTimeout(() => form.requestSubmit(button), 0);
        setTimeout(() => {
          console.log('FORM_STATE:' + JSON.stringify({
            busy: form.getAttribute('aria-busy'), disabled: button.getAttribute('aria-disabled'),
            spinner: Boolean(document.querySelector('[data-platform-loading]')),
          }));
          form.requestSubmit(button);
        }, 250);
      });
      await expect.poll(() => observations.length).toBe(1);
      assert.deepEqual(JSON.parse(observations[0]), { busy: 'true', disabled: 'true', spinner: false });
      assert.equal(requests.length, 1);
      assert.equal(requests[0].request().postData(), '_csrf=fixture-csrf&intent=publish');
      await requests[0].fulfill({ contentType: 'text/html', body: fixture });
      await page.waitForURL('https://forms.example/save');
      await expect(page.locator('#save')).not.toHaveAttribute('aria-busy');
    });

    await t.test('late cancellation keeps form controls usable and GET forms navigate natively', async t => {
      const page = await setup(t);
      await page.evaluate(() => {
        window.addEventListener('submit', event => {
          if (event.target.id === 'save') event.preventDefault();
        });
      });
      await page.getByRole('button', { name: 'Save record' }).click();
      await expect(page.locator('#save')).not.toHaveAttribute('aria-busy');
      await expect(page.getByRole('button', { name: 'Save record' })).not.toHaveAttribute('aria-disabled');
      await page.getByRole('button', { name: 'Search' }).click();
      assert.equal(new URL(page.url()).pathname, '/search');
      await expect(page.locator('[data-platform-loading]')).toHaveCount(0);
    });
  } finally {
    await browser.close();
  }
});
