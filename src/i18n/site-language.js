import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The site's own words in each shopper language. The pages are written in
// English; the browser swaps visible text for the row in site-strings.txt.
export const SITE_LANGUAGES = Object.freeze([
  { code: 'en', name: 'English' },
  { code: 'sw', name: 'Kiswahili' },
  { code: 'lg', name: 'Luganda' },
  { code: 'fr', name: 'Français' },
  { code: 'ar', name: 'العربية', rtl: true },
]);
export const TRANSLATED_LANGUAGES = Object.freeze(SITE_LANGUAGES.filter(language => language.code !== 'en').map(language => language.code));

const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'site-strings.txt');
const SEPARATOR = ' | ';
let cache = null;

export function parseSiteStrings(text) {
  const lines = String(text).split(/\r?\n/);
  let columns = null;
  const dictionaries = {};
  const problems = [];
  const seen = new Set();
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const cells = line.split(SEPARATOR).map(cell => cell.trim());
    if (!columns) {
      columns = cells;
      for (const code of columns.slice(1)) dictionaries[code] = {};
      return;
    }
    if (cells.length !== columns.length) { problems.push(`line ${index + 1}: expected ${columns.length} columns, found ${cells.length}`); return; }
    const english = cells[0];
    if (seen.has(english)) { problems.push(`line ${index + 1}: "${english}" appears twice`); return; }
    seen.add(english);
    const placeholders = (english.match(/\{[a-z]+\}/g) || []).sort().join(',');
    columns.slice(1).forEach((code, column) => {
      const translated = cells[column + 1];
      if (!translated) return;
      const own = (translated.match(/\{[a-z]+\}/g) || []).sort().join(',');
      if (own !== placeholders) { problems.push(`line ${index + 1}: ${code} must keep ${placeholders || 'no placeholders'}`); return; }
      dictionaries[code][english] = translated;
    });
  });
  return { columns: columns || [], dictionaries, problems };
}

function load() {
  if (cache) return cache;
  const parsed = parseSiteStrings(fs.readFileSync(SOURCE, 'utf8'));
  const scripts = {};
  for (const code of TRANSLATED_LANGUAGES) {
    const entries = parsed.dictionaries[code] || {};
    // JSON inside a script: escape what could end the script element.
    const json = JSON.stringify(entries).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    const body = `(window.ClassicMartDictionaries=window.ClassicMartDictionaries||{})[${JSON.stringify(code)}]=${json};\n`;
    scripts[code] = { body, etag: `"${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`, count: Object.keys(entries).length };
  }
  cache = { ...parsed, scripts };
  return cache;
}

export function siteDictionary(code) {
  return load().dictionaries[code] || null;
}

export function siteDictionaryScript(code) {
  return TRANSLATED_LANGUAGES.includes(code) ? load().scripts[code] : null;
}

export function siteStringProblems() {
  return load().problems;
}

const NUMBER_PLACEHOLDERS = new Set(['n', 'qty', 'total', 'year']);
const compiledTemplates = new Map();
function templatesFor(code) {
  if (compiledTemplates.has(code)) return compiledTemplates.get(code);
  const rows = Object.entries(siteDictionary(code) || {}).filter(([english]) => /\{[a-z]+\}/.test(english)).map(([english, translated]) => ({
    names: [...english.matchAll(/\{([a-z]+)\}/g)].map(match => match[1]),
    regex: new RegExp(`^${english.split(/\{[a-z]+\}/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.+?)')}$`),
    translated,
    fixed: english.replace(/\{[a-z]+\}/g, '').length,
  })).sort((a, b) => b.fixed - a.fixed);
  compiledTemplates.set(code, rows);
  return rows;
}

/** The same lookup the browser makes, for messages the server sends (phone alerts). */
export function translateSiteText(code, text) {
  const value = String(text ?? '');
  const dictionary = siteDictionary(code);
  if (!dictionary) return value;
  const key = value.replace(/\s+/g, ' ').trim();
  if (dictionary[key]) return dictionary[key];
  for (const template of templatesFor(code)) {
    const match = template.regex.exec(key);
    if (!match) continue;
    const values = Object.fromEntries(template.names.map((name, index) => [name, match[index + 1]]));
    if (Object.entries(values).some(([name, filled]) => filled.length > 60 || (NUMBER_PLACEHOLDERS.has(name) && !/^\d[\d.,]*$/.test(filled)))) continue;
    return template.translated.replace(/\{([a-z]+)\}/g, (_, name) => dictionary[values[name]] || values[name] || '');
  }
  return value;
}
