import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';

// A stand-in AI provider on loopback that streams scripted turns the way the
// Responses API does. `script` decides each turn from the request it receives.
const calls = [];
let script = () => ({ text: '[[en|]]Hello.' }), flagged = [], refuseNoEffort = false, stall = 0;
const provider = http.createServer((req, res) => {
  let raw = '';
  req.setEncoding('latin1');
  req.on('data', chunk => { raw += chunk; });
  req.on('end', async () => {
    const json = value => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
    if (req.url === '/v1/audio/transcriptions') return json({ text: 'nataka viatu' });
    const body = JSON.parse(Buffer.from(raw, 'latin1').toString('utf8'));
    if (req.url === '/v1/moderations') return json({ results: [{ flagged: flagged.length > 0, categories: Object.fromEntries(flagged.map(name => [name, true])) }] });
    calls.push(body);
    if (refuseNoEffort && body.reasoning?.effort === 'none') { res.statusCode = 400; return json({ error: { message: 'Unsupported value: none' } }); }
    const turn = script(body, calls.length);
    if (turn.status) { res.statusCode = turn.status; return json({ error: { message: 'down' } }); }
    res.setHeader('content-type', 'text/event-stream');
    const send = event => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    for (const piece of (turn.text || '').match(/[\s\S]{1,9}/g) || []) { send({ type: 'response.output_text.delta', delta: piece }); if (stall) await new Promise(resolve => setTimeout(resolve, stall)); }
    if (turn.text) send({ type: 'response.output_item.done', item: { id: 'msg_1', type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: turn.text, annotations: [] }] } });
    (turn.tools || []).forEach(([name, args], index) => send({ type: 'response.output_item.done', item: { id: `fc_${index}`, type: 'function_call', status: 'completed', call_id: `call_${calls.length}_${index}`, name, arguments: JSON.stringify(args) } }));
    send({ type: 'response.completed', response: { usage: { input_tokens: 100, output_tokens: 20 } } });
    return res.end();
  });
});
const outputs = body => body.input.filter(item => item.type === 'function_call_output').map(item => JSON.parse(item.output));
const situation = body => JSON.parse(body.input.find(item => item.role === 'developer').content.replace(/^[^{]*/, ''));

const suffix = crypto.randomBytes(8).toString('hex');
Object.assign(process.env, { NODE_ENV: 'test', SIMPLE_LOGIN: 'false', MAIL_MODE: 'log', SMS_MODE: 'log', REDIS_URL: '', AI_PROVIDER: 'openai', AI_API_KEY: 'x'.repeat(16),
  AI_CHAT_MODEL: 'gpt-6-loopback', AI_MODERATION_MODEL: 'loopback-moderation' });
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;

test('the shopping assistant talks, looks things up in the real catalogue and acts on what shoppers ask', { skip: !uri, timeout: 180_000 }, async t => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /verification|test/i);
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  process.env.AI_BASE_URL = `http://127.0.0.1:${provider.address().port}`;
  await mongoose.connect(uri, { dbName: `classicmart_shop_agent_test_${suffix}` });
  try {
    const { CountrySetting, User, Store, Category, Product, ProductVariant, StockItem, Warehouse, ShippingZone, AiUsage } = await import('../src/models/index.js');
    const { createApp } = await import('../src/app.js');
    const { clearStorefrontCache } = await import('../src/services/storefront.js');
    for (const Model of Object.values(mongoose.models)) await Model.init();
    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256', returnWindowDays: 14 });
    const owner = await User.create({ publicId: `usr_agent_${suffix}`, name: 'Seller', email: `agent-${suffix}@example.com`, emailNormalized: `agent-${suffix}@example.com`, phone: '+256700000102', phoneNormalized: '+256700000102',
      passwordHash: 'not-used', role: 'seller', status: 'active', country: 'UG', currency: 'UGX', consents: { terms: true, privacy: true, recordedAt: new Date() } });
    const store = await Store.create({ publicId: `str_agent_${suffix}`, ownerUserId: owner._id, name: 'Agent store', slug: `agent-${suffix}`, country: 'UG', currency: 'UGX', status: 'verified' });
    const category = await Category.create({ publicId: `cat_agent_${suffix}`, name: 'Everyday goods', slug: `agent-${suffix}`, active: true, countries: ['UG'] });
    const warehouse = await Warehouse.create({ publicId: `whs_agent_${suffix}`, storeId: store._id, ownerUserId: owner._id, name: 'Agent warehouse', country: 'UG', city: 'Kampala', address: 'Test fixture' });
    await ShippingZone.create({ publicId: `zon_agent_${suffix}`, country: 'UG', name: 'Kampala', cities: ['Kampala'], currency: 'UGX', standardFeeMinor: 5000, expressFeeMinor: 12000, standardSlaHours: 48, expressSlaHours: 12, active: true });
    let number = 0;
    const listing = async (title, priceMinor, options = ['Default']) => {
      number += 1;
      const product = await Product.create({ publicId: `prd_agent_${suffix}_${number}`, storeId: store._id, ownerUserId: owner._id, categoryId: category._id, title, slug: `agent-${suffix}-${number}`,
        description: `${title} from the fixture store.`, countries: ['UG'], status: 'published', publishedAt: new Date(Date.now() - number * 1000) });
      for (const [index, option] of options.entries()) {
        const variant = await ProductVariant.create({ publicId: `var_agent_${suffix}_${number}_${index}`, productId: product._id, storeId: store._id, sku: `AG-${suffix}-${number}-${index}`, title: option, priceMinor, currency: 'UGX', active: true, costMinor: 100, minimumPriceMinor: 100 });
        await StockItem.create({ publicId: `stk_agent_${suffix}_${number}_${index}`, storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand: 5 });
      }
      return product.publicId;
    };
    const shoes = await listing('Leather office shoes', 45_000, ['Size 41', 'Size 42']);
    const pan = await listing('Non-stick frying pan', 60_000);
    const pot = await listing('Clay cooking pot', 90_000);
    await clearStorefrontCache();

    const agent = request.agent(createApp(null));
    const session = (await agent.get('/api/v1/assistant/session?language=en').expect(200)).body;
    assert.equal(session.aiConfigured, true);
    assert.equal(session.canHear, true);
    let token = session.csrfToken;
    const send = (text, context = {}) => agent.post('/api/v1/assistant/command').set('x-csrf-token', token).send({ text, language: 'en', context });
    const ask = async (text, context) => { calls.length = 0; return (await send(text, context).set('Accept', 'application/json').expect(200)).body; };
    const listen = async (text, context) => {
      calls.length = 0;
      const response = await send(text, context).set('Accept', 'application/x-ndjson, application/json').buffer(true)
        .parse((res, done) => { let raw = ''; res.setEncoding('utf8'); res.on('data', chunk => { raw += chunk; }); res.on('end', () => done(null, raw)); }).expect(200);
      assert.match(response.headers['content-type'], /ndjson/);
      assert.match(response.headers['cache-control'], /no-store, no-transform/);
      return response.body.trim().split('\n').map(line => JSON.parse(line));
    };

    await t.test('a need becomes several searches, the best products are shown, and the answer streams', async () => {
      script = body => outputs(body).length
        ? { text: `[[en|${outputs(body).flatMap(row => row.products).filter(row => /pan|pot/.test(row.name)).map(row => row.ref).join(',')}]]\nFor a wife who cooks, I like the frying pan. It is 60,000 shillings.<<Add the first one|Show cheaper ones>>` }
        : { tools: [['search_products', { query: 'frying pan', category: null, min_price: null, max_price: 100000, sort: 'best' }], ['search_products', { query: 'cooking pot', category: null, min_price: null, max_price: 100000, sort: 'best' }]] };
      const events = await listen('a gift for my wife, she likes cooking, around 100k. My number is 0772 123 456', { history: [{ role: 'assistant', text: 'How can I help?' }] });
      const reply = events.at(-1).reply;
      assert.equal(events.at(-1).type, 'done');
      assert.equal(reply.say, 'For a wife who cooks, I like the frying pan. It is 60,000 shillings.');
      assert.equal(events.filter(event => event.type === 'text').map(event => event.text).join('').trim(), reply.say);
      assert.ok(events.filter(event => event.type === 'text').length > 3, 'the words arrive in pieces');
      assert.ok(events.findIndex(event => event.type === 'products') < events.findIndex(event => event.type === 'text'), 'the cards come before the words');
      assert.deepEqual(reply.products.map(row => row.id).sort(), [pan, pot].sort());
      assert.deepEqual(reply.suggestions, ['Add the first one', 'Show cheaper ones']);
      assert.equal(reply.aiGenerated, true);
      assert.equal(calls.length, 2);
      assert.equal(calls[0].reasoning.effort, 'none', 'conversation does not wait for the model to think first');
      assert.equal(calls[0].store, false);
      assert.ok(!JSON.stringify(calls[0].input).includes('0772'), 'a phone number never reaches the model');
      assert.equal(calls[0].input[0].content, 'How can I help?');
      assert.ok(calls[1].input.some(item => item.type === 'function_call' && !item.id), 'tool calls are sent back without provider ids');
    });

    await t.test('a plain search shows its products at once and needs one model turn', async () => {
      script = body => ({ text: `[[en|${situation(body).just_searched.products[0].ref}]]These office shoes are 45,000.` });
      const events = await listen('find leather shoes under 50k');
      assert.equal(events[0].type, 'products');
      assert.deepEqual(events.at(-1).reply.products.map(row => row.id), [shoes]);
      assert.equal(events.at(-1).reply.products[0].options, 2);
      assert.equal(calls.length, 1);
    });

    const results = [{ id: shoes, name: 'Leather office shoes', price: 45000, options: 2 }, { id: pan, name: 'Non-stick frying pan', price: 60000, options: 1 }];
    await t.test('a product with sizes is asked about first, and the chosen size goes in the cart', async () => {
      script = body => outputs(body).length ? { text: `[[en|]]Which size: ${outputs(body)[0].options.map(row => row.title).join(' or ')}?` } : { tools: [['add_to_cart', { ref: 's1', option: null, quantity: 1, checkout_now: false }]] };
      const question = await ask('add the first one', { results, resultCount: 2 });
      assert.match(question.say, /Which size: Size 41 or Size 42\?/);
      assert.deepEqual(question.actions, []);
      script = () => ({ tools: [['add_to_cart', { ref: 's1', option: '42', quantity: 2, checkout_now: false }]] });
      const added = await ask('size 42, two pairs', { results, resultCount: 2 });
      assert.deepEqual(added.actions, [{ type: 'add_to_cart', index: null, productId: shoes, variantId: `var_agent_${suffix}_1_1`, name: 'Leather office shoes', quantity: 2 }]);
      assert.equal(calls.length, 1, 'the page confirms it without another model turn');
      script = body => outputs(body).length ? { text: '[[en|]]There are only 5 left.' } : { tools: [['add_to_cart', { ref: 's1', option: 'Size 41', quantity: 9, checkout_now: false }]] };
      assert.deepEqual((await ask('nine pairs of size 41 please', { results, resultCount: 2 })).actions, []);
    });

    await t.test('cart changes, two steps at once and pages', async () => {
      const cart = [{ name: 'Leather office shoes', quantity: 2, productId: shoes, variantId: 'var_x' }];
      script = () => ({ tools: [['change_cart', { cart_ref: 'c1', quantity: 0 }], ['add_to_cart', { ref: 's2', option: null, quantity: 1, checkout_now: false }], ['do_action', { action: 'checkout', ref: null }]] });
      const both = await ask('take the shoes out, add the pan and let us pay', { results, resultCount: 2, cart });
      assert.deepEqual(both.actions.map(action => action.type), ['remove_from_cart', 'add_to_cart', 'navigate']);
      assert.equal(both.actions[0].variantId, 'var_x');
      assert.equal(both.actions[2].href, '/checkout');
      script = () => ({ tools: [['do_action', { action: 'open_product', ref: 's2' }]] });
      const opened = await ask('I would like to see that pan more closely', { results, resultCount: 2 });
      assert.equal(opened.intent, 'open_result');
      assert.equal(opened.actions[0].productId, pan);
    });

    await t.test('delivery and orders come from the site, and unknown tools or refs are refused', async () => {
      script = body => outputs(body).length ? { text: '[[en|]]Delivery is 5,000.' } : { tools: [['delivery_info', { town: 'kampala' }], ['my_orders', {}], ['store_policies', { topic: 'returns' }], ['delete_everything', {}], ['add_to_cart', { ref: 'p99', option: null, quantity: 1, checkout_now: false }]] };
      await ask('how much is delivery to Kampala?');
      const [delivery, orders, policies, unknown, badRef] = outputs(calls[1]);
      assert.equal(delivery.standard.fee, 5000);
      assert.equal(orders.signed_in, false);
      assert.equal(policies.return_window_days, 14);
      assert.match(unknown.error, /Unknown tool/);
      assert.match(badRef.error, /Unknown ref/);
    });

    await t.test('a model that needs some thinking is asked again and remembered', async () => {
      refuseNoEffort = true;
      script = () => ({ text: '[[en|]]Hello there.' });
      assert.equal((await ask('how are you today?')).say, 'Hello there.');
      assert.deepEqual(calls.map(body => body.reasoning.effort), ['none', 'low']);
      await ask('how are you today?');
      assert.deepEqual(calls.map(body => body.reasoning.effort), ['low']);
      refuseNoEffort = false;
    });

    await t.test('harmful requests are refused before any words are shown; a failure is said plainly', async () => {
      flagged = ['illicit/violent'];
      script = () => ({ text: '[[en|]]This must never be shown.' });
      const refused = await send('something harmful, which one?').set('Accept', 'application/x-ndjson, application/json').expect(422);
      assert.equal(refused.body.error.code, 'AI_INPUT_BLOCKED');
      flagged = ['self-harm'];
      assert.match((await ask('I feel terrible, what should I do?')).say, /never be shown/, 'a person in distress gets an answer, not an error');
      flagged = [];
      script = () => ({ status: 503 });
      const failed = await ask('which one would my grandmother like?');
      assert.equal(failed.aiFailed, true);
      assert.match(failed.say, /ask me again/);
      assert.deepEqual((await ask('find leather shoes')).products.map(row => row.id), [shoes], 'a plain search still works');
    });

    await t.test('a recording becomes text, needs the form token, and usage is recorded', async () => {
      const heard = await agent.post('/api/v1/assistant/listen').set('x-csrf-token', token).set('Accept', 'application/json').attach('audio', Buffer.from('OggS-sound'), { filename: 'speech', contentType: 'audio/webm' }).expect(200);
      assert.equal(heard.body.text, 'nataka viatu');
      await agent.post('/api/v1/assistant/listen').set('x-csrf-token', 'wrong').set('Accept', 'application/json').attach('audio', Buffer.from('OggS'), { filename: 'speech', contentType: 'audio/webm' }).expect(403);
      await agent.post('/api/v1/assistant/listen').set('x-csrf-token', token).set('Accept', 'application/json').attach('audio', Buffer.from('<p>'), { filename: 'x', contentType: 'text/html' }).expect(422);
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.ok(await AiUsage.exists({ feature: 'voice_listen', outcome: 'success' }));
      assert.ok(await AiUsage.exists({ feature: 'voice_assistant', outcome: 'success', inputTokens: 200 }));
      assert.ok(await AiUsage.exists({ feature: 'voice_assistant', outcome: 'failed' }));
      assert.ok(await AiUsage.exists({ feature: 'voice_assistant', outcome: 'blocked' }));
    });
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
    await new Promise(resolve => provider.close(resolve));
    provider.closeAllConnections?.();
  }
});
