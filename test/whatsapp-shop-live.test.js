import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';

// A stand-in for Meta's Graph API on loopback: it records every message the
// shop sends, and can be told to refuse them.
const sent = [];
let graphMode = 'ok';
const graph = http.createServer((req, res) => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; });
  req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    // Blue ticks and "typing…" are not messages to the shopper.
    if (raw.includes('"typing_indicator"')) return res.end(JSON.stringify({ success: true }));
    sent.push({ path: req.url, authorization: req.headers.authorization, body: raw ? JSON.parse(raw) : {} });
    if (graphMode === 'refuse') { res.statusCode = 400; return res.end(JSON.stringify({ error: { code: 131026, message: 'Message undeliverable' } })); }
    return res.end(JSON.stringify({ messaging_product: 'whatsapp', messages: [{ id: `wamid.${crypto.randomBytes(6).toString('hex')}` }] }));
  });
});

const suffix = crypto.randomBytes(8).toString('hex');
const appSecret = crypto.randomBytes(16).toString('hex');
const verifyToken = crypto.randomBytes(16).toString('hex');
process.env.NODE_ENV = 'test';
process.env.SIMPLE_LOGIN = 'false';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
process.env.AI_PROVIDER = 'disabled';
process.env.WHATSAPP_ACCESS_TOKEN = `token-${suffix}`;
process.env.WHATSAPP_PHONE_NUMBER_ID = '109876543210';
process.env.WHATSAPP_APP_SECRET = appSecret;
process.env.WHATSAPP_VERIFY_TOKEN = verifyToken;
process.env.WHATSAPP_DISPLAY_NUMBER = '+256 700 111 222';
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;

const sign = body => `sha256=${crypto.createHmac('sha256', appSecret).update(body).digest('hex')}`;
let messageNumber = 0;
function webhook(from, message) {
  messageNumber += 1;
  return { object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp', metadata: { display_phone_number: '256700111222', phone_number_id: '109876543210' },
    contacts: [{ wa_id: from, profile: { name: 'Shopper' } }],
    messages: [{ id: message.id || `wamid.in.${suffix}.${messageNumber}`, from, timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
  } }] }] };
}
const typed = (from, body, extra = {}) => webhook(from, { type: 'text', text: { body }, ...extra });
const tapped = (from, id, kind = 'button_reply') => webhook(from, { type: 'interactive', interactive: { type: kind, [kind]: { id, title: 'x' } } });

test('shop on WhatsApp: chat in any site language, pay by link, and order updates', { skip: !uri, timeout: 180_000 }, async () => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /verification|test/i);
  // The stand-in only runs while this test does, so a skipped run exits at once.
  await new Promise(resolve => graph.listen(0, '127.0.0.1', resolve));
  process.env.WHATSAPP_GRAPH_BASE_URL = `http://127.0.0.1:${graph.address().port}`;
  await mongoose.connect(uri, { dbName: `classicmart_whatsapp_test_${suffix}` });
  try {
    const models = await import('../src/models/index.js');
    const { CountrySetting, Store, Category, Product, ProductVariant, Warehouse, StockItem, Order, GiftOrder, SharedCart, ShopChat, ShopChatInbound } = models;
    const { createApp } = await import('../src/app.js');
    const { handleWhatsAppWebhook, sendWhatsAppOrderUpdates } = await import('../src/services/whatsapp-shop.js');
    const { whatsappConfigured, verifySubscription } = await import('../src/services/whatsapp.js');
    const { chatPhoneHash } = await import('../src/services/chat-shop.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true });
    const now = new Date();
    const sellerId = new mongoose.Types.ObjectId();
    const store = await Store.create({ publicId: `sto_${suffix}`, ownerUserId: sellerId, name: 'Kampala Market', slug: `kampala-market-${suffix}`, country: 'UG', currency: 'UGX', status: 'verified' });
    const category = await Category.create({ publicId: `cat_${suffix}`, name: 'Groceries', slug: `groceries-${suffix}`, active: true, countries: ['UG'] });
    const warehouse = await Warehouse.create({ publicId: `whs_${suffix}`, storeId: store._id, ownerUserId: sellerId, name: 'Main', country: 'UG', city: 'Kampala', address: 'Plot 1 Market Street', active: true });
    async function sellable(title, variants) {
      const id = crypto.randomBytes(5).toString('hex');
      const product = await Product.create({ publicId: `prd_${id}`, storeId: store._id, ownerUserId: sellerId, categoryId: category._id, title, slug: `${title.toLowerCase().replace(/\W+/g, '-')}-${id}`,
        description: `${title}, fresh from Kampala every week.`, countries: ['UG'], status: 'published', publishedAt: now });
      const rows = [];
      for (const [index, [variantTitle, priceMinor, stock]] of variants.entries()) {
        const variant = await ProductVariant.create({ publicId: `var_${id}_${index}`, productId: product._id, storeId: store._id, sku: `SKU-${id}-${index}`, title: variantTitle, priceMinor, currency: 'UGX', active: true });
        await StockItem.create({ publicId: `stk_${id}_${index}`, storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand: stock });
        rows.push(variant);
      }
      return { product, variants: rows };
    }
    const rice = await sellable('Pishori Rice 5kg', [['Default', 32000, 40]]);
    const shoes = await sellable('Leather Sandals', [['Size 40', 45000, 3], ['Size 42', 47000, 6]]);
    const app = createApp(null);
    const shopper = '256771234567', shopperPhone = '+256771234567';
    const forShopper = () => sent.filter(call => call.body.to === shopper);
    const last = () => forShopper().at(-1).body;
    const post = async payload => handleWhatsAppWebhook(payload);

    // Settings and Meta's one-time webhook check.
    assert.equal(whatsappConfigured(), true);
    assert.equal(whatsappConfigured({ accessToken: 'a', phoneNumberId: 'b', appSecret: '', verifyToken: 'd' }), false);
    assert.equal(verifySubscription({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': 'abc' }, { accessToken: '', phoneNumberId: '', appSecret: '', verifyToken }), null, 'nothing answers while WhatsApp is off');
    await request(app).get('/webhooks/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '12345' }).expect(403);
    const verified = await request(app).get('/webhooks/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '12345' }).expect(200);
    assert.equal(verified.text, '12345');

    // Unsigned or wrongly signed calls are refused; a signed one is answered.
    const hello = JSON.stringify(typed(shopper, 'Hi'));
    await request(app).post('/webhooks/whatsapp').set('content-type', 'application/json').send(hello).expect(401);
    await request(app).post('/webhooks/whatsapp').set('content-type', 'application/json').set('x-hub-signature-256', sign(hello + ' ')).send(hello).expect(401);
    assert.equal(sent.length, 0);
    await request(app).post('/webhooks/whatsapp').set('content-type', 'application/json').set('x-hub-signature-256', sign(hello)).send(hello).expect(200);
    for (let wait = 0; wait < 100 && !forShopper().length; wait += 1) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(sent[0].path, '/v26.0/109876543210/messages');
    assert.equal(sent[0].authorization, `Bearer token-${suffix}`);
    let reply = last();
    assert.equal(reply.type, 'interactive');
    assert.equal(reply.interactive.type, 'button');
    assert.match(reply.interactive.body.text, /Classic Mart shopping assistant/);
    assert.deepEqual(reply.interactive.action.buttons.map(button => button.reply.id), ['menu:search', 'cart', 'menu:orders']);

    // The same message delivered again is not answered twice.
    const before = forShopper().length;
    await request(app).post('/webhooks/whatsapp').set('content-type', 'application/json').set('x-hub-signature-256', sign(hello)).send(hello).expect(200);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(forShopper().length, before);
    assert.equal(await ShopChatInbound.countDocuments(), 1);

    // Typing a product shows a list; picking one shows it with buttons.
    await post(typed(shopper, 'rice'));
    reply = last();
    assert.equal(reply.interactive.type, 'list');
    const row = reply.interactive.action.sections[0].rows[0];
    assert.equal(row.id, `p:${rice.product.publicId}`);
    assert.equal(row.title, 'Pishori Rice 5kg');
    assert.match(row.description, /32,000/);
    await post(tapped(shopper, row.id, 'list_reply'));
    reply = last();
    assert.match(reply.interactive.body.text, /Pishori Rice 5kg[\s\S]*32,000[\s\S]*Sold by Kampala Market[\s\S]*\/products\/prd_/);
    assert.deepEqual(reply.interactive.action.buttons.map(button => button.reply.title), ['Add to cart', 'Buy now', 'Keep looking']);
    await post(tapped(shopper, `a:${rice.product.publicId}`));
    assert.match(last().interactive.body.text, /Added Pishori Rice 5kg to your cart\. Your cart has 1 item\(s\)/);

    // A product with sizes asks which size first.
    await post(typed(shopper, 'sandals'));
    await post(typed(shopper, '1'));
    assert.match(last().interactive.body.text, /Leather Sandals/);
    await post(tapped(shopper, `a:${shoes.product.publicId}`));
    reply = last();
    assert.equal(reply.interactive.type, 'list');
    assert.deepEqual(reply.interactive.action.sections[0].rows.map(option => option.title), ['Size 40', 'Size 42']);
    assert.match(reply.interactive.action.sections[0].rows[0].description, /Only 3 left/);
    await post(typed(shopper, '2'));
    assert.match(last().interactive.body.text, /Added Leather Sandals \(Size 42\) to your cart\. Your cart has 2 item\(s\), (?:UGX|USh)\s?79,000/);

    // The cart, then a private link to pay on the site.
    await post(typed(shopper, 'my cart'));
    assert.match(last().interactive.body.text, /1\. Pishori Rice 5kg × 1: (?:UGX|USh)\s?32,000\n2\. Leather Sandals \(Size 42\) × 1: (?:UGX|USh)\s?47,000\nTotal (?:UGX|USh)\s?79,000/);
    await post(typed(shopper, '1'));
    // This market has no delivery area yet, so the chat offers the website.
    assert.deepEqual(last().interactive.action.buttons.map(button => button.reply.id), ['co:site', 'cart']);
    await post(tapped(shopper, 'co:site'));
    reply = last();
    assert.equal(reply.type, 'text');
    const link = reply.text.body.match(/\/cart\/shared\/([A-Za-z0-9_-]+)/);
    assert.ok(link, reply.text.body);
    const cart = await SharedCart.findOne({ source: 'whatsapp' }).lean();
    assert.equal(cart.deliverTo.phone, shopperPhone);
    assert.equal(cart.items.length, 2);
    const page = await request(app).get(`/cart/shared/${link[1]}`).expect(200);
    assert.match(page.text, /Your cart from WhatsApp/);
    assert.match(page.text, /Check your cart and pay/);
    assert.match(page.text, /Continue to pay/);
    const chat = await ShopChat.findOne({ phoneHash: chatPhoneHash(shopperPhone) }).lean();
    assert.equal(chat.cart.length, 0, 'the chat cart starts fresh after the link');
    assert.equal(JSON.stringify(chat).includes('771234567'), false, 'the phone number is stored only as a hash');

    // Changing language, and messages it cannot read.
    await post(typed(shopper, 'Kiswahili'));
    assert.match(last().interactive.body.text, /nitazungumza nawe kwa Kiswahili/);
    assert.deepEqual(last().interactive.action.buttons.map(button => button.reply.title), ['Tafuta bidhaa', 'Kikapu changu', 'Oda zangu']);
    await post(webhook(shopper, { type: 'audio', audio: { id: 'media-1', mime_type: 'audio/ogg' } }));
    assert.match(last().text.body, /Sikuweza kusoma ujumbe huo/);
    await post(typed(shopper, 'mchele'));
    assert.ok(['list', 'button'].includes(last().interactive?.type) || /Sikupata/.test(last().text?.body || ''), 'answers stay in Kiswahili');

    // My orders: only this number's own orders, never a gift sent to it.
    async function order(number, phone, extra = {}) {
      const doc = { publicId: `ord_${suffix}_${number}`, sessionKey: `ses_${number}`, idempotencyKey: `idem_${suffix}_${number}`, country: 'UG', status: 'paid', paymentState: 'paid', fulfillmentState: 'unfulfilled',
        contact: { fullName: 'Shopper', phone, email: '' }, totals: { currency: 'UGX', totalMinor: 32000 }, items: [], createdAt: new Date(Date.now() - number * 1000), updatedAt: new Date(Date.now() - number * 1000), ...extra };
      await Order.collection.insertOne(doc);
      return doc;
    }
    const mine = await order(1, shopperPhone, { whatsappUpdates: { optIn: true, open: true, lastState: '' } });
    const gift = await order(2, shopperPhone);
    await GiftOrder.collection.insertOne({ publicId: `gft_${suffix}`, orderId: gift._id, createdAt: now });
    await order(3, '+256700000999');
    await post(tapped(shopper, 'menu:orders'));
    reply = last().text.body;
    assert.match(reply, new RegExp(`${mine.publicId}: imelipwa, inaandaliwa`));
    assert.doesNotMatch(reply, new RegExp(gift.publicId));
    assert.doesNotMatch(reply, new RegExp(`ord_${suffix}_3`));

    // Order updates: plain text inside the 24-hour window, the template after.
    const stranger = await order(4, '+256780000444', { whatsappUpdates: { optIn: true, open: true, lastState: '' } });
    const paying = await order(5, '+256780000555', { status: 'pending_payment', paymentState: 'pending', whatsappUpdates: { optIn: true, open: true, lastState: '' } });
    sent.length = 0;
    let result = await sendWhatsAppOrderUpdates();
    assert.equal(result.sent, 2);
    const toShopper = sent.find(call => call.body.to === shopper).body;
    assert.equal(toShopper.type, 'text');
    assert.match(toShopper.text.body, new RegExp(`Oda ya Classic Mart ${mine.publicId}: imelipwa, inaandaliwa\\.`));
    const toStranger = sent.find(call => call.body.to === '256780000444').body;
    assert.equal(toStranger.type, 'template');
    assert.equal(toStranger.template.name, 'order_update');
    assert.deepEqual(toStranger.template.components[0].parameters.map(parameter => parameter.text), [stranger.publicId, 'paid, being prepared']);
    assert.equal(sent.some(call => call.body.to === '256780000555'), false, 'no message while the buyer is paying');
    assert.equal((await Order.findById(paying._id).lean()).whatsappUpdates.lastState, '');
    sent.length = 0;
    assert.equal((await sendWhatsAppOrderUpdates()).sent, 0, 'an update is sent once');

    await Order.updateOne({ _id: mine._id }, { $set: { fulfillmentState: 'delivered' } });
    await sendWhatsAppOrderUpdates();
    assert.match(sent.at(-1).body.text.body, /imefikishwa/);
    const delivered = await Order.findById(mine._id).lean();
    assert.equal(delivered.whatsappUpdates.open, false, 'updates stop after delivery');
    assert.equal(delivered.whatsappUpdates.lastState, 'delivered');

    // A refused update is tried again, at most three times.
    graphMode = 'refuse';
    await Order.updateOne({ _id: stranger._id }, { $set: { fulfillmentState: 'shipped' } });
    for (let attempt = 1; attempt <= 4; attempt += 1) await sendWhatsAppOrderUpdates();
    const refused = await Order.findById(stranger._id).lean();
    assert.equal(refused.whatsappUpdates.failures, 3);
    assert.equal(refused.whatsappUpdates.open, false);
    assert.equal(refused.whatsappUpdates.lastState, 'paid');
    graphMode = 'ok';

    // The site shows the WhatsApp number and the checkout tick box.
    const home = await request(app).get('/').expect(200);
    assert.match(home.text, /href="https:\/\/wa\.me\/256700111222\?text=Hi%20Classic%20Mart"[^>]*>Shop on WhatsApp</);
    const cartPage = await request(app).get('/cart').expect(200);
    assert.match(cartPage.text, /id="checkoutWhatsapp"/);

    // Too many messages in an hour get one "please wait" and then silence.
    const busy = '256772222333';
    await ShopChat.create({ phoneHash: chatPhoneHash('+256772222333'), channel: 'whatsapp', country: 'UG', windowStartedAt: new Date(), windowCount: 60, expiresAt: new Date(Date.now() + 86_400_000) });
    sent.length = 0;
    await post(typed(busy, 'rice'));
    await post(typed(busy, 'rice'));
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.text.body, /many messages in a short time/);
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
    await new Promise(resolve => graph.close(resolve));
  }
});
