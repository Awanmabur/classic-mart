import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const script = await fs.readFile(new URL('../public/floating-drag.js', import.meta.url), 'utf8');
const styles = (await Promise.all(['voice-concierge.css', 'easy-shopping.css'].map(name => fs.readFile(new URL(`../public/${name}`, import.meta.url), 'utf8')))).join('\n');
// The two floating buttons and their panels, as voice-concierge.js and
// easy-shopping.js build them; a tap opens or closes each panel.
const tools = `const add = html => { const box = document.createElement('div'); box.innerHTML = html; document.body.append(...box.children); };
add('<button type="button" class="cm-assistant-launcher" aria-label="Talk to Classic"><svg viewBox="0 0 24 24"></svg></button>');
add('<section class="cm-assistant-panel" hidden><p>Classic</p></section>');
add('<button type="button" class="cm-ease-button" aria-label="Easy view"><span>Aa</span></button>');
add('<section class="cm-ease-panel" id="cmEasePanel" hidden><button type="button" data-floating-reset>Put them back in the corners</button></section>');
window.opened = 0;
document.querySelector('.cm-assistant-launcher').addEventListener('click', () => { window.opened += 1; const panel = document.querySelector('.cm-assistant-panel'); panel.hidden = !panel.hidden; });
document.querySelector('.cm-ease-button').addEventListener('click', () => { const panel = document.querySelector('.cm-ease-panel'); panel.hidden = !panel.hidden; });`;
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Floating</title><link rel="stylesheet" href="/floating.css"></head>
<body style="margin:0;min-height:2000px"><img src="/picture.svg" alt="" style="position:absolute;left:300px;top:300px;width:300px;height:300px">
<script src="/tools.js"></script><script src="/floating-drag.js"></script></body></html>`;

test('the voice and Aa buttons can be dragged anywhere, stay there, and still open with a tap', { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    await ctx.route('https://shop.example/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/floating-drag.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      if (path === '/tools.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: tools });
      if (path === '/floating.css') return route.fulfill({ contentType: 'text/css', body: styles });
      if (path === '/picture.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: page });
    });
    const tab = await ctx.newPage();
    const errors = [];
    tab.on('pageerror', error => errors.push(String(error)));
    await tab.goto('https://shop.example/');
    const voice = tab.locator('.cm-assistant-launcher'), ease = tab.locator('.cm-ease-button'), panel = tab.locator('.cm-assistant-panel');
    // Where a button was put (its hover lift and press scale are only looks).
    const spot = locator => locator.evaluate(el => { const b = el.getBoundingClientRect(), s = getComputedStyle(el); return { x: Math.round(parseFloat(s.left)), y: Math.round(parseFloat(s.top)), width: b.width, height: b.height }; });
    const start = await voice.boundingBox();
    assert.ok(start.x > 800 && start.y > 600, 'the voice button starts in the bottom-right corner');

    // A tap opens the panel as before.
    await voice.click();
    await expect(panel).toBeVisible();
    await voice.click();
    await expect(panel).toBeHidden();

    // A drag moves it, across a picture, without opening the panel.
    await tab.mouse.move(start.x + 27, start.y + 27);
    await tab.mouse.down();
    for (let step = 1; step <= 8; step += 1) await tab.mouse.move(start.x + 27 - step * 90, start.y + 27 - step * 60);
    await tab.mouse.up();
    const moved = await spot(voice);
    assert.ok(Math.abs(moved.x - (start.x - 720)) < 3 && Math.abs(moved.y - (start.y - 480)) < 3, JSON.stringify({ start, moved }));
    await expect(panel).toBeHidden();
    assert.equal(await tab.evaluate(() => window.opened), 2);

    // The panel opens beside the button where it now is.
    await voice.click();
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    assert.ok(box.x < moved.x + 60 && box.y > moved.y + moved.height, JSON.stringify({ moved, box }));
    await voice.click();

    // It cannot be dragged off the screen.
    await tab.mouse.move(moved.x + 27, moved.y + 27);
    await tab.mouse.down();
    await tab.mouse.move(-400, -400, { steps: 4 });
    await tab.mouse.up();
    const corner = await spot(voice);
    assert.deepEqual([corner.x, corner.y], [8, 8]);

    // Shift and the arrow keys move a focused button for keyboard users.
    await ease.focus();
    const easeStart = await spot(ease);
    await tab.keyboard.press('Shift+ArrowUp');
    await tab.keyboard.press('Shift+ArrowRight');
    const easeMoved = await spot(ease);
    assert.deepEqual([easeMoved.x - easeStart.x, easeMoved.y - easeStart.y], [24, -24]);
    await expect(tab.locator('.cm-ease-panel')).toBeHidden();

    // Both stay where they were put on the next page.
    await tab.reload();
    assert.deepEqual(await spot(voice).then(b => [b.x, b.y]), [8, 8]);
    assert.deepEqual(await spot(ease).then(b => [b.x, b.y]), [easeMoved.x, easeMoved.y]);

    // A smaller window keeps them on screen.
    await tab.setViewportSize({ width: 420, height: 700 });
    await expect.poll(async () => { const b = await spot(ease); return b.x + b.width <= 420 - 8 && b.y + b.height <= 700 - 8; }).toBe(true);

    // "Put them back in the corners" from the Easy view panel.
    await tab.setViewportSize({ width: 1000, height: 800 });
    await ease.click();
    await tab.getByRole('button', { name: 'Put them back in the corners' }).click();
    const back = await spot(voice);
    assert.deepEqual([back.x, back.y], [Math.round(start.x), Math.round(start.y)]);
    assert.equal(await tab.evaluate(() => localStorage.getItem('classic-mart:floating-positions:v1')), null);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
