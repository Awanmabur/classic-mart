(() => {
  'use strict';
  // The whole site in the shopper's language. Pages are written in English;
  // this swaps menus, buttons, labels and messages for the chosen language
  // from a reviewed word list, and keeps doing so as pages change.
  if (window.ClassicMartLanguage) return;
  const LANGUAGES = Object.freeze({
    en: { name: 'English', short: 'EN' },
    sw: { name: 'Kiswahili', short: 'SW' },
    lg: { name: 'Luganda', short: 'LG' },
    fr: { name: 'Français', short: 'FR' },
    ar: { name: 'العربية', short: 'AR', rtl: true },
  });
  const STORAGE_KEY = 'classic-mart:site-language';
  const ASSISTANT_KEY = 'classic-mart:assistant-prefs:v1';
  const SKIP = 'script,style,noscript,textarea,code,pre,svg,[translate="no"],.notranslate,[contenteditable="true"],[data-no-translate]';
  // A field's own words (placeholder, label) are translated; what people type is not.
  const ATTRIBUTE_SKIP = SKIP.replace('textarea,', '');
  const ATTRIBUTES = ['placeholder', 'aria-label', 'title', 'alt'];
  const NUMBERS = new Set(['n', 'qty', 'total', 'year']);
  const TEXT = Symbol('cm-original-text');
  const ATTRS = Symbol('cm-original-attributes');
  const html = document.documentElement;
  const script = document.currentScript;
  const dictionaryUrl = code => (script?.dataset.dictionary || '/i18n/{code}.js').replace('{code}', code);

  function storedChoice() {
    try { return localStorage.getItem(STORAGE_KEY) || ''; } catch { return ''; }
  }
  function firstLanguage() {
    const saved = storedChoice();
    if (LANGUAGES[saved]) return saved;
    // A first visit follows the browser's own language when we have it.
    for (const tag of navigator.languages || [navigator.language]) {
      const code = String(tag || '').slice(0, 2).toLowerCase();
      if (code === 'en') return 'en';
      if (LANGUAGES[code]) return code;
    }
    return 'en';
  }

  let current = firstLanguage();
  let dictionary = null;
  let patterns = [];
  let observer = null;
  const loaded = new Map();

  const normalise = text => String(text || '').replace(/\s+/g, ' ').trim();
  function compile(entries) {
    const exact = Object.create(null), templates = [];
    for (const [english, translated] of Object.entries(entries || {})) {
      if (typeof translated !== 'string' || !translated) continue;
      if (/\{[a-z]+\}/.test(english)) {
        const names = [...english.matchAll(/\{([a-z]+)\}/g)].map(match => match[1]);
        const source = english.split(/\{[a-z]+\}/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.+?)');
        templates.push({ regex: new RegExp(`^${source}$`), names, translated, fixed: english.replace(/\{[a-z]+\}/g, '').length });
      } else exact[english] = translated;
    }
    // The most specific wording wins: "... email {email} and alert this phone." before "... email {email}."
    templates.sort((a, b) => b.fixed - a.fixed);
    return { exact, templates };
  }
  function lookup(text) {
    const key = normalise(text);
    if (!key || !dictionary) return null;
    if (dictionary[key]) return dictionary[key];
    for (const pattern of patterns) {
      const match = pattern.regex.exec(key);
      if (!match) continue;
      const values = Object.fromEntries(pattern.names.map((name, index) => [name, match[index + 1]]));
      // Filled-in words are short (a name, a number); long text is a sentence of its own.
      if (Object.entries(values).some(([name, value]) => value.length > 60 || (NUMBERS.has(name) && !/^\d[\d.,]*$/.test(value)))) continue;
      // A filled-in word may itself be known, such as a category name.
      return pattern.translated.replace(/\{([a-z]+)\}/g, (_, name) => dictionary[values[name]] || values[name] || '');
    }
    return null;
  }

  function translateTextNode(node) {
    const parent = node.parentElement;
    if (!parent || parent.closest(SKIP)) return;
    const value = node.nodeValue;
    if (!value || !/[A-Za-z]/.test(value)) return;
    const saved = node[TEXT];
    // Page code changed the text since we translated it: that is the new English.
    if (saved && value !== saved.shown) node[TEXT] = null;
    const english = node[TEXT]?.english ?? value;
    const translated = lookup(english);
    if (!translated) return;
    const next = english.match(/^\s*/)[0] + translated + english.match(/\s*$/)[0];
    node[TEXT] = { english, shown: next };
    if (next !== value) node.nodeValue = next;
  }
  function translateAttributes(element) {
    if (element.closest(ATTRIBUTE_SKIP) || element.parentElement?.closest('textarea')) return;
    const names = element.matches('input[type="button"],input[type="submit"],input[type="reset"]') ? [...ATTRIBUTES, 'value'] : ATTRIBUTES;
    for (const name of names) {
      const value = element.getAttribute(name);
      if (!value || !/[A-Za-z]/.test(value)) continue;
      const store = element[ATTRS] || (element[ATTRS] = {});
      if (store[name] && value !== store[name].shown) delete store[name];
      const english = store[name]?.english ?? value;
      const translated = lookup(english);
      if (!translated) continue;
      store[name] = { english, shown: translated };
      if (translated !== value) element.setAttribute(name, translated);
    }
  }
  function translateTree(root) {
    if (!dictionary || !root) return;
    if (root.nodeType === Node.TEXT_NODE) { translateTextNode(root); return; }
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    translateAttributes(root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType === Node.TEXT_NODE) translateTextNode(node);
      else translateAttributes(node);
    }
  }

  function watch() {
    if (observer || !document.body) return;
    observer = new MutationObserver(records => {
      if (!dictionary) return;
      for (const record of records) {
        if (record.type === 'characterData') translateTextNode(record.target);
        else if (record.type === 'attributes') translateAttributes(record.target);
        else record.addedNodes.forEach(translateTree);
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRIBUTES, 'value'] });
  }

  function restoreEnglish() {
    if (!document.body) return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType === Node.TEXT_NODE) {
        const saved = node[TEXT];
        if (saved && node.nodeValue === saved.shown) node.nodeValue = saved.english;
        node[TEXT] = null;
      } else if (node[ATTRS]) {
        for (const [name, saved] of Object.entries(node[ATTRS])) if (node.getAttribute(name) === saved.shown) node.setAttribute(name, saved.english);
        node[ATTRS] = null;
      }
    }
    if (html.dataset.englishTitle) document.title = html.dataset.englishTitle;
  }

  function loadDictionary(code) {
    if (loaded.has(code)) return loaded.get(code);
    const task = new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = dictionaryUrl(code);
      tag.async = true;
      tag.onload = () => {
        const entries = window.ClassicMartDictionaries?.[code];
        if (entries) resolve(entries); else reject(new Error('Language not available'));
      };
      tag.onerror = () => reject(new Error('Language could not load'));
      (document.head || html).append(tag);
    });
    task.catch(() => loaded.delete(code));
    loaded.set(code, task);
    return task;
  }

  function markDocument(code) {
    html.lang = code;
    html.dir = LANGUAGES[code]?.rtl ? 'rtl' : 'ltr';
    html.dataset.siteLanguage = code;
    document.querySelectorAll('[data-site-language-code]').forEach(element => { element.textContent = LANGUAGES[code].short; });
    document.querySelectorAll('select[data-site-language-select]').forEach(select => { select.value = code; });
    document.querySelectorAll('button[data-site-language-choice]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.siteLanguageChoice === code)));
  }

  function reveal() { html.classList.remove('cm-lang-pending'); }

  async function apply(code) {
    markDocument(code);
    if (code === 'en') { dictionary = null; patterns = []; restoreEnglish(); reveal(); return; }
    // Hide the English words for the moment the list takes to arrive.
    html.classList.add('cm-lang-pending');
    const fallback = setTimeout(reveal, 1500);
    try {
      const entries = await loadDictionary(code);
      if (current !== code) return;
      restoreEnglish();
      const compiled = compile(entries);
      dictionary = compiled.exact;
      patterns = compiled.templates;
      const run = () => {
        markDocument(code);
        translateTree(document.body);
        if (!html.dataset.englishTitle) html.dataset.englishTitle = document.title;
        document.title = lookup(html.dataset.englishTitle) || html.dataset.englishTitle;
        watch();
        reveal();
      };
      if (document.body && document.readyState !== 'loading') run();
      else document.addEventListener('DOMContentLoaded', run, { once: true });
    } finally {
      clearTimeout(fallback);
      if (document.readyState !== 'loading') reveal();
    }
  }

  function syncAssistant(code) {
    // The voice assistant speaks the same language as the site.
    try {
      const prefs = JSON.parse(localStorage.getItem(ASSISTANT_KEY) || '{}') || {};
      if (prefs.language !== code) { prefs.language = code; localStorage.setItem(ASSISTANT_KEY, JSON.stringify(prefs)); }
    } catch { /* Storage may be off. */ }
  }

  async function set(code, { fromAssistant = false } = {}) {
    if (!LANGUAGES[code]) return false;
    const changed = code !== current;
    current = code;
    try { localStorage.setItem(STORAGE_KEY, code); } catch { /* The choice lasts for this page. */ }
    document.cookie = `cm_lang=${code}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
    if (!fromAssistant) {
      syncAssistant(code);
      window.ClassicMartAssistant?.useLanguage?.(code);
    }
    try { await apply(code); } catch { markDocument('en'); reveal(); return false; }
    if (changed) window.dispatchEvent(new CustomEvent('classicmart:languagechange', { detail: { language: code } }));
    return true;
  }

  window.ClassicMartLanguage = Object.freeze({
    get current() { return current; },
    languages: LANGUAGES,
    set,
    translate: text => (dictionary && lookup(text)) || text,
  });

  // Any button marked with data-site-language-choice switches the language.
  document.addEventListener('click', event => {
    const choice = event.target.closest?.('button[data-site-language-choice]');
    if (!choice) return;
    event.preventDefault();
    set(choice.dataset.siteLanguageChoice);
  });
  document.addEventListener('change', event => {
    if (event.target.matches?.('select[data-site-language-select]')) set(event.target.value);
  });

  if (current !== 'en') {
    syncAssistant(current);
    apply(current).catch(() => { markDocument('en'); reveal(); });
  } else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => markDocument('en'), { once: true });
  else markDocument('en');
})();
