import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.MAIL_MODE = 'log';
process.env.SMS_MODE = 'log';
process.env.REDIS_URL = '';
const uri = process.env.CLASSIC_MART_LIVE_TEST_MONGO_URI;
const DAY = 86_400_000;

test('buy-again reminders follow how often an item is really bought', async () => {
  const { suggestedInterval, firstDueAt, intervalLabel } = await import('../src/services/buy-again.js');
  const start = Date.parse('2026-09-01T10:00:00Z');
  assert.equal(suggestedInterval([new Date(start)]), null, 'one purchase has no rhythm yet');
  assert.equal(suggestedInterval([start, start + 29 * DAY, start + 61 * DAY].map(value => new Date(value))), 30);
  assert.equal(suggestedInterval([start, start + 8 * DAY].map(value => new Date(value))), 7);
  assert.equal(suggestedInterval([start, start + 15 * DAY, start + 29 * DAY].map(value => new Date(value))), 14);
  assert.equal(suggestedInterval([start, start + 200 * DAY].map(value => new Date(value))), null, 'a yearly buy is not a restock');
  assert.equal(suggestedInterval([start, start + 1000].map(value => new Date(value))), null, 'two orders on one day are not a rhythm');
  const now = new Date(start + 25 * DAY);
  assert.equal(firstDueAt(new Date(start), 30, now).toISOString(), new Date(start + 30 * DAY).toISOString(), 'counts from the last purchase');
  assert.equal(firstDueAt(new Date(start), 7, now).toISOString(), new Date(now.getTime() + DAY).toISOString(), 'never in the past');
  assert.equal(intervalLabel(30), 'month');
  assert.equal(intervalLabel(14), '2 weeks');
});

test('buy again re-adds past orders, keeps reminders private and sends them on time', { skip: !uri, timeout: 120_000 }, async () => {
  assert.equal(new URL(uri).hostname, '127.0.0.1');
  assert.match(new URL(uri).pathname, /verification|test/i);
  const suffix = crypto.randomBytes(8).toString('hex'), database = `classicmart_buy_again_test_${suffix}`;
  await mongoose.connect(uri, { dbName: database });
  try {
    const models = await import('../src/models/index.js');
    const { User, CountrySetting, Store, Category, Product, ProductVariant, Warehouse, StockItem, Order, Cart, RepeatReminder, Notification, OutboxEvent } = models;
    const { buyAgainItems, reorderOrder, reorderLastOrder, setRepeatReminder, sendDueRepeatReminders } = await import('../src/services/buy-again.js');
    const { processNotificationOutbox } = await import('../src/services/outbox.js');
    const { createApp } = await import('../src/app.js');
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const now = new Date();
    const country = { code: 'UG', currency: 'UGX', name: 'Uganda' };
    await CountrySetting.create({ code: 'UG', name: 'Uganda', currency: 'UGX', locale: 'en-UG', timeZone: 'Africa/Kampala', phonePrefix: '+256' });
    let sequence = 0;
    async function customer(name) {
      const number = ++sequence, email = `buyagain-${suffix}-${number}@example.com`, phone = `+25671${String(number).padStart(7, '0')}`;
      return User.create({ publicId: `usr_buyagain_${suffix}_${number}`, name, email, emailNormalized: email, phone, phoneNormalized: phone,
        passwordHash: 'unused', role: 'customer', country: 'UG', currency: 'UGX', locale: 'en-UG', emailVerifiedAt: now, phoneVerifiedAt: now,
        onboardingCompletedAt: now, consents: { terms: true, privacy: true, recordedAt: now } });
    }
    const shopper = await customer('Amina Buyer'), stranger = await customer('Other Shopper');
    const sellerId = new mongoose.Types.ObjectId();
    const store = await Store.create({ publicId: `sto_${suffix}`, ownerUserId: sellerId, name: 'Daily Needs', slug: `daily-needs-${suffix}`, country: 'UG', currency: 'UGX', status: 'verified' });
    const category = await Category.create({ publicId: `cat_${suffix}`, name: 'Groceries', slug: `groceries-${suffix}`, active: true, countries: ['UG'] });
    const warehouse = await Warehouse.create({ publicId: `whs_${suffix}`, storeId: store._id, ownerUserId: sellerId, name: 'Main', country: 'UG', city: 'Kampala', address: 'Plot 1 Market Street', active: true });
    async function sellable(title, stock, { status = 'published' } = {}) {
      const id = crypto.randomBytes(5).toString('hex');
      const product = await Product.create({ publicId: `prd_${id}`, storeId: store._id, ownerUserId: sellerId, categoryId: category._id, title, slug: `${title.toLowerCase().replace(/\W+/g, '-')}-${id}`,
        description: `${title} for the whole family, packed fresh every week.`, countries: ['UG'], status, publishedAt: now });
      const variant = await ProductVariant.create({ publicId: `var_${id}`, productId: product._id, storeId: store._id, sku: `SKU-${id}`, title: 'Standard', priceMinor: 12000, currency: 'UGX', active: true });
      await StockItem.create({ publicId: `stk_${id}`, storeId: store._id, warehouseId: warehouse._id, variantId: variant._id, onHand: stock });
      return { product, variant };
    }
    const rice = await sellable('Pishori Rice 5kg', 20), soap = await sellable('Bar Soap', 1), gone = await sellable('Old Juice', 5, { status: 'archived' });
    let orderNumber = 0;
    async function order(user, lines, createdAt, paymentState = 'paid') {
      orderNumber += 1;
      const doc = { publicId: `ord_${suffix}_${orderNumber}`, sessionKey: `ses_${orderNumber}`, idempotencyKey: `idem_${orderNumber}`, userId: user._id, country: 'UG', paymentState, status: 'paid', createdAt, updatedAt: createdAt,
        totals: { currency: 'UGX', totalMinor: 1 }, items: lines.map(({ product, variant, quantity }, index) => ({ linePublicId: `oln_${orderNumber}_${index}`,
          productId: product._id, variantId: variant._id, storeId: store._id, productPublicId: product.publicId, variantPublicId: variant.publicId,
          storePublicId: store.publicId, title: product.title, variantTitle: variant.title, sku: variant.sku, quantity, unitPriceMinor: 12000, lineTotalMinor: 12000 * quantity, currency: 'UGX' })) };
      await Order.collection.insertOne(doc);
      return doc;
    }
    const first = await order(shopper, [{ ...rice, quantity: 2 }], new Date(now.getTime() - 62 * DAY));
    await order(shopper, [{ ...rice, quantity: 2 }], new Date(now.getTime() - 31 * DAY));
    const last = await order(shopper, [{ ...rice, quantity: 2 }, { ...soap, quantity: 3 }, { ...gone, quantity: 1 }], new Date(now.getTime() - 2 * DAY));
    await order(shopper, [{ ...soap, quantity: 1 }], new Date(now.getTime() - DAY), 'failed');
    const requestFor = user => ({ user: { _id: user._id, publicId: user.publicId }, country, session: {} });

    // The list shows what is still on sale, with how often it is bought.
    const items = await buyAgainItems(requestFor(shopper));
    assert.deepEqual(items.map(item => item.title), ['Pishori Rice 5kg', 'Bar Soap']);
    assert.equal(items[0].timesBought, 3);
    assert.equal(items[0].suggestedIntervalDays, 30);
    assert.equal(items[0].priceMinor, 12000);
    assert.equal(items[1].timesBought, 1, 'a failed payment is not a purchase');
    assert.deepEqual(await buyAgainItems(requestFor(stranger)), []);

    // Reordering adds what can be bought and explains the rest.
    const shopperRequest = requestFor(shopper);
    const result = await reorderOrder(shopperRequest, last.publicId);
    assert.deepEqual(result.added, [{ title: 'Pishori Rice 5kg', quantity: 2 }, { title: 'Bar Soap', quantity: 1 }], 'only one soap is left, so one is added');
    assert.deepEqual(result.skipped, [{ title: 'Old Juice', reason: 'No longer sold' }]);
    const cart = await Cart.findOne({ userId: shopper._id }).lean();
    assert.deepEqual(cart.items.map(item => [String(item.variantId), item.quantity]).sort(), [[String(rice.variant._id), 2], [String(soap.variant._id), 1]].sort());
    await assert.rejects(reorderOrder(requestFor(stranger), last.publicId), error => error.code === 'ORDER_NOT_FOUND');
    await assert.rejects(reorderOrder({ ...requestFor(shopper), country: { code: 'KE', currency: 'KES' } }, first.publicId), error => error.code === 'BUY_AGAIN_COUNTRY');
    await assert.rejects(reorderLastOrder(requestFor(stranger)), error => error.code === 'BUY_AGAIN_NONE');
    assert.equal((await reorderLastOrder(requestFor(shopper))).orderPublicId, last.publicId);

    // Reminders are only for things the shopper bought, and can be switched off.
    await assert.rejects(setRepeatReminder(requestFor(stranger), { variantPublicId: rice.variant.publicId, intervalDays: 30 }), error => error.code === 'REMINDER_ITEM_NOT_FOUND');
    await assert.rejects(setRepeatReminder(requestFor(shopper), { variantPublicId: rice.variant.publicId, intervalDays: 3 }), error => error.code === 'REMINDER_INTERVAL_INVALID');
    const reminder = await setRepeatReminder(requestFor(shopper), { variantPublicId: rice.variant.publicId, intervalDays: 30 });
    assert.equal(reminder.intervalDays, 30);
    assert.equal(new Date(reminder.nextDueAt).toISOString(), new Date(last.createdAt.getTime() + 30 * DAY).toISOString());
    const changed = await setRepeatReminder(requestFor(shopper), { variantPublicId: rice.variant.publicId, intervalDays: 7 });
    assert.equal(changed.publicId, reminder.publicId, 'changing the interval keeps one reminder');
    assert.equal(await RepeatReminder.countDocuments({ userId: shopper._id }), 1);
    assert.equal((await buyAgainItems(requestFor(shopper)))[0].reminder.intervalDays, 7);
    await setRepeatReminder(requestFor(shopper), { variantPublicId: soap.variant.publicId, intervalDays: 14 });
    assert.equal(await setRepeatReminder(requestFor(shopper), { variantPublicId: soap.variant.publicId, intervalDays: 0 }), null);
    assert.equal(await RepeatReminder.countDocuments({ userId: shopper._id }), 1);

    // Nothing is due yet; once it is, one notification, one push and one email go out, then it waits a week.
    assert.deepEqual(await sendDueRepeatReminders({ now }), { checked: 0, sent: 0, paused: 0, skipped: 0 });
    const due = new Date(now.getTime() + 8 * DAY);
    assert.equal((await sendDueRepeatReminders({ now: due })).sent, 1);
    assert.equal((await sendDueRepeatReminders({ now: due })).checked, 0, 'a sent reminder is not sent twice');
    const stored = await RepeatReminder.findOne({ publicId: reminder.publicId }).lean();
    assert.equal(stored.nextDueAt.toISOString(), new Date(due.getTime() + 7 * DAY).toISOString());
    assert.equal(stored.sentCount, 1);
    const notification = await Notification.findOne({ userId: shopper._id, type: 'repeat_reminder' }).lean();
    assert.equal(notification.title, 'Time to restock: Pishori Rice 5kg');
    assert.equal(notification.href, `/products/${rice.product.publicId}`);
    assert.equal(await OutboxEvent.countDocuments({ type: 'mobile.push' }), 1);
    const sent = [];
    const delivery = await processNotificationOutbox({ sendEmail: async message => { sent.push(message); return { developmentSink: true }; } });
    assert.equal(delivery.processed, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].email, shopper.email);
    assert.match(sent[0].text, /Hi Amina,/);
    assert.match(sent[0].text, /\/orders#buy-again/);

    // Muted order updates: the schedule moves on but nothing is sent.
    await User.updateOne({ _id: shopper._id }, { $set: { 'preferences.notifications.orders': false } });
    const later = new Date(due.getTime() + 8 * DAY);
    assert.deepEqual(await sendDueRepeatReminders({ now: later }), { checked: 1, sent: 0, paused: 0, skipped: 1 });
    assert.equal(await Notification.countDocuments({ userId: shopper._id, type: 'repeat_reminder' }), 1);

    // An item taken off sale pauses its reminder instead of sending a dead link.
    await Product.updateOne({ _id: rice.product._id }, { $set: { status: 'archived' } });
    assert.equal((await sendDueRepeatReminders({ now: new Date(later.getTime() + 8 * DAY) })).paused, 1);
    assert.equal((await RepeatReminder.findOne({ publicId: reminder.publicId }).lean()).status, 'paused');

    // The account pages need a signed-in shopper.
    const app = createApp(null);
    await request(app).get('/api/v1/account/buy-again').set('Accept', 'application/json').expect(401);
    await request(app).post('/account/buy-again/orders/' + last.publicId).type('form').send({}).expect(403);
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
});
