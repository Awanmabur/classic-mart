import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import { z } from 'zod';
import '../src/core/validation-messages.js';

test('Checks without their own wording speak plainly', () => {
  const schema = z.object({ companyName: z.string().trim().min(3).max(5), quantity: z.number().int().min(1), role: z.enum(['a', 'b']), billingEmail: z.string().email() }).strict();
  const say = input => schema.safeParse(input).error.issues.map(issue => issue.message);
  assert.deepEqual(say({ companyName: 'ab', quantity: 0, role: 'c', billingEmail: 'x' }), ['Write at least 3 characters for company name.',
    'Enter 1 or more for quantity.', 'Choose one of the options for role.', 'Enter a valid email address.']);
  assert.deepEqual(say({ companyName: 'abc', quantity: 1, role: 'a', billingEmail: 'a@b.co', extra: 1 }), ['This form has changed. Reload the page and try again.']);
  assert.equal(z.string().min(3, 'Own words.').safeParse('a').error.issues[0].message, 'Own words.');
});

test('A refused form keeps what the person typed, except secrets', async t => {
  const script = await readFile(new URL('../public/form-submission.js', import.meta.url), 'utf8');
  const server = http.createServer((request, response) => {
    if (request.url === '/form-submission.js') return response.setHeader('content-type', 'text/javascript').end(script);
    response.setHeader('content-type', 'text/html').setHeader('cache-control', 'no-store');
    if (request.method === 'POST') return response.end('<a href="/form?x=1" data-form-refused="/form?x=1">Go back and fix it</a><script src="/form-submission.js"></script>');
    return response.end(`<form method="post" action="/save"><input name="title"><textarea name="note"></textarea><select name="size"><option>S</option><option>L</option></select>
      <input type="checkbox" name="agree" value="yes"><input type="password" name="password"><button>Save</button></form><script src="/form-submission.js"></script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage(), url = `http://127.0.0.1:${server.address().port}/form?x=1`;
  await page.goto(url);
  await page.fill('[name=title]', 'Lamp'); await page.fill('[name=note]', 'Two lines'); await page.selectOption('[name=size]', 'L');
  await page.check('[name=agree]'); await page.fill('[name=password]', 'private');
  await page.click('button'); await page.waitForURL('**/save'); await page.waitForLoadState('load');
  await page.click('text=Go back and fix it'); await page.waitForURL(url); await page.waitForLoadState('load');
  assert.deepEqual(await page.evaluate(() => [...document.forms[0].elements].slice(0, 5).map(field => field.type === 'checkbox' ? field.checked : field.value)),
    ['Lamp', 'Two lines', 'L', true, '']);
  await page.reload();
  assert.equal(await page.inputValue('[name=title]'), '', 'the typed values are used once');

  // A slow connection: the person goes back before the error page's script runs.
  await page.fill('[name=title]', 'Second lamp');
  await page.route('**/form-submission.js', route => route.abort());
  await page.click('button'); await page.waitForURL('**/save');
  await page.unroute('**/form-submission.js');
  await page.click('text=Go back and fix it'); await page.waitForURL(url); await page.waitForLoadState('load');
  assert.equal(await page.inputValue('[name=title]'), 'Second lamp', 'kept without the error page script');
});
