import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import sharp from 'sharp';

// One stand-in on loopback for Meta, the AI provider and Pesapal.
const sent = [], calls = [];
let spoken = 'pishori rice', pesapalUp = true, uploadUp = true, photo = Buffer.alloc(0);
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('latin1'), url = req.url;
    const json = (value, status = 200) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
    calls.push({ url, raw, authorization: req.headers.authorization });
    if (url.endsWith('/messages')) {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.to) sent.push(body);
      return json({ messages: [{ id: 'wamid.out' }], success: true });
    }
    if (url.endsWith('/109876543210/media')) return uploadUp ? json({ id: 'pic-1' }) : json({ error: { code: 1 } }, 500);
    if (url.endsWith('/voice-1')) return json({ url: `http://${req.headers.host}/files/voice`, mime_type: 'audio/ogg; codecs=opus', file_size: 9 });
    if (url.endsWith('/photo-1')) return json({ url: `http://${req.headers.host}/files/photo`, mime_type: 'image/jpeg', file_size: photo.length });
    if (url.endsWith('/evil-1')) return json({ url: 'https://attacker.example/file', mime_type: 'audio/ogg', file_size: 9 });
    if (url === '/files/voice') return res.end('OggSsound');
    if (url === '/files/photo') return res.end(photo);
    if (url === '/v1/audio/transcriptions') return json({ text: spoken });
    if (url === '/v1/responses') return json({ output_text: 'rice bag' });
    if (url === '/v1/moderations') return json({ results: [{ flagged: false, categories: {} }] });
    if (url.includes('/api/Auth/RequestToken')) return json({ token: 'pt', expiryDate: new Date(Date.now() + 300_000).toISOString(), status: '200' });
    if (url.includes('/api/Transactions/SubmitOrderRequest')) return pesapalUp ? json({ redirect_url: 'https://pay.example.test/checkout/abc', order_tracking_id: crypto.randomUUID(), status: '200' }) : json({ message: 'down' }, 503);
    return json({}, 404);
  });
});

const suffix = crypto.randomBytes(6).toString('hex');
Object.assign(process.env, { NODE_ENV: 'test', SIMPLE_LOGIN: 'false', MAIL_MODE: 'log', SMS_MODE: 'log', REDIS_URL: '', MALWARE_SCAN_MODE: 'off',
  WHATSAPP_ACCESS_TOKEN: 'token', WHATSAPP_PHONE_NUMBER_ID: '109876543210', WHATSAPP_APP_SECRET: 'secret', WHATSAPP_VERIFY_TOKEN: 'verify',
  AI_PROVIDER: 'openai', AI_API_KEY: 'key', AI_CHAT_MODEL: '', PESAPAL_CONSUMER_KEY: 'k', PESAPAL_CONSUMER_SECRET: 's', PESAPAL_IPN_ID: 'ipn' });
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;

test('a whole order inside WhatsApp, with the website\'s own rules', { skip: !uri, timeout: 180_000 }, async t => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const local = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, { WHATSAPP_GRAPH_BASE_URL: local, AI_BASE_URL: local, PESAPAL_BASE_URL: local });
  await mongoose.connect(uri, { dbName: `classicmart_waorder_test_${suffix}` });
  try {
    const models = await import('../src/models/index.js');
    const { CountrySetting, Store, Category, Product, ProductVariant, ProductMedia, Warehouse, StockItem, Order, PaymentIntent, ShippingZone, PickupPoint, ShopChat, Coupon, SellerPromotion } = models;
    const { handleWhatsAppWebhook, sendWhatsAppOrderUpdates } = await import('../src/services/whatsapp-shop.js');
    const { chatPhoneHash, chatTurn } = await import('../src/services/chat-shop.js');
    const { trustedMediaUrl } = await import('../src/services/whatsapp.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', active: true });
    await ShippingZone.create({ publicId: `zone_${suffix}`, country: 'UG', name: 'Kampala', cities: ['Kampala', 'Entebbe'], standardFeeMinor: 5000, expressFeeMinor: 9000, currency: 'UGX', active: true });
    await PickupPoint.create({ publicId: `pick_${suffix}`, country: 'UG', name: 'Wandegeya Desk', city: 'Kampala', address: 'Bombo Road', active: true });
    const sellerId = new mongoose.Types.ObjectId();
    const store = await Store.create({ publicId: `sto_${suffix}`, ownerUserId: sellerId, name: 'Kampala Market', slug: `km-${suffix}`, country: 'UG', currency: 'UGX', status: 'verified' });
    const category = await Category.create({ publicId: `cat_${suffix}`, name: 'Groceries', slug: `groceries-${suffix}`, active: true, countries: ['UG'] });
    const warehouse = await Warehouse.create({ publicId: `whs_${suffix}`, storeId: store._id, ownerUserId: sellerId, name: 'Main', country: 'UG', city: 'Kampala', address: 'Plot 1', active: true });
    async function sellable(title, priceMinor, stock) {
      const id = crypto.randomBytes(5).toString('hex');
      const product = await Product.create({ publicId: `prd_${id}`, storeId: store._id, ownerUserId: sellerId, categoryId: category._id, title, slug: `p-${id}`, description: `${title}, fresh from Kampala every week.`, countries: ['UG'], status: 'published', publishedAt: new Date() });
      const variant = await ProductVariant.create({ publicId: `var_${id}`, productId: product._id, storeId: store._id, sku: `S-${id}`, title: 'Default', priceMinor, currency: 'UGX', active: true });
      await StockItem.create({ publicId: `stk_${id}`, storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand: stock });
      return { product, variant };
    }
    const rice = await sellable('Pishori Rice 5kg', 32000, 40);
    const beans = await sellable('Yellow Beans 2kg', 9000, 4);
    let number = 0;
    const hook = (from, message, name = 'Sarah Nakato') => handleWhatsAppWebhook({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '109876543210' }, contacts: [{ wa_id: from, profile: { name } }],
      messages: [{ id: `wamid.${suffix}.${++number}`, from, timestamp: String(Math.floor(Date.now() / 1000)), ...message }] } }] }] });
    const say = (from, body) => hook(from, { type: 'text', text: { body } });
    const tap = (from, id) => hook(from, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title: 'x' } } });
    const last = to => sent.filter(row => row.to === to).at(-1);
    const body = to => { const row = last(to); return row.text?.body || row.interactive?.body?.text || ''; };
    const ids = to => { const action = last(to).interactive?.action || {}; return (action.buttons || []).map(row => row.reply.id).concat((action.sections?.[0].rows || []).map(row => row.id)); };
    const chatOf = from => ShopChat.findOne({ phoneHash: chatPhoneHash(`+${from}`) }).lean();
    const orderOf = async from => Order.findOne({ 'contact.phone': `+${from}` }).sort({ createdAt: -1 }).lean();
    const stockOf = async item => StockItem.findOne({ variantId: item.variant._id }).lean();
    const ann = '256771000001', ben = '256771000002', cat = '256771000003', dee = '256771000004';

    await t.test('cash on delivery, answering one question at a time', async () => {
      await tap(ann, `b:${rice.product.publicId}`);
      assert.match(body(ann), /full name/);
      assert.deepEqual(ids(ann), ['co:name', 'co:site']);
      await say(ann, '42');
      assert.match(body(ann), /type the full name/);
      await tap(ann, 'co:name');
      assert.match(body(ann), /Which town/);
      await say(ann, 'Gulu');
      assert.match(body(ann), /do not deliver to "Gulu" yet\. We deliver to: Kampala, Entebbe/);
      await say(ann, 'kampala');
      assert.match(body(ann), /How should we deliver/);
      assert.deepEqual(ids(ann), ['co:del:standard', 'co:del:express', 'co:del:pickup']);
      assert.match(last(ann).interactive.action.sections[0].rows[0].description, /5,000/);
      await tap(ann, 'co:del:standard');
      assert.match(body(ann), /Where in Kampala/);
      // A question in the middle is answered and the order carries on.
      await say(ann, 'rice?');
      assert.equal((await chatOf(ann)).cart.length, 1);
      await tap(ann, 'pay');
      assert.match(body(ann), /Where in Kampala/, 'the answers so far are kept');
      await hook(ann, { type: 'location', location: { latitude: 0.35, longitude: 32.61, name: 'Ntinda Stage' } });
      assert.deepEqual(ids(ann), ['co:pay:mobile', 'co:pay:card', 'co:pay:cod']);
      await say(ann, 'cash');
      assert.match(body(ann), /email address/);
      await say(ann, 'sarah at example');
      assert.match(body(ann), /does not look right/);
      assert.equal(await Order.countDocuments(), 0);
      await say(ann, 'Sarah@Example.com');
      const review = body(ann);
      assert.match(review, /Pishori Rice 5kg × 1: (?:UGX|USh)\s?32,000/);
      assert.match(review, /Delivery: (?:UGX|USh)\s?5,000/);
      assert.match(review, /Total: (?:UGX|USh)\s?37,000/);
      assert.match(review, /Ntinda Stage https:\/\/maps\.google\.com\/\?q=0\.350000,32\.610000, Kampala/);
      const placeId = ids(ann)[0];
      assert.match(placeId, /^co:place:chk_/);
      const stored = JSON.stringify(await chatOf(ann));
      for (const secret of ['Ntinda', 'sarah@example.com', '771000001']) assert.equal(stored.includes(secret), false, `${secret} is not stored in the clear`);

      // Two quick taps make one order.
      await Promise.all([tap(ann, placeId), tap(ann, placeId)]);
      assert.equal(await Order.countDocuments(), 1);
      const order = await orderOf(ann);
      assert.equal(order.status, 'confirmed');
      assert.equal(order.totals.totalMinor, 37000);
      assert.equal(order.contact.email, 'sarah@example.com');
      assert.equal(order.contact.fullName, 'Sarah Nakato');
      assert.equal(order.whatsappUpdates.optIn, true);
      assert.equal((await stockOf(rice)).onHand, 39);
      assert.ok(sent.some(row => row.to === ann && /is placed\. Have (?:UGX|USh)\s?37,000 ready/.test(row.interactive?.body?.text || '')));
      assert.equal((await chatOf(ann)).cart.length, 0);
      const count = sent.length;
      await sendWhatsAppOrderUpdates();
      assert.equal(sent.length, count, 'the confirmation is not repeated');

      // The order can be opened, kept or cancelled here, and stock returns.
      await tap(ann, 'menu:orders');
      assert.deepEqual(ids(ann), [`o:${order.publicId}`]);
      await tap(ann, `o:${order.publicId}`);
      assert.match(body(ann), /confirmed, pay on delivery\nPishori Rice 5kg × 1/);
      await tap(ben, `o:${order.publicId}:cancelyes`);
      assert.equal((await orderOf(ann)).status, 'confirmed', 'another number cannot cancel it');
      await tap(ann, `o:${order.publicId}:cancel`);
      assert.equal((await orderOf(ann)).status, 'confirmed', 'asks first');
      await tap(ann, `o:${order.publicId}:cancelyes`);
      assert.match(body(ann), /is cancelled/);
      assert.equal((await orderOf(ann)).status, 'cancelled');
      assert.equal((await stockOf(rice)).onHand, 40);

      // Order again, to the same place, collected instead.
      await tap(ann, `o:${order.publicId}:again`);
      assert.match(body(ann), /Pishori Rice 5kg × 1/);
      await tap(ann, 'pay');
      assert.match(body(ann), /same place as last time\?\nSarah Nakato\nNtinda Stage/);
      await say(ann, 'yes');
      await tap(ann, 'co:del:pickup');
      assert.deepEqual(ids(ann), [`co:pt:pick_${suffix}`]);
      await tap(ann, `co:pt:pick_${suffix}`);
      await tap(ann, 'co:pay:cod');
      assert.match(body(ann), /Collect at Wandegeya Desk/);
      await say(ann, 'cancel');
      assert.match(body(ann), /have not placed the order/);
      assert.equal(await Order.countDocuments(), 1);
      await say(ann, 'forget me');
      const cleared = await chatOf(ann);
      assert.deepEqual([cleared.saved, cleared.checkout, cleared.cart.length, cleared.history.length], ['', '', 0, 0]);
    });

    await t.test('mobile money, all details in one message, and a price that moves', async () => {
      await tap(ben, `a:${rice.product.publicId}`);
      await tap(ben, `a:${beans.product.publicId}`);
      await tap(ben, 'edit');
      assert.deepEqual(ids(ben), [`l:${rice.variant.publicId}`, `l:${beans.variant.publicId}`, 'clear']);
      await tap(ben, `l:${beans.variant.publicId}`);
      await tap(ben, `q:${beans.variant.publicId}:6`);
      assert.match(body(ben), /Only 4 left, so I set it to 4\.[\s\S]*Yellow Beans 2kg × 4/);
      await tap(ben, `q:${rice.variant.publicId}:0`);
      assert.doesNotMatch(body(ben), /Pishori/);
      await tap(ben, 'pay');
      await say(ben, 'Ben Okello, near Shell Ntinda, Kampala, ben@example.com');
      await tap(ben, 'co:del:express');
      await tap(ben, 'co:pay:mobile');
      assert.match(body(ben), /Total: (?:UGX|USh)\s?45,000[\s\S]*To: Ben Okello, near Shell Ntinda, Kampala/);
      const old = ids(ben)[0];
      await ProductVariant.updateOne({ _id: beans.variant._id }, { $set: { priceMinor: 10000 } });
      await tap(ben, old);
      assert.equal(await orderOf(ben), null, 'never placed at a total the shopper did not see');
      assert.match(body(ben), /Total: (?:UGX|USh)\s?49,000/);
      await tap(ben, old);
      assert.equal(await orderOf(ben), null, 'an old button places nothing');
      pesapalUp = false;
      await tap(ben, ids(ben)[0]);
      const order = await orderOf(ben);
      assert.equal(order.status, 'pending_payment');
      assert.match(body(ben), /payment page did not open/);
      pesapalUp = true;
      await tap(ben, `o:${order.publicId}:pay`);
      const pay = last(ben).interactive;
      assert.equal(pay.type, 'cta_url');
      assert.equal(pay.action.parameters.url, 'https://pay.example.test/checkout/abc');
      assert.match(pay.action.parameters.display_text, /^Pay /);
      const intent = await PaymentIntent.findOne({ orderPublicId: order.publicId, status: 'requires_action' }).lean();
      assert.equal(intent.amountMinor, 49000);
      const submitted = JSON.parse(calls.filter(call => call.url.includes('SubmitOrderRequest')).at(-1).raw);
      assert.equal(submitted.billing_address.phone_number, `+${ben}`);
    });

    await t.test('voice notes, photos and product pictures', async () => {
      await hook(cat, { type: 'audio', audio: { id: 'voice-1' } });
      const heard = sent.filter(row => row.to === cat);
      assert.match(heard.at(-2).text.body, /I heard: "pishori rice"/);
      assert.equal(ids(cat)[0], `p:${rice.product.publicId}`);
      assert.equal(calls.find(call => call.url === '/files/voice').authorization, 'Bearer token');
      const before = calls.length;
      await hook(cat, { type: 'audio', audio: { id: 'evil-1' } });
      assert.match(body(cat), /could not hear that voice note/);
      assert.equal(calls.slice(before).some(call => call.url.startsWith('/files')), false);
      assert.equal(trustedMediaUrl('https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1'), true);
      assert.equal(trustedMediaUrl('https://fbsbx.com.attacker.example/x'), false);
      spoken = '';
      await hook(cat, { type: 'audio', audio: { id: 'voice-1' } });
      assert.match(body(cat), /could not hear/);
      photo = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#c8a060' } }).jpeg().toBuffer();
      await hook(cat, { type: 'image', image: { id: 'photo-1', caption: '' } });
      assert.ok(last(cat));
      photo = Buffer.from('not a picture');
      await hook(cat, { type: 'image', image: { id: 'photo-1' } });
      assert.match(body(cat), /could not use that photo/);

      const count = sent.length;
      await hook(cat, { type: 'reaction', reaction: { emoji: '👍' } });
      assert.equal(sent.length, count);

      const asset = (await import('node:fs')).readdirSync('public/assets/products').find(name => /\.(jpe?g|png|webp|svg)$/.test(name));
      await ProductMedia.create({ publicId: `med_${suffix}`, productId: rice.product._id, storeId: store._id, ownerUserId: sellerId, storageKey: asset, thumbnailStorageKey: asset, width: 100, height: 100, source: 'seed_asset', originalName: asset, mimeType: 'image/webp', sizeBytes: 10, status: 'approved', checksumSha256: 'a'.repeat(64) });
      await tap(dee, `p:${rice.product.publicId}`);
      assert.deepEqual(last(dee).interactive.header, { type: 'image', image: { id: 'pic-1' } });
    });

    await t.test('the assistant can change several things at once and answer questions', async () => {
      const turn = (typed, result) => chatTurn({ channel: 'whatsapp', phone: `+${cat}`, phoneCountry: 'UG', typed }, { command: async (_request, input) => { seen = input; return { language: 'en', products: [], actions: [], say: '', ...result }; } });
      let seen;
      await turn('add rice and two beans', { intent: 'add_to_cart', actions: [{ type: 'add_to_cart', productId: rice.product.publicId, quantity: 1 }, { type: 'add_to_cart', productId: beans.product.publicId, quantity: 2 }] });
      assert.deepEqual((await chatOf(cat)).cart.map(line => line.quantity), [1]);
      await StockItem.updateOne({ variantId: beans.variant._id }, { $set: { onHand: 9 } });
      await turn('two beans', { intent: 'add_to_cart', actions: [{ type: 'add_to_cart', productId: beans.product.publicId, quantity: 2 }] });
      const edited = await turn('remove the rice and make the beans 3', { intent: 'remove_from_cart', actions: [{ type: 'remove_from_cart', name: 'rice', index: null }, { type: 'set_quantity', productId: beans.product.publicId, quantity: 3 }] });
      assert.match(edited.replies[0].text, /Yellow Beans 2kg × 3/);
      assert.deepEqual((await chatOf(cat)).cart.map(line => [line.productId, line.quantity]), [[beans.product.publicId, 3]]);
      const answer = await turn('are they dry?', { intent: 'answer', aiGenerated: true, say: 'Yes, they are dry beans.' });
      assert.equal(answer.replies[0].text, 'Yes, they are dry beans.');
      const failed = await turn('is it good?', { intent: 'answer', aiFailed: true, say: 'Please ask me again in a moment.' });
      assert.equal(failed.replies[0].text, 'Please ask me again in a moment.');
      const hinted = await turn('which is best?', { intent: 'answer', aiGenerated: true, say: 'The beans.', suggestions: ['Add the beans', 'a suggestion far too long for a button'] });
      assert.deepEqual(hinted.replies[0].options, [{ id: 't:Add the beans', title: 'Add the beans' }]);
      assert.equal(seen.context.cart[0].productId, beans.product.publicId);
      assert.ok(seen.context.history.some(line => line.role === 'shopper' && /remove the rice/.test(line.text)));
      const tapped = await chatTurn({ channel: 'whatsapp', phone: `+${cat}`, phoneCountry: 'UG', choice: 't:Add the beans' }, { command: async (_request, input) => ({ language: 'en', intent: 'answer', say: input.text, actions: [] }) });
      assert.equal(tapped.replies[0].text, 'Add the beans');
    });
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
    await new Promise(resolve => server.close(resolve));
  }
});
