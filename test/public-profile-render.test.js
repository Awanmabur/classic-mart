import test from 'node:test';
import assert from 'node:assert/strict';
import ejs from 'ejs';

const render = (kind, person, user = null) => ejs.renderFile(new URL('../views/partials/public-profile.ejs', import.meta.url).pathname,
  { profileKind: kind, initialProfile: person, user, country: { code: 'UG', name: 'Uganda', locale: 'en-UG' } });
const product = (id, image) => ({ id, name: `Item ${id}`, image, price: 5000, currency: 'UGX' });
const seller = { id: 'str_1', slug: 'shop-one', name: '<b>Shop</b>', country: 'UG', image: '/media/catalogue/a?size=thumb', rating: 0, productCount: 2, sold: 3,
  categories: ['Beauty'], products: [product('p1', '/media/catalogue/a?size=thumb'), product('p2', '/assets/product-placeholder.svg')] };

test('the seller banner uses full-size item photos and skips placeholders', async () => {
  const html = await render('seller', seller);
  const cover = html.match(/<div class="cover-photos"[\s\S]*?<\/div>/)[0];
  assert.match(cover, /src="\/media\/catalogue\/a"/);
  assert.equal((cover.match(/<img/g) || []).length, 1);
  assert.ok(!html.includes('<b>Shop</b>'));
  assert.match(html, /href="\/products\?seller=shop-one"/);
});

test('a shop without item photos still renders its banner and an honest empty shelf', async () => {
  const html = await render('seller', { ...seller, products: [] });
  assert.match(html, /data-photo-count="0"/);
  assert.match(html, /No products available right now/);
});

test('visitors are asked to sign in, and signed-in shoppers get fields the contact script can read', async () => {
  const guest = await render('seller', seller);
  assert.ok(!guest.includes('profileContactForm'));
  assert.match(guest, /\/login\?next=%2Fsellers%2Fshop-one/);
  for (const [kind, person] of [['seller', seller], ['promoter', { id: 'prv_1', name: 'P', country: 'UG', image: '/assets/image-placeholder.svg', products: [] }]]) {
    const html = await render(kind, person, { email: 'a@example.com' });
    assert.match(html, /name="subject"/);
    assert.match(html, /name="message"/);
  }
});
