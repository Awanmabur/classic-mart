import { test, expect } from './browser-fixture.js';

async function previewGeometry(dialog) {
  return dialog.evaluate(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    const { transitionDuration } = getComputedStyle(element);
    return { x, y, width, height, transitionDuration };
  });
}

for (const [path, trigger] of [
  ['/', '#trendingGrid .product-preview-button'],
  ['/products', '#catalogProductGrid .catalog-product-image'],
]) {
  test(`${path} keeps the preview in place while the selected product refreshes`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(path);
    await expect(page.locator('script[src*="/dialog-isolation.js"]')).toHaveCount(1);

    let release, received;
    const pendingResponse = new Promise(resolve => { release = resolve; });
    const requestReceived = new Promise(resolve => { received = resolve; });
    await page.route('**/api/v1/storefront/products/*', async route => {
      const response = await route.fetch();
      received();
      await pendingResponse;
      await route.fulfill({ response });
    });

    const dialog = page.locator('#productModal');
    try {
      await page.locator(trigger).first().click();
      await expect(dialog).toBeVisible();
      await requestReceived;
      const pendingGeometry = await previewGeometry(dialog);
      expect(pendingGeometry.transitionDuration).toBe('0s');

      release();
      await expect(dialog.locator('[data-modal-add-cart]')).toBeEnabled();
      const readyGeometry = await previewGeometry(dialog);
      for (const edge of ['x', 'y', 'width', 'height']) {
        expect(Math.abs(readyGeometry[edge] - pendingGeometry[edge]), edge).toBeLessThan(1);
      }
    } finally {
      release();
    }
  });
}
