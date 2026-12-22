import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCheap, parsePriceRange, translateQuery } from '../src/services/query-words.js';
import { editDistance, understandQuery, understoodSummary } from '../src/services/search-understanding.js';

const vocabulary = new Map(Object.entries({
  iphone: 5, samsung: 4, galaxy: 3, shoes: 9, sneakers: 2, leather: 3, bag: 4, handbag: 2, smartphone: 3,
  television: 2, nike: 2, phone: 3, dress: 2, laptop: 4, blender: 1, refrigerator: 1, paint: 1,
}));

test('prices typed the local way become a price range in the shopper currency', () => {
  const cases = [
    ['shoes under 50k', null, 50_000, 'shoes'],
    ['phones 50,000/= to 80,000/=', 50_000, 80_000, 'phones'],
    ['between 20k and 50k bags', 20_000, 50_000, 'bags'],
    ['tv over 1m', 1_000_000, null, 'tv'],
    ['simu chini ya elfu 50', null, 50_000, 'simu'],
    ['engatto wansi wa emitwalo 5', null, 50_000, 'engatto'],
    ['robe moins de 20 000', null, 20_000, 'robe'],
    ['هاتف أقل من 5000', null, 5000, 'هاتف'],
    ['20-50k dress', 20_000, 50_000, 'dress'],
    ['phones from 200k under 1.5m', 200_000, 1_500_000, 'phones'],
    ['kitenge 30000 - 45000', 30_000, 45_000, 'kitenge'],
    ['under 50k', null, 50_000, ''],
  ];
  for (const [text, minPrice, maxPrice, rest] of cases) {
    assert.deepEqual(parsePriceRange(text), { minPrice, maxPrice, rest }, text);
  }
  // Sizes, counts and model numbers are not prices.
  for (const text of ['size 2-3 shoes', 'iphone 13', 'viatu laki 2', 'galaxy s21']) {
    const parsed = parsePriceRange(text);
    assert.equal(parsed.minPrice, null, text);
    assert.equal(parsed.maxPrice, null, text);
    assert.equal(parsed.rest, text);
  }
});

test('"cheap" in several languages asks for the lowest prices first', () => {
  assert.deepEqual(parseCheap('cheap phones'), { cheap: true, rest: 'phones' });
  assert.deepEqual(parseCheap('simu bei nafuu'), { cheap: true, rest: 'simu' });
  assert.deepEqual(parseCheap('robe pas cher'), { cheap: true, rest: 'robe' });
  assert.deepEqual(parseCheap('leather bag'), { cheap: false, rest: 'leather bag' });
});

test('local words and phrases become the words sellers use', () => {
  assert.equal(translateQuery('sabuni'), 'soap');
  assert.equal(translateQuery('ekitanda'), 'bed');
  assert.equal(translateQuery('fer à repasser'), 'iron');
  assert.equal(translateQuery('viatu nyeusi'), 'shoes black');
});

test('spelling mistakes are fixed only against words that are really in the catalogue', () => {
  assert.equal(editDistance('iphnoe', 'iphone'), 1);
  assert.equal(editDistance('refridgerator', 'refrigerator'), 1);
  const read = text => understandQuery(text, vocabulary);

  const typo = read('iphnoe 13');
  assert.equal(typo.query, 'iphone 13');
  assert.deepEqual(typo.changes, [{ from: 'iphnoe', to: 'iphone', kind: 'corrected' }]);

  const priced = read('samsnug galaxy under 1.5m');
  assert.equal(priced.query, 'samsung galaxy');
  assert.equal(priced.maxPrice, 1_500_000);
  assert.equal(priced.withoutPrice, 'samsnug galaxy');

  assert.equal(read('sneekers').query, 'sneakers');
  assert.equal(read('blendre').query, 'blender');
  assert.equal(read('smart phone').query, 'smartphone');
  // Known words, short words and model numbers are left alone.
  assert.deepEqual(read('nike shoes!').changes, []);
  assert.equal(read('paint').query, 'paint');
  assert.equal(read('a54').query, 'a54');
  // Without a catalogue vocabulary (an exact search) nothing is corrected.
  assert.equal(understandQuery('iphnoe', new Map()).query, 'iphnoe');
});

test('misspelt local words are still understood, and synonyms widen the search', () => {
  const local = understandQuery('viatuu nyeusi chini ya elfu 50', vocabulary);
  assert.equal(local.query, 'shoes black');
  assert.equal(local.maxPrice, 50_000);
  assert.deepEqual(local.changes.map(change => change.kind), ['translated', 'translated']);
  assert.match(local.searchText, /\bsneakers\b/);

  const french = understandQuery('vetements pour enfants', vocabulary);
  assert.equal(french.query, 'clothes kids');

  const arabic = understandQuery('هاتف أقل من 5000', vocabulary);
  assert.equal(arabic.query, 'phone');
  assert.equal(arabic.maxPrice, 5000);
  assert.match(arabic.searchText, /smartphone/);
});

test('the summary appears only when the search was read differently from how it was typed', () => {
  assert.equal(understoodSummary(understandQuery('nike shoes', vocabulary), 'UGX'), null);
  assert.equal(understoodSummary(null, 'UGX'), null);
  const summary = understoodSummary(understandQuery('cheap viatu chini ya elfu 50', vocabulary), 'UGX');
  assert.deepEqual(summary, {
    query: 'shoes',
    original: 'cheap viatu chini ya elfu 50',
    translated: [{ from: 'viatu', to: 'shoes' }],
    corrected: false,
    minPrice: null,
    maxPrice: 50_000,
    currency: 'UGX',
    cheap: true,
    withoutPrice: 'cheap viatu',
  });
});
