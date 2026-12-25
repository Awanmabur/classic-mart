import test from 'node:test';
import assert from 'node:assert/strict';
import { replyReader, withoutContacts } from '../src/services/shop-agent.js';

function read(pieces) {
  const heard = [], headers = [];
  const reader = replyReader({ onHeader: header => headers.push(header), onText: piece => heard.push(piece) });
  for (const piece of pieces) reader.push(piece);
  return { ...reader.end(), heard: heard.join(''), headers };
}

test('a streamed reply is split into cards, words and next steps wherever the pieces break', () => {
  const whole = '[[sw|p2, p5]]\nHizi mbili zinafaa. Bei ni chini ya 50,000 < 60,000.\n<<Weka ya kwanza|Nionyeshe za bei nafuu>>';
  for (const size of [1, 2, 3, 7, 500]) {
    const pieces = whole.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'));
    const reply = read(pieces);
    assert.equal(reply.language, 'sw');
    assert.deepEqual(reply.refs, ['p2', 'p5']);
    assert.equal(reply.say, 'Hizi mbili zinafaa. Bei ni chini ya 50,000 < 60,000.');
    assert.ok(!/\[\[|<</.test(reply.heard), 'the marks are never shown');
    assert.deepEqual(reply.suggestions, ['Weka ya kwanza', 'Nionyeshe za bei nafuu']);
    assert.equal(reply.headers.length, 1);
  }
  assert.deepEqual(read(['[[en|]]Hello.']).refs, [], 'no products to show');
  const plain = read(['Just', ' words.']);
  assert.equal(plain.say, 'Just words.');
  assert.equal(plain.refs, null);
});

test('contact details are taken out before a message reaches the model; prices and order numbers stay', () => {
  assert.equal(withoutContacts('call 0772 123 456 or +256 772 123456, grace@example.com'), 'call [phone] or [phone], [email]');
  assert.equal(withoutContacts('card 4111 1111 1111 1111'), 'card [number]');
  for (const text of ['a phone under 1,500,000', 'shoes 50000 to 80000', 'where is ord_01HZX9ABC', 'size 42, 2 pieces', 'order ord-0123456789ab']) assert.equal(withoutContacts(text), text);
});
