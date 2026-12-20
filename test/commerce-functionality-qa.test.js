import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('product preview recalculates price, stock and SKU for quantity and variant changes', () => {
  const source = read('public/script.js');
  assert.match(source, /function updatePreviewPurchaseSummary/);
  assert.match(source, /setText\('#previewUnitPrice', money\(product\.price \* quantity, product\.currency\)\)/);
  assert.doesNotMatch(source, /previewLineTotal|previewUnitPriceNote|preview-line-total/);
  assert.match(source, /setPreviewVariant\(previewOption\.dataset\.previewOption\)/);
  assert.match(source, /previewStockCount/);
  assert.match(source, /previewSku/);
});

test('preview cart actions persist the selected variant before navigation', () => {
  const source = read('public/script.js');
  assert.match(source, /const added = await addToCart\(buyNow\.dataset\.buyNow, previewState\.quantity, previewState\.variantId\)/);
  assert.match(source, /const added = await addToCart\(modalAdd\.dataset\.modalAddCart, previewState\.quantity, previewState\.variantId, modalAdd\)/);
  assert.doesNotMatch(source, /addToCart\(buyNow[^\n]+\);\s*window\.location\.assign/s);
  assert.doesNotMatch(source, /addToCart\(modalAdd[^\n]+\);\s*window\.location\.assign/s);
});

test('browser cart keeps separate variants and clears its final rendered line', () => {
  const store = read('public/cart-store.js');
  const page = read('public/cart-page.js');
  assert.match(store, /id: item\.variantId/);
  assert.match(store, /cartLineId: item\.variantId/);
  assert.match(page, /\{ lineId, product, quantity \}/);
  assert.match(page, /data-cart-minus="\$\{escapeHtml\(lineId\)\}"/);
  assert.doesNotMatch(page, /if \(!latest\.length && Object\.keys\(cart\)\.length\) return/);
});

test('the cart loads once on navigation and refreshes when restored from browser history', async () => {
  const window = new EventTarget();
  const document = new EventTarget();
  document.querySelectorAll = () => [];
  let reads = 0;
  const fetch = async (route) => {
    assert.equal(route, '/api/v1/cart');
    reads++;
    return { ok: true, json: async () => ({ cart: { items: [] } }) };
  };
  vm.runInNewContext(read('public/cart-store.js'), { window, document, fetch, CustomEvent });
  await window.ClassicMartCart.ready;

  window.dispatchEvent(new Event('pageshow'));
  assert.equal(reads, 1);

  const updated = once(window, 'classicmart:cartchange');
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  await updated;
  assert.equal(reads, 2);
});

test('checkout overlaps profile and cart loading and waits for city options without a second cart read', async () => {
  const window = new EventTarget();
  const document = new EventTarget();
  const proceed = new EventTarget();
  const details = new EventTarget();
  details.checkValidity = () => true;
  const city = { value: '', checkValidity: () => true };
  const screen = { dataset: { checkoutScreen: '2' }, hidden: true, classList: { toggle() {} } };
  const nodes = new Map([
    ['#goToCheckout', proceed], ['#checkoutDetailsForm', details], ['#checkoutCity', city],
    ['#checkoutSavedAddress', {}], ['#savedAddressField', {}], ['#checkoutReward', {}],
    ['#checkoutRewardField', {}], ['#cartRecommendations', {}],
  ]);
  document.body = { dataset: { checkoutEntry: 'true' } };
  document.querySelector = (selector) => nodes.get(selector) || null;
  document.querySelectorAll = (selector) => selector === '[data-checkout-screen]' ? [screen] : [];
  window.scrollTo = () => {};
  window.ClassicMartFlash = { show() {} };

  const cart = Promise.withResolvers();
  const profile = Promise.withResolvers();
  const options = Promise.withResolvers();
  const calls = [];
  const fetch = async (route, init = {}) => {
    calls.push({ route, init });
    if (route === '/api/v1/cart') return cart.promise;
    if (route === '/checkout/profile') return profile.promise;
    if (route === '/api/v1/checkout/options?city=Kampala') return options.promise;
    if (route === '/api/v1/storefront/catalogue') return { ok: true, json: async () => ({ csrfToken: 'catalogue-token' }) };
    if (route === '/api/v1/checkout/review') return { ok: false, json: async () => ({ error: { message: 'Fixture ends at review' } }) };
    assert.fail('Unexpected checkout request ' + route);
  };
  const browser = vm.createContext({
    window, document, fetch, CustomEvent, console, location: { pathname: '/checkout' },
    FormData: class { get() { return ''; } },
  });
  vm.runInContext(read('public/cart-store.js'), browser);
  vm.runInContext(read('public/cart-page.js'), browser);
  const routes = () => calls.map(({ route }) => route);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(routes(), ['/api/v1/cart', '/api/v1/storefront/catalogue', '/checkout/profile']);

  profile.resolve({ ok: true, json: async () => ({ addresses: [{ id: 'adr_default', isDefault: true, city: 'Kampala' }] }) });
  await settle();
  assert.equal(routes().at(-1), '/api/v1/checkout/options?city=Kampala');
  cart.resolve({ ok: true, json: async () => ({ csrfToken: 'cart-token', cart: {
    items: [{ variantId: 'var_example', productId: 'prd_example', quantity: 1 }],
  } }) });
  await window.ClassicMartCart.ready;
  proceed.dispatchEvent(new Event('click'));
  assert.equal(screen.hidden, true);
  assert.equal(routes().filter(route => route === '/api/v1/cart').length, 1);
  assert.equal(routes().filter(route => route.startsWith('/api/v1/checkout/options')).length, 1);

  options.resolve({ ok: true, json: async () => ({}) });
  await settle();
  assert.equal(screen.hidden, false);
  details.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  const review = calls.find(({ route }) => route === '/api/v1/checkout/review');
  assert.equal(review?.init.headers['x-csrf-token'], 'cart-token');
});

test('server and all product-list surfaces use reliable cart writes', () => {
  const checkout = read('src/services/checkout.js');
  const catalogue = read('public/catalog-page.js');
  const wishlist = read('public/wishlist.js');
  assert.match(checkout, /INSUFFICIENT_STOCK/);
  assert.doesNotMatch(checkout, /const qty = Math\.min\(quantity, sellable\.available/);
  assert.match(catalogue, /await window\.ClassicMartCart\.add/);
  assert.match(wishlist, /await window\.ClassicMartCart\.add/);
  assert.doesNotMatch(wishlist, /\.forEach\(addCart\)/);
});
