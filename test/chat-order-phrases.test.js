import test from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_ORDER_PHRASES } from '../src/services/chat-order-phrases.js';

const BUTTONS = ['use_site', 'towns', 'delivery', 'pickup_points', 'mobile', 'card', 'cod', 'same_place', 'new_place', 'place', 'change', 'cancel', 'pay_short', 'try_again', 'edit_cart', 'how_many', 'order_again', 'order_cancel', 'order_cancel_yes', 'order_keep'];
const ROWS = ['standard', 'express', 'pickup', 'shared', 'remove', 'field_name', 'field_city', 'field_delivery', 'field_payment', 'field_email', 'field_cart', 'field_code'];

test('every chat order phrase exists in every language, keeps its slots and fits its button', () => {
  const slots = value => [...new Set(value.match(/\{[a-z]+\}/g) || [])].sort();
  for (const [language, table] of Object.entries(CHAT_ORDER_PHRASES)) {
    assert.deepEqual(Object.keys(table), Object.keys(CHAT_ORDER_PHRASES.en), language);
    for (const [key, value] of Object.entries(table)) assert.deepEqual(slots(value), slots(CHAT_ORDER_PHRASES.en[key]), `${language}.${key}`);
    for (const key of BUTTONS) assert.ok(table[key].length <= 20, `${language}.${key}: ${table[key]}`);
    for (const key of ROWS) assert.ok(table[key].length <= 24, `${language}.${key}: ${table[key]}`);
  }
});
