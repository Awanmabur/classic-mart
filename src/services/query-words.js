// Words people type and say when they shop: prices said the local way and
// everyday product words in local languages. Shared by the voice assistant
// and the search box so both understand the same things.

export function normalizeText(text) {
  return String(text || '').normalize('NFKC').toLowerCase().replace(/[’‘`]/g, "'").replace(/[“”«»"]/g, '')
    .replace(/[!?¿¡,;:]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
}

// Prices are said in many ways: "under 500k", "chini ya elfu 50", "moins de 20 000".
export function parseBudget(text) {
  const match = text.match(/\b(?:under|below|less than|max(?:imum)?|up to|not more than|within|chini ya|isiyozidi|moins de|max|maximum|jusqu'à|أقل من|حتى|wansi wa|munsi ya)\s*(?:ugx|kes|tzs|rwf|usd|shs?\.?|shillings?)?\s*(elfu\s+)?([\d][\d,. ]*)\s*(k|m|thousand|million|elfu|milioni|mille|millions?|ألف|مليون)?\b/i);
  if (!match) return { maxPrice: null, rest: text };
  let amount = Number(match[2].replace(/[ ,]/g, '').replace(/\.(?=\d{3}\b)/g, ''));
  const unit = (match[3] || (match[1] ? 'elfu' : '')).toLowerCase();
  if (['k', 'thousand', 'elfu', 'mille', 'ألف'].includes(unit)) amount *= 1000;
  if (['m', 'million', 'millions', 'milioni', 'مليون'].includes(unit)) amount *= 1_000_000;
  return { maxPrice: Number.isFinite(amount) && amount > 0 ? amount : null, rest: text.replace(match[0], ' ').replace(/\s+/g, ' ').trim() };
}

// Everyday product words in local languages, so common searches work even
// without an AI provider. The model handles everything else.
const GLOSSARY = new Map(Object.entries({
  simu: 'phone', essimu: 'phone', telefoni: 'phone', téléphone: 'phone', telephone: 'phone', هاتف: 'phone', جوال: 'phone',
  viatu: 'shoes', engatto: 'shoes', inkweto: 'shoes', chaussures: 'shoes', حذاء: 'shoes', أحذية: 'shoes',
  nguo: 'clothes', engoye: 'clothes', imyenda: 'clothes', vêtements: 'clothes', ملابس: 'clothes',
  gauni: 'dress', ekiteeteeyi: 'dress', robe: 'dress', فستان: 'dress',
  shati: 'shirt', essaati: 'shirt', ishati: 'shirt', chemise: 'shirt', قميص: 'shirt',
  begi: 'bag', mkoba: 'bag', ensawo: 'bag', sac: 'bag', حقيبة: 'bag',
  saa: 'watch', essaawa: 'watch', isaha: 'watch', montre: 'watch', ساعة: 'watch',
  kompyuta: 'laptop', kompyuta_mpakato: 'laptop', ordinateur: 'laptop', حاسوب: 'laptop',
  televisheni: 'tv', tivi: 'tv', ttivi: 'tv', télévision: 'tv', تلفزيون: 'tv',
  mchele: 'rice', omuceere: 'rice', umuceri: 'rice', riz: 'rice', أرز: 'rice',
  sukari: 'sugar', sukaali: 'sugar', isukari: 'sugar', sucre: 'sugar', سكر: 'sugar',
  chakula: 'food', emmere: 'food', ibiryo: 'food', nourriture: 'food', طعام: 'food',
  vitabu: 'books', kitabu: 'book', ekitabo: 'book', igitabo: 'book', livre: 'book', كتاب: 'book',
  manukato: 'perfume', parfum: 'perfume', عطر: 'perfume',
  vipodozi: 'beauty', beauté: 'beauty', تجميل: 'beauty',
  samani: 'furniture', meubles: 'furniture', أثاث: 'furniture',
  jiko: 'cooker', cuisinière: 'cooker', فرن: 'oven',
  friji: 'fridge', réfrigérateur: 'fridge', ثلاجة: 'fridge',
  vifaa: 'accessories', accessoires: 'accessories', إكسسوارات: 'accessories',
  nyeusi: 'black', eddugavu: 'black', noir: 'black', noire: 'black', أسود: 'black',
  nyeupe: 'white', enjeru: 'white', blanc: 'white', blanche: 'white', أبيض: 'white',
  nyekundu: 'red', emmyufu: 'red', rouge: 'red', أحمر: 'red',
  bluu: 'blue', bleu: 'blue', أزرق: 'blue',
  watoto: 'kids', abaana: 'kids', enfants: 'kids', أطفال: 'kids',
  wanawake: 'women', abakazi: 'women', femmes: 'women', نساء: 'women',
  wanaume: 'men', abasajja: 'men', hommes: 'men', رجال: 'men',
  // Home, food and everyday goods people search for most.
  sabuni: 'soap', ssabbuuni: 'soap', isabune: 'soap', savon: 'soap', صابون: 'soap',
  chumvi: 'salt', omunnyo: 'salt', umunyu: 'salt', sel: 'salt', ملح: 'salt',
  maziwa: 'milk', amata: 'milk', lait: 'milk', حليب: 'milk',
  mkate: 'bread', omugaati: 'bread', umugati: 'bread', خبز: 'bread',
  unga: 'flour', farine: 'flour', دقيق: 'flour',
  mafuta: 'oil', huile: 'oil', زيت: 'oil',
  chai: 'tea', thé: 'tea', شاي: 'tea',
  kahawa: 'coffee', café: 'coffee', قهوة: 'coffee',
  kitanda: 'bed', ekitanda: 'bed', igitanda: 'bed', سرير: 'bed',
  godoro: 'mattress', matelas: 'mattress', مرتبة: 'mattress',
  meza: 'table', emmeeza: 'table', ameza: 'table', طاولة: 'table',
  kiti: 'chair', entebe: 'chair', intebe: 'chair', chaise: 'chair', كرسي: 'chair',
  blanketi: 'blanket', bulangiti: 'blanket', ikiringiti: 'blanket', couverture: 'blanket', بطانية: 'blanket',
  kikombe: 'cup', ekikopo: 'cup', tasse: 'cup', كوب: 'cup',
  sahani: 'plate', assiette: 'plate', صحن: 'plate',
  sufuria: 'saucepan', قدر: 'saucepan',
  chaja: 'charger', chargeur: 'charger', شاحن: 'charger',
  betri: 'battery', batterie: 'battery', بطارية: 'battery',
  pasi: 'iron', 'fer à repasser': 'iron', مكواة: 'iron',
  redio: 'radio', leediyo: 'radio', راديو: 'radio',
  spika: 'speaker', 'haut-parleur': 'speaker', سماعة: 'speaker',
  vipokea: 'headphones', casque: 'headphones', écouteurs: 'earphones', سماعات: 'headphones',
  kofia: 'hat', chapeau: 'hat', قبعة: 'hat',
  soksi: 'socks', chaussettes: 'socks', جوارب: 'socks',
  suruali: 'trousers', pantalon: 'trousers', بنطلون: 'trousers',
  sketi: 'skirt', jupe: 'skirt', تنورة: 'skirt',
  mkanda: 'belt', ceinture: 'belt', حزام: 'belt',
  miwani: 'glasses', lunettes: 'glasses', نظارات: 'glasses',
  pete: 'ring', bague: 'ring', خاتم: 'ring',
  mkufu: 'necklace', collier: 'necklace', قلادة: 'necklace',
  hereni: 'earrings', 'boucles d\'oreilles': 'earrings', أقراط: 'earrings',
  mtoto: 'baby', omwana: 'baby', bébé: 'baby', رضيع: 'baby',
  michezo: 'sports', sport: 'sports', رياضة: 'sports',
  vinyago: 'toys', jouets: 'toys', ألعاب: 'toys',
}));
const GLOSSARY_PHRASES = [...GLOSSARY.keys()].filter(word => word.includes(' '));

// Swaps whole phrases such as "fer à repasser" before single words.
export function translatePhrases(text) {
  let value = ` ${text} `;
  for (const phrase of GLOSSARY_PHRASES) value = value.split(` ${phrase} `).join(` ${GLOSSARY.get(phrase)} `);
  return value.trim();
}

export function glossaryWord(word) {
  return GLOSSARY.get(word) || null;
}

export function glossaryWords() {
  return [...GLOSSARY.keys()].filter(word => !word.includes(' '));
}

export function translateQuery(query) {
  return translatePhrases(String(query || '')).split(/\s+/).map(word => GLOSSARY.get(word) || word).join(' ').trim();
}

// A price range typed or said the local way, in the shopper's own currency:
// "under 50k", "50,000/= to 80,000/=", "between 20k and 50k", "over 1m",
// "chini ya elfu 50", "laki 2", "emitwalo 5", "moins de 20 000", "أقل من 5000".
const NUMBER_WORDS = '(elfu|laki|milioni|omutwalo|emitwalo|akakadde|obukadde)';
const AMOUNT = `(?:ugx|kes|tzs|rwf|frw|usd|shs?\\.?|shillings?)?\\s*(?:${NUMBER_WORDS}\\s+)?(\\d[\\d,.]*(?: \\d{3})*)\\s*(k|m|thousand|million|millions|elfu|milioni|mille|ألف|مليون)?(?:\\s*\\/=|\\s+(?:ugx|kes|tzs|rwf|frw|shs?|shillings?|bob|francs?))?`;
const START = '(?:^|\\s)';
const END = '(?=\\s|$)';
const MAX_WORDS = "under|below|less than|cheaper than|max(?:imum)?|up to|not more than|no more than|within|budget(?: of)?|chini ya|isiyozidi|si zaidi ya|bajeti ya|moins de|pas plus de|jusqu'à|jusqu'a|أقل من|حتى|wansi wa|munsi ya|munsi y'";
const MIN_WORDS = "over|above|more than|at least|from|starting at|zaidi ya|kuanzia|juu ya|plus de|au moins|à partir de|a partir de|dès|أكثر من|فوق|waggulu wa|hejuru ya";
const PRICE_PATTERNS = [
  ['range', new RegExp(`${START}(?:between|kati ya|entre|بين|wakati wa)\\s+${AMOUNT}\\s*(?:and|to|-|–|na|et|و|ne)\\s*${AMOUNT}${END}`, 'u')],
  ['range', new RegExp(`${START}${AMOUNT}\\s*(?:-|–|to|hadi|mpaka|à)\\s*${AMOUNT}${END}`, 'u')],
  ['max', new RegExp(`${START}(?:${MAX_WORDS})\\s*${AMOUNT}${END}`, 'u')],
  ['min', new RegExp(`${START}(?:${MIN_WORDS})\\s*${AMOUNT}${END}`, 'u')],
];
const MULTIPLIERS = {
  k: 1e3, thousand: 1e3, elfu: 1e3, mille: 1e3, ألف: 1e3, laki: 1e5, omutwalo: 1e4, emitwalo: 1e4,
  m: 1e6, million: 1e6, millions: 1e6, milioni: 1e6, مليون: 1e6, akakadde: 1e6, obukadde: 1e6,
};

function amountFrom(word, digits, unit) {
  let amount = Number(String(digits).replace(/[ ,]/g, '').replace(/\.(?=\d{3}(?:\D|$))/g, ''));
  if (!Number.isFinite(amount)) return null;
  // "elfu 50" and "50 elfu" mean the same; "laki 2" is 200,000.
  amount *= (MULTIPLIERS[word] || 1) * (MULTIPLIERS[unit] || 1);
  return amount > 0 && amount < 1e12 ? amount : null;
}

export function parsePriceRange(text) {
  let rest = ` ${String(text || '')} `;
  let minPrice = null;
  let maxPrice = null;
  for (const [kind, pattern] of PRICE_PATTERNS) {
    const match = rest.match(pattern);
    if (!match) continue;
    const first = amountFrom(match[1], match[2], match[3]);
    if (kind === 'range') {
      const second = amountFrom(match[4], match[5], match[6]);
      // A bare "2-3" is a count or a size, not a price: one side needs a unit or a real amount.
      const priced = match[1] || match[3] || match[4] || match[6] || Math.max(first || 0, second || 0) >= 1000;
      if (!first || !second || !priced || minPrice !== null || maxPrice !== null) continue;
      // "20-50k" means 20k to 50k.
      const low = !match[1] && !match[3] && (match[4] || match[6]) ? amountFrom(match[4], match[2], match[6]) : first;
      [minPrice, maxPrice] = low <= second ? [low, second] : [second, low];
    } else if (kind === 'max' && first && maxPrice === null) {
      maxPrice = first;
    } else if (kind === 'min' && first && minPrice === null) {
      minPrice = first;
    } else {
      continue;
    }
    rest = rest.replace(match[0], ' ');
  }
  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) [minPrice, maxPrice] = [maxPrice, minPrice];
  return { minPrice, maxPrice, rest: rest.replace(/\s+/g, ' ').trim() };
}

// "cheap shoes", "simu bei nafuu", "pas cher": show the lowest prices first.
const CHEAP = /(?:^|\s)(?:cheap(?:est)?|affordable|low(?:est)? price|bei nafuu|bei rahisi|nafuu|pas cher|bon marché|moins cher|رخيص|أرخص|bihendutse)(?=\s|$)/gu;

export function parseCheap(text) {
  const value = String(text || '');
  const cheap = CHEAP.test(value);
  CHEAP.lastIndex = 0;
  return { cheap, rest: cheap ? value.replace(CHEAP, ' ').replace(/\s+/g, ' ').trim() : value };
}
