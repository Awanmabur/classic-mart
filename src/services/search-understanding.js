import { Brand, Category, Product } from '../models/index.js';
import { glossaryWord, glossaryWords, normalizeText, parseCheap, parsePriceRange, translatePhrases } from './query-words.js';

// Search that understands people. Before the catalogue is searched, what the
// shopper typed is read the way a shop assistant would read it:
//   - prices said the local way become a price range ("shoes under 50k"),
//   - "cheap" asks for the lowest prices first,
//   - everyday words in Swahili, Luganda, Kinyarwanda, French and Arabic
//     become the English words sellers use in their listings,
//   - a spelling mistake is fixed against words that really appear in the
//     catalogue ("iphnoe" finds "iphone"), and never against made-up words.
// Nothing here calls an AI provider, so it is fast and always available.

const VOCABULARY_TTL_MS = 10 * 60_000;
const VOCABULARY_PRODUCTS = 4000;
const vocabularyCache = new Map();

// Small words that carry no product meaning in the languages we support.
const LINKING_WORDS = new Set([
  'a', 'an', 'the', 'for', 'with', 'and', 'of', 'in', 'some', 'any', 'please', 'me', 'show', 'find', 'i', 'want', 'need',
  'ya', 'vya', 'za', 'la', 'cha', 'wa', 'kwa', 'na', 'za', 'nataka', 'natafuta', 'tafuta', 'nipe',
  'eza', 'ez', 'ku', 'mu', 'ne', 'njagala', 'noonya',
  'pour', 'avec', 'de', 'des', 'du', 'le', 'la', 'les', 'un', 'une', 'je', 'veux', 'cherche',
  'من', 'في', 'مع', 'أريد',
]);

// Common English variants, so a listing called "smartphone" is found by "phone".
const SYNONYMS = new Map([
  ['phone', ['smartphone', 'mobile']], ['phones', ['smartphone', 'mobile']], ['mobile', ['phone', 'smartphone']],
  ['cellphone', ['phone', 'smartphone']], ['tv', ['television']], ['television', ['tv']], ['telly', ['tv', 'television']],
  ['sneakers', ['shoes']], ['trainers', ['sneakers', 'shoes']], ['shoes', ['sneakers']],
  ['fridge', ['refrigerator']], ['refrigerator', ['fridge']], ['laptop', ['notebook']], ['notebook', ['laptop']],
  ['trousers', ['pants']], ['pants', ['trousers']], ['earphones', ['earbuds', 'headphones']], ['headphones', ['earphones']],
  ['cooker', ['stove']], ['stove', ['cooker']], ['handbag', ['bag']], ['bag', ['handbag']],
]);

function plainWord(value) {
  return String(value || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

function wordsOf(value) {
  return plainWord(value).split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 2 && word.length <= 24);
}

// Optimal string alignment distance: a swapped pair ("iphnoe") counts as one.
export function editDistance(a, b, limit = 2) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const rows = [Array.from({ length: b.length + 1 }, (_, index) => index)];
  for (let i = 1; i <= a.length; i += 1) {
    rows[i] = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, rows[i - 2][j - 2] + 1);
      rows[i][j] = value;
      best = Math.min(best, value);
    }
    if (best > limit) return limit + 1;
  }
  return rows[a.length][b.length];
}

function allowedDistance(word) {
  if (word.length < 4) return 0;
  return word.length < 7 ? 1 : 2;
}

// The closest known word, or null when nothing is close enough. Ties go to
// the word that appears most often in the catalogue.
function closestWord(word, vocabulary, most = 2) {
  const limit = Math.min(most, allowedDistance(word));
  if (!limit || /\d/.test(word)) return null;
  let best = null;
  for (const [candidate, count] of vocabulary) {
    if (candidate.length < 3 || Math.abs(candidate.length - word.length) > limit) continue;
    const distance = editDistance(word, candidate, limit);
    if (distance > limit) continue;
    // Two changes are allowed only when the first letter is right.
    if (distance === 2 && candidate[0] !== word[0]) continue;
    if (!best || distance < best.distance || (distance === best.distance && count > best.count)) best = { word: candidate, distance, count };
  }
  return best?.word || null;
}

export async function searchVocabulary(country) {
  const code = country?.code || '';
  const cached = vocabularyCache.get(code);
  if (cached && cached.expiresAt > Date.now()) return cached.promise;
  const promise = (async () => {
    const [products, categories, brands] = await Promise.all([
      Product.find({ status: 'published', countries: code }).select('title tags').sort({ publishedAt: -1, _id: -1 }).limit(VOCABULARY_PRODUCTS).lean(),
      Category.find({ active: true }).select('name').limit(2000).lean(),
      Brand.find({ status: 'approved' }).select('name').limit(5000).lean(),
    ]);
    const counts = new Map();
    const add = text => { for (const word of wordsOf(text)) counts.set(word, (counts.get(word) || 0) + 1); };
    for (const product of products) { add(product.title); for (const tag of product.tags || []) add(tag); }
    for (const row of [...categories, ...brands]) add(row.name);
    return counts;
  })();
  vocabularyCache.set(code, { promise, expiresAt: Date.now() + VOCABULARY_TTL_MS });
  promise.catch(() => vocabularyCache.delete(code));
  return promise;
}

export function clearSearchVocabulary() {
  vocabularyCache.clear();
}

const LOCAL_WORDS = new Map(glossaryWords().map(word => [plainWord(word), word]));
const LOCAL_WORD_COUNTS = new Map([...LOCAL_WORDS.keys()].map(word => [word, 1]));

// Reads a search the way people type it. `vocabulary` maps catalogue words to
// how often they appear; without it, spelling is left as typed.
export function understandQuery(raw, vocabulary = new Map()) {
  const original = String(raw || '').trim().slice(0, 120);
  const normalized = normalizeText(original);
  const price = parsePriceRange(normalized);
  const cheap = parseCheap(price.rest);
  // Phrases such as "fer à repasser" first, then punctuation other than
  // apostrophes and hyphens is dropped.
  const wordsLeft = translatePhrases(cheap.rest).replace(/[^\p{L}\p{N}\p{M}\s'-]+/gu, ' ');
  const changes = [];
  const tokens = [];
  const typed = wordsLeft.split(/\s+/).filter(Boolean).slice(0, 10);
  for (let index = 0; index < typed.length; index += 1) {
    const word = typed[index];
    const next = typed[index + 1];
    // "smart phone" and "i phone" are often one word in listings.
    if (next && vocabulary.has(plainWord(word + next)) && !vocabulary.has(plainWord(word))) {
      tokens.push(plainWord(word + next));
      changes.push({ from: `${word} ${next}`, to: plainWord(word + next), kind: 'joined' });
      index += 1;
      continue;
    }
    const local = glossaryWord(word);
    if (local) {
      tokens.push(local);
      changes.push({ from: word, to: local, kind: 'translated' });
      continue;
    }
    const plain = plainWord(word);
    if (LINKING_WORDS.has(word) || LINKING_WORDS.has(plain)) continue;
    if (!vocabulary.size || vocabulary.has(plain) || /\d/.test(plain) || !/^[\p{L}\p{N}'-]+$/u.test(word)) {
      tokens.push(plain);
      continue;
    }
    const guess = closestWord(plain, vocabulary);
    if (guess && guess !== plain) {
      tokens.push(guess);
      changes.push({ from: word, to: guess, kind: 'corrected' });
      continue;
    }
    // A misspelt local word ("viatuu") is still a local word. Only one
    // letter may differ, so English words are not mistaken for local ones.
    const localGuess = plain.length >= 5 ? closestWord(plain, LOCAL_WORD_COUNTS, 1) : null;
    if (localGuess) {
      const english = glossaryWord(LOCAL_WORDS.get(localGuess));
      tokens.push(english);
      changes.push({ from: word, to: english, kind: 'translated' });
      continue;
    }
    tokens.push(plain);
  }
  const query = tokens.join(' ').trim();
  const searchWords = new Set(tokens.flatMap(token => token.split(' ')).filter(Boolean));
  for (const token of [...searchWords]) for (const synonym of SYNONYMS.get(token) || []) searchWords.add(synonym);
  // The shopper's own words with the price taken out, for "show all prices".
  const withoutPrice = (price.minPrice !== null || price.maxPrice !== null) ? price.rest : '';
  return {
    original,
    query,
    searchText: [...searchWords].slice(0, 16).join(' '),
    minPrice: price.minPrice,
    maxPrice: price.maxPrice,
    cheap: cheap.cheap,
    changes,
    withoutPrice,
  };
}

// The summary shown above results, only when the search was read differently
// from how it was typed.
export function understoodSummary(understood, currency) {
  if (!understood) return null;
  const { changes, minPrice, maxPrice, cheap, query, withoutPrice, original } = understood;
  const changed = changes.length > 0 || minPrice !== null || maxPrice !== null || cheap;
  if (!changed) return null;
  return {
    query,
    original,
    translated: changes.filter(change => change.kind === 'translated').map(({ from, to }) => ({ from, to })),
    corrected: changes.some(change => change.kind !== 'translated'),
    minPrice,
    maxPrice,
    currency,
    cheap,
    withoutPrice,
  };
}
