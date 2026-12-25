import test from 'node:test';
import assert from 'node:assert/strict';
import { listingTips, pricingTips, restockTips } from '../src/services/seller-coach.js';

const mine = { id: 'sto_mine' }, other = { id: 'sto_other' };
const product = (id, price, extra = {}) => ({ id, name: id, price, currency: 'UGX', category: 'shoes', seller: other, image: '/media/x.jpg', description: 'A full description that says size, material, condition and what is in the box.', ...extra });

test('pricing tips compare a listing with at least three similar items from other sellers', () => {
  const catalogue = [product('a', 100000), product('b', 110000), product('c', 90000), product('dear', 150000, { seller: mine }), product('cheap', 40000, { seller: mine }), product('fair', 105000, { seller: mine })];
  const own = catalogue.filter(row => row.seller === mine);
  const tips = pricingTips(own, catalogue, { locale: 'en-UG' });
  assert.deepEqual(tips.map(tip => [tip.kind, tip.productId]), [['price_low', 'cheap'], ['price_high', 'dear']]);
  assert.match(tips[1].text, /50% more than similar items/);
  assert.match(tips[1].href, /^\/seller\/products\/dear$/);
  assert.deepEqual(pricingTips(own, catalogue.slice(1)), [], 'two comparable items are not enough to judge');
  assert.deepEqual(pricingTips([product('x', 300000, { seller: mine, currency: 'KES' })], catalogue), [], 'other currencies are not compared');
});

test('listing tips ask for a photo first, then a fuller description', () => {
  const tips = listingTips([product('nophoto', 1, { image: '/assets/product-placeholder.svg' }), product('short', 1, { description: 'Nice shoes' }), product('good', 1)]);
  assert.deepEqual(tips.map(tip => [tip.kind, tip.productId]), [['add_photo', 'nophoto'], ['describe', 'short']]);
});

test('restock tips put fast sellers that are nearly out first', () => {
  const rows = [
    { available: 2, variantPublicId: 'v_slow', variantTitle: 'Default', productPublicId: 'p_slow', productTitle: 'Slow lamp' },
    { available: 1, variantPublicId: 'v_fast', variantTitle: 'Size 42', productPublicId: 'p_fast', productTitle: 'Runner' },
    { available: 0, variantPublicId: 'v_out', variantTitle: 'Default', productPublicId: 'p_out', productTitle: 'Rice 25kg' },
  ];
  const tips = restockTips(rows, new Map([['v_fast', 30], ['v_out', 6]]));
  assert.deepEqual(tips.map(tip => tip.productId), ['p_fast', 'p_out', 'p_slow']);
  assert.match(tips[0].text, /Runner \(Size 42\) has only 1 left, about 1 day of sales at 7 a week/);
  assert.match(tips[1].text, /Rice 25kg is out of stock and sold 6 in the last 30 days/);
});
