import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';

// A stand-in for Africa's Talking on loopback: it records every SMS sent.
const sms = [];
const provider = http.createServer((req, res) => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; });
  req.on('end', () => {
    sms.push({ path: req.url, apiKey: req.headers.apikey, body: Object.fromEntries(new URLSearchParams(raw)) });
    res.statusCode = 201;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ SMSMessageData: { Message: 'Sent to 1/1', Recipients: [{ number: '+256', statusCode: 101, status: 'Success', messageId: `ATXid_${sms.length}` }] } }));
  });
});

const suffix = crypto.randomBytes(8).toString('hex');
const token = crypto.randomBytes(24).toString('hex');
process.env.NODE_ENV = 'test';
process.env.SIMPLE_LOGIN = 'false';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
process.env.AI_PROVIDER = 'disabled';
process.env.AFRICASTALKING_USERNAME = 'classicmart';
process.env.AFRICASTALKING_API_KEY = `atsk_${suffix}`;
process.env.AFRICASTALKING_CALLBACK_TOKEN = token;
process.env.AFRICASTALKING_SENDER_ID = '6789';
process.env.AFRICASTALKING_SMS_NUMBER = '6789';
process.env.AFRICASTALKING_USSD_CODE = '*284*55#';
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;

test('order by SMS and USSD: numbered choices, short menus and a pay link by SMS', { skip: !uri, timeout: 180_000 }, async () => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /verification|test/i);
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  process.env.AFRICASTALKING_BASE_URL = `http://127.0.0.1:${provider.address().port}`;
  await mongoose.connect(uri, { dbName: `classicmart_sms_shop_test_${suffix}` });
  try {
    const { CountrySetting, Store, Category, Product, ProductVariant, Warehouse, StockItem, SharedCart, ShopChat } = await import('../src/models/index.js');
    const { createApp } = await import('../src/app.js');
    const { handleIncomingSms } = await import('../src/services/sms-shop.js');
    const { chatPhoneHash } = await import('../src/services/chat-shop.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true });
    const now = new Date();
    const sellerId = new mongoose.Types.ObjectId();
    const store = await Store.create({ publicId: `sto_${suffix}`, ownerUserId: sellerId, name: 'Village Shop', slug: `village-shop-${suffix}`, country: 'UG', currency: 'UGX', status: 'verified' });
    const category = await Category.create({ publicId: `cat_${suffix}`, name: 'Groceries', slug: `groceries-${suffix}`, active: true, countries: ['UG'] });
    const warehouse = await Warehouse.create({ publicId: `whs_${suffix}`, storeId: store._id, ownerUserId: sellerId, name: 'Main', country: 'UG', city: 'Gulu', address: 'Plot 4 Main Street', active: true });
    const product = await Product.create({ publicId: `prd_${suffix}`, storeId: store._id, ownerUserId: sellerId, categoryId: category._id, title: 'Pishori Rice 5kg', slug: `pishori-rice-${suffix}`,
      description: 'Pishori rice, cleaned and packed in Gulu.', countries: ['UG'], status: 'published', publishedAt: now });
    const variant = await ProductVariant.create({ publicId: `var_${suffix}`, productId: product._id, storeId: store._id, sku: `SKU-${suffix}`, title: 'Default', priceMinor: 32000, currency: 'UGX', active: true });
    await StockItem.create({ publicId: `stk_${suffix}`, storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand: 30 });
    const app = createApp(null);
    const phone = '+256772345678';
    let smsId = 0;
    const text = body => handleIncomingSms({ from: phone, to: '6789', text: body, id: `at-${suffix}-${++smsId}`, date: '2026-12-22 12:00:00' });
    const ussd = typed => request(app).post(`/webhooks/ussd/${token}`).type('form').send({ sessionId: `ATUid_${suffix}`, serviceCode: '*284*55#', phoneNumber: phone, networkCode: '64110', text: typed }).expect(200);

    // Only the secret callback URLs answer.
    await request(app).post('/webhooks/sms/wrong-token').type('form').send({ from: phone, text: 'hi', id: 'x' }).expect(404);
    await request(app).post(`/webhooks/ussd/${token.slice(0, -1)}x`).type('form').send({ phoneNumber: phone, text: '' }).expect(404);

    // SMS: a welcome with a numbered menu, then numbered products.
    const received = await request(app).post(`/webhooks/sms/${token}`).type('form').send({ from: phone, to: '6789', text: 'Hi', id: `at-${suffix}-hello`, date: '2026-12-22 12:00:00', linkId: 'link-1' }).expect(200);
    assert.equal(received.text, 'OK');
    for (let wait = 0; wait < 100 && !sms.length; wait += 1) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(sms[0].path, '/version1/messaging');
    assert.equal(sms[0].apiKey, `atsk_${suffix}`);
    assert.equal(sms[0].body.username, 'classicmart');
    assert.equal(sms[0].body.from, '6789');
    assert.equal(sms[0].body.to, phone);
    assert.match(sms[0].body.message, /Classic Mart shopping assistant[\s\S]*Reply with a number:\n1\. Find products\n2\. My cart\n3\. My orders$/);

    await text('rice');
    assert.match(sms.at(-1).body.message, /I found 1 for "rice"[\s\S]*1\. Pishori Rice 5kg \((?:UGX|USh)\s?32,000\)/);
    await text('1');
    assert.match(sms.at(-1).body.message, /Pishori Rice 5kg\n(?:UGX|USh)\s?32,000\nIn stock\nSold by Village Shop[\s\S]*1\. Add to cart\n2\. Buy now\n3\. Keep looking/);
    await text('1');
    assert.match(sms.at(-1).body.message, /Added Pishori Rice 5kg to your cart[\s\S]*1\. Pay now/);
    const count = sms.length;
    await handleIncomingSms({ from: phone, to: '6789', text: '1', id: `at-${suffix}-${smsId}` });
    assert.equal(sms.length, count, 'a repeated SMS is not answered twice');
    await text('1');
    const link = sms.at(-1).body.message.match(/\/cart\/shared\/([A-Za-z0-9_-]+)/);
    assert.ok(link, sms.at(-1).body.message);
    const page = await request(app).get(`/cart/shared/${link[1]}`).expect(200);
    assert.match(page.text, /Your cart from SMS/);
    assert.equal((await SharedCart.findOne({ source: 'sms' }).lean()).deliverTo.phone, phone);

    // USSD: menus that fit one screen, and the pay link goes by SMS.
    let screen = (await ussd('')).text;
    assert.match(screen, /^CON Classic Mart: shop with no account\.\n1\. Find products\n2\. My cart\n3\. My orders\n4\. Language$/);
    screen = (await ussd('1')).text;
    assert.match(screen, /^CON What are you looking for\?/);
    screen = (await ussd('1*rice')).text;
    assert.match(screen, /^CON [\s\S]*\n1\. Pishori Rice 5kg \((?:UGX|USh)\s?32,000\)\n0\. Menu$/);
    assert.ok(screen.length <= 184, `${screen.length} characters`);
    screen = (await ussd('1*rice*1')).text;
    assert.doesNotMatch(screen, /https?:/, 'no links on a USSD screen');
    assert.match(screen, /1\. Add to cart\n2\. Buy now\n3\. Keep looking\n0\. Menu$/);
    assert.ok(screen.length <= 184, `${screen.length} characters`);
    const before = sms.length;
    screen = (await ussd('1*rice*1*2')).text;
    assert.equal(screen, 'END We sent you an SMS with a secure link. Open it to add where to deliver and pay.');
    assert.equal(sms.length, before + 1);
    assert.match(sms.at(-1).body.message, /\/cart\/shared\//);
    screen = (await ussd('1*rice*1*2*0')).text;
    assert.match(screen, /^CON Classic Mart/);
    screen = (await ussd('4')).text;
    assert.match(screen, /^CON [\s\S]*2\. Kiswahili/);
    screen = (await ussd('4*2')).text;
    assert.match(screen, /nitazungumza nawe kwa Kiswahili/);
    screen = (await ussd('')).text;
    assert.match(screen, /^CON Classic Mart: nunua bila akaunti\.\n1\. Tafuta bidhaa/);

    // SMS and USSD share one chat for the number; WhatsApp keeps its own.
    assert.ok(await ShopChat.exists({ phoneHash: chatPhoneHash(phone, 'sms') }));
    assert.equal(await ShopChat.exists({ phoneHash: chatPhoneHash(phone, 'whatsapp') }), null);

    // The site shows how to order by SMS and USSD.
    const home = await request(app).get('/').expect(200);
    assert.match(home.text, /href="sms:6789">Order by SMS <span translate="no">6789<\/span>/);
    assert.match(home.text, /href="tel:\*284\*55%23">Shop by USSD <span translate="no">\*284\*55#<\/span>/);
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
    await new Promise(resolve => provider.close(resolve));
  }
});
