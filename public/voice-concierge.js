(() => {
  'use strict';
  if (window.ClassicMartAssistant || !document.body) return;

  // Classic Assistant: a voice concierge on every page. It welcomes visitors,
  // listens and answers in their language, searches, opens products, fills the
  // cart, walks people through checkout and seller signup, and fills forms.
  // The microphone only starts after a tap, and an order is only placed after
  // the shopper says "yes" to the total that was read back to them.
  const STATE_KEY = 'classic-mart:assistant:v1';
  const PREFS_KEY = 'classic-mart:assistant-prefs:v1';
  const MODE_TTL_MS = 20 * 60_000;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const synth = window.speechSynthesis;
  const Utterance = window.SpeechSynthesisUtterance;

  const fallbackPhrases = {
    welcome: 'Hello and welcome to Classic Mart! I am Classic, your shopping assistant. Tell me what you need, in any language, and I will find it, add it to your cart and help you pay. No account needed.',
    tap_to_talk: 'Tap to talk', type_here: 'Or type here, in any language', listening: 'Listening…', thinking: 'One moment…',
    tap_continue: 'Tap anywhere to continue with Classic', voice_unsupported: 'This browser cannot hear speech. Type your request instead.',
    not_understood: 'Sorry, I did not catch that.', stop: 'Okay, I will be here when you need me.',
  };
  const languagesFallback = [
    { code: 'en', name: 'English', speech: 'en-US' }, { code: 'sw', name: 'Kiswahili', speech: 'sw-KE' },
    { code: 'lg', name: 'Luganda', speech: 'lg-UG' }, { code: 'rw', name: 'Ikinyarwanda', speech: 'rw-RW' },
    { code: 'fr', name: 'Français', speech: 'fr-FR' }, { code: 'ar', name: 'العربية', speech: 'ar-SA' },
  ];

  const read = (storage, key) => { try { return JSON.parse(storage.getItem(key) || 'null') || {}; } catch { return {}; } };
  const write = (storage, key, value) => { try { storage.setItem(key, JSON.stringify(value)); } catch { /* Storage is optional. */ } };
  const prefs = read(localStorage, PREFS_KEY);
  let memory = read(sessionStorage, STATE_KEY);
  if (memory.updatedAt && Date.now() - memory.updatedAt > MODE_TTL_MS) memory = {};
  const remember = patch => { memory = { ...memory, ...patch, updatedAt: Date.now() }; write(sessionStorage, STATE_KEY, memory); };

  let session = null, sessionTask = null;
  let phrases = { ...fallbackPhrases };
  let languages = languagesFallback;
  let language = prefs.language || guessLanguage();
  let results = Array.isArray(memory.results) ? memory.results.slice(0, 24) : [];
  let lastProductId = memory.lastProductId || '';
  let recognition = null, listening = false, busy = false, conversation = false, silentTurns = 0;
  let flow = null; // An active guided conversation, such as checkout.
  let activated = Boolean(navigator.userActivation?.hasBeenActive);

  function guessLanguage() {
    const tag = String(navigator.language || document.documentElement.lang || 'en').toLowerCase();
    const code = tag.split('-')[0];
    return ['en', 'sw', 'lg', 'rw', 'fr', 'ar'].includes(code) ? code : 'en';
  }
  const t = (key, values = {}) => String(phrases[key] || fallbackPhrases[key] || key).replace(/\{([a-z]+)\}/g, (_, name) => String(values[name] ?? ''));
  const speechTag = () => languages.find(row => row.code === language)?.speech || 'en-US';

  // ---------- Interface ----------
  const microphone = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></svg>';
  const closeIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const sendIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 12l16-8-6 16-2-7-8-1z"/></svg>';

  const launcher = document.createElement('button');
  launcher.type = 'button';
  launcher.className = 'cm-assistant-launcher';
  launcher.setAttribute('aria-label', 'Talk to Classic, your shopping assistant');
  launcher.setAttribute('aria-expanded', 'false');
  launcher.setAttribute('aria-controls', 'cmAssistantPanel');
  launcher.innerHTML = microphone;

  const welcome = document.createElement('section');
  welcome.className = 'cm-assistant-welcome';
  welcome.hidden = true;
  welcome.setAttribute('aria-label', 'Classic shopping assistant welcome');
  welcome.innerHTML = '<button type="button" class="cm-assistant-icon-button cm-assistant-welcome-close" aria-label="Close welcome">' + closeIcon + '</button>'
    + '<p class="cm-assistant-welcome-title">Hi, I am Classic 👋</p>'
    + '<p class="cm-assistant-welcome-text">Your shopping assistant. Talk to me in your language. I can find products, add them to your cart and help you pay. No account needed.</p>'
    + '<div class="cm-assistant-chips" role="group" aria-label="Choose your language"></div>';

  const panel = document.createElement('section');
  panel.className = 'cm-assistant-panel';
  panel.id = 'cmAssistantPanel';
  panel.hidden = true;
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', 'Classic shopping assistant');
  panel.innerHTML = '<header class="cm-assistant-head"><span class="cm-assistant-avatar" aria-hidden="true">C</span><div><strong>Classic</strong><span class="cm-assistant-status" role="status" aria-live="polite"></span></div>'
    + '<label class="cm-assistant-language"><span class="cm-assistant-sr">Assistant language</span><select class="cm-assistant-language-select"></select></label>'
    + '<button type="button" class="cm-assistant-icon-button cm-assistant-close" aria-label="Close assistant">' + closeIcon + '</button></header>'
    + '<div class="cm-assistant-log" aria-live="polite" aria-relevant="additions"></div>'
    + '<div class="cm-assistant-results" hidden></div>'
    + '<div class="cm-assistant-waves" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>'
    + '<form class="cm-assistant-form"><label class="cm-assistant-sr" for="cmAssistantInput">Message Classic</label><input id="cmAssistantInput" class="cm-assistant-input" type="text" autocomplete="off" maxlength="500" enterkeyhint="send"/>'
    + '<button type="button" class="cm-assistant-mic" aria-pressed="false" aria-label="Speak to Classic">' + microphone + '</button>'
    // A plain button keeps page selectors such as button[type="submit"] pointing at the page's own form;
    // Enter in the single text box still submits this form.
    + '<button type="button" class="cm-assistant-send" aria-label="Send message">' + sendIcon + '</button></form>'
    + '<p class="cm-assistant-note">The microphone starts only when you tap it. What you say is sent to Classic Mart to answer you.</p>';

  const resume = document.createElement('button');
  resume.type = 'button';
  resume.className = 'cm-assistant-resume';
  resume.hidden = true;

  // Marked as floating tools so they stay usable over the product preview and other dialogs.
  for (const element of [launcher, welcome, panel, resume]) element.setAttribute('data-floating-tool', '');
  document.body.append(launcher, welcome, panel, resume);
  const log = $('.cm-assistant-log', panel), status = $('.cm-assistant-status', panel), resultsBox = $('.cm-assistant-results', panel);
  const input = $('.cm-assistant-input', panel), micButton = $('.cm-assistant-mic', panel), select = $('.cm-assistant-language-select', panel);

  function renderLanguages() {
    select.replaceChildren(...languages.map(row => new Option(row.name, row.code, false, row.code === language)));
    $('.cm-assistant-chips', welcome).replaceChildren(...languages.map(row => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'cm-assistant-chip';
      chip.dataset.language = row.code;
      chip.lang = row.code;
      chip.textContent = row.name;
      return chip;
    }));
  }
  function renderStaticText() {
    input.placeholder = t('type_here');
    launcher.title = t('tap_to_talk');
    resume.textContent = t('tap_continue');
    panel.dir = language === 'ar' ? 'rtl' : 'ltr';
    panel.lang = language;
  }
  renderLanguages();

  function setStatus(state, text = '') {
    panel.dataset.state = state;
    launcher.dataset.state = state;
    status.textContent = text;
    micButton.setAttribute('aria-pressed', String(state === 'listening'));
  }
  function bubble(text, who) {
    if (!text) return;
    const row = document.createElement('p');
    row.className = 'cm-assistant-bubble ' + (who === 'user' ? 'is-user' : 'is-classic');
    row.textContent = text;
    log.append(row);
    while (log.childElementCount > 30) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
  }
  function money(value, currency) {
    try { return new Intl.NumberFormat(session?.country?.locale || undefined, { style: 'currency', currency: currency || session?.country?.currency || 'UGX', maximumFractionDigits: 0 }).format(value); }
    catch { return `${currency || ''} ${value}`; }
  }
  function renderResults() {
    resultsBox.hidden = !results.length;
    resultsBox.replaceChildren(...results.slice(0, 24).map((product, index) => {
      const card = document.createElement('article');
      card.className = 'cm-assistant-card';
      card.dataset.productId = product.id;
      const number = document.createElement('span');
      number.className = 'cm-assistant-card-number';
      number.textContent = String(index + 1);
      const image = document.createElement('img');
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.src = product.image && product.image.startsWith('/') ? product.image : '/assets/product-placeholder.svg';
      const name = document.createElement('a');
      name.className = 'cm-assistant-card-name';
      name.href = product.href;
      name.textContent = product.name;
      name.dataset.assistantOpen = String(index + 1);
      const price = document.createElement('span');
      price.className = 'cm-assistant-card-price';
      price.textContent = money(product.price, product.currency);
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'cm-assistant-card-add';
      add.dataset.assistantAdd = String(index + 1);
      add.textContent = '+ Cart';
      add.setAttribute('aria-label', `Add ${product.name} to cart`);
      card.append(number, image, name, price, add);
      return card;
    }));
  }
  renderResults();

  // ---------- Server ----------
  async function startSession() {
    if (session) return session;
    if (sessionTask) return sessionTask;
    sessionTask = fetch(`/api/v1/assistant/session?language=${encodeURIComponent(language)}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(async response => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.csrfToken) throw new Error(payload.error?.message || 'Classic is unavailable right now.');
        session = payload;
        if (Array.isArray(payload.languages) && payload.languages.length) languages = payload.languages;
        if (payload.phrases) { phrases = { ...fallbackPhrases, ...payload.phrases }; language = payload.language || language; }
        renderLanguages(); renderStaticText();
        return session;
      })
      .finally(() => { sessionTask = null; });
    return sessionTask;
  }
  async function post(path, body) {
    const ready = await startSession();
    const response = await fetch(path, {
      method: 'POST', credentials: 'same-origin',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': ready.csrfToken },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (response.status === 403 && !body.__retried) { session = null; return post(path, { ...body, __retried: true }); }
    if (!response.ok) throw Object.assign(new Error(payload.error?.message || 'Classic could not do that.'), { code: payload.error?.code || '' });
    return payload;
  }
  // The site's menus and pages follow the assistant's language where we have them.
  const shareWithSite = code => { if (['en', 'sw', 'lg', 'fr', 'ar'].includes(code)) window.ClassicMartLanguage?.set?.(code, { fromAssistant: true }); };
  async function useLanguage(code) {
    if (code === language || !languages.some(row => row.code === code)) return;
    language = code;
    prefs.language = code; write(localStorage, PREFS_KEY, prefs);
    session = null;
    select.value = code;
    renderStaticText();
    if (activated) startSession().catch(() => { /* Phrases fall back to English. */ });
  }
  async function setLanguage(code, { announce = false } = {}) {
    language = code;
    prefs.language = code; write(localStorage, PREFS_KEY, prefs);
    shareWithSite(code);
    session = null;
    try { await startSession(); } catch { /* Phrases fall back to English. */ }
    if (announce) await say(t('welcome_back') || t('welcome'));
  }

  // ---------- Speech ----------
  function voiceFor(tag) {
    const voices = synth?.getVoices?.() || [];
    const base = tag.split('-')[0];
    return voices.find(voice => voice.lang === tag) || voices.find(voice => voice.lang?.toLowerCase().startsWith(base));
  }
  function chunks(text) {
    const sentences = String(text).slice(0, 1400).match(/[^.!?؟。]+[.!?؟。]*\s*/g) || [];
    const out = [];
    for (const sentence of sentences) {
      const part = sentence.trim();
      if (!part) continue;
      if (out.length && (out.at(-1) + ' ' + part).length <= 180) out[out.length - 1] += ' ' + part;
      else out.push(part);
    }
    return out;
  }
  // Resolves when speech ends. Browsers refuse speech before the visitor's
  // first tap on a page; then the text stays visible with a tap-to-continue.
  function speak(text) {
    return new Promise(resolve => {
      // Never listen while speaking, or the microphone hears Classic itself.
      if (recognition) { const active = recognition; recognition = null; listening = false; active.onresult = active.onerror = active.onend = null; try { active.abort(); } catch { /* Stopped. */ } }
      if (!text || !synth || !Utterance || prefs.muted) { resolve('skipped'); return; }
      const parts = chunks(text);
      if (!parts.length) { resolve('skipped'); return; }
      try { synth.cancel(); } catch { /* Nothing to cancel. */ }
      const tag = speechTag(), voice = voiceFor(tag);
      let started = false, settled = false;
      const finish = outcome => { if (!settled) { settled = true; clearTimeout(watchdog); resolve(outcome); } };
      const watchdog = setTimeout(() => finish(started ? 'done' : 'silent'), 4000 + parts.join(' ').length * 90);
      parts.forEach((part, index) => {
        const utterance = new Utterance(part);
        utterance.lang = voice?.lang || tag;
        if (voice) utterance.voice = voice;
        utterance.rate = 1;
        utterance.onstart = () => { started = true; setStatus('speaking', ''); };
        utterance.onend = () => { if (index === parts.length - 1) finish('done'); };
        utterance.onerror = event => {
          if (event?.error === 'not-allowed') { finish('blocked'); return; }
          if (event?.error === 'interrupted' || event?.error === 'canceled') { finish('interrupted'); return; }
          if (index === parts.length - 1) finish('done');
        };
        synth.speak(utterance);
      });
    });
  }
  async function say(text, { listenAfter = true } = {}) {
    if (!text) return;
    bubble(text, 'classic');
    const outcome = await speak(text);
    if (outcome === 'blocked') { askForTap(); return; }
    setStatus('ready', '');
    if (listenAfter && conversation && !busy) listen();
  }
  function askForTap() {
    resume.hidden = false;
    const go = () => {
      resume.hidden = true;
      activated = true;
      document.removeEventListener('pointerdown', go, true);
      document.removeEventListener('keydown', go, true);
      conversation = true;
      openPanel();
      const last = $$('.cm-assistant-bubble.is-classic', log).at(-1)?.textContent || '';
      speak(last).then(() => { setStatus('ready', ''); if (conversation) listen(); });
    };
    document.addEventListener('pointerdown', go, true);
    document.addEventListener('keydown', go, true);
  }

  function stopListening() {
    const active = recognition; recognition = null; listening = false;
    if (active) { active.onresult = active.onerror = active.onend = null; try { active.abort(); } catch { /* Stopped. */ } }
    setStatus('ready', '');
  }
  function listen(tag = speechTag(), retried = false) {
    if (listening || busy) return;
    if (!Recognition || !window.isSecureContext) {
      setStatus('ready', t('voice_unsupported'));
      input.focus();
      return;
    }
    try { synth?.cancel(); } catch { /* Nothing to cancel. */ }
    const current = new Recognition();
    recognition = current;
    current.lang = tag;
    current.continuous = false;
    current.interimResults = true;
    current.maxAlternatives = 1;
    let finalText = '';
    current.onstart = () => { listening = true; setStatus('listening', t('listening')); };
    current.onresult = event => {
      let interim = '';
      for (let index = event.resultIndex || 0; index < event.results.length; index++) {
        const result = event.results[index];
        if (result.isFinal || result.isFinal === undefined) finalText += result[0]?.transcript || '';
        else interim += result[0]?.transcript || '';
      }
      input.value = (finalText || interim).trim();
      if (finalText.trim()) { const text = finalText.trim(); finalText = ''; stopListening(); input.value = ''; silentTurns = 0; handle(text); }
    };
    current.onerror = event => {
      if (recognition !== current) return;
      listening = false; recognition = null;
      if (event.error === 'language-not-supported' && !retried) {
        // Luganda and Kinyarwanda are not heard by every browser. Listen in
        // English, which many speakers mix in, and keep answering in their language.
        listen(language === 'sw' ? 'sw-TZ' : 'en-US', true);
        return;
      }
      if (event.error === 'no-speech') {
        silentTurns += 1;
        if (silentTurns >= 2) { conversation = false; setStatus('ready', t('tap_to_talk')); }
        else setStatus('ready', t('tap_to_talk'));
        return;
      }
      if (event.error === 'aborted') return;
      conversation = false;
      setStatus('ready', event.error === 'not-allowed' ? 'Allow the microphone for this site, or type below.' : t('voice_unsupported'));
    };
    current.onend = () => { if (recognition === current) { recognition = null; listening = false; setStatus('ready', ''); } };
    try { current.start(); } catch { recognition = null; listening = false; }
  }

  // ---------- Page helpers ----------
  function setField(element, value) {
    if (!element) return false;
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  const visible = element => Boolean(element && element.getClientRects().length && !element.closest('[hidden], [inert]'));
  function waitFor(test, timeout = 15000) {
    return new Promise(resolve => {
      const started = Date.now();
      const tick = () => { const value = test(); if (value) resolve(value); else if (Date.now() - started > timeout) resolve(null); else setTimeout(tick, 150); };
      tick();
    });
  }
  function currentProductId() {
    const preview = window.ClassicMartProductPreview?.current?.();
    if (preview) return preview;
    const match = location.pathname.match(/^\/products\/([^/]+)/);
    if (match && visible($('#productModal'))) return decodeURIComponent(match[1]);
    return '';
  }
  function resolveProduct(index) {
    if (index === -1 && results.length) return results.at(-1);
    if (Number.isInteger(index) && index > 0) return results[index - 1] || null;
    const id = currentProductId() || lastProductId;
    if (id) return results.find(row => row.id === id) || { id, name: $('#productModalTitle')?.textContent?.trim() || '', href: `/products/${encodeURIComponent(id)}` };
    return results.length === 1 ? results[0] : null;
  }
  function openProduct(product) {
    lastProductId = product.id; remember({ lastProductId });
    if (window.ClassicMartProductPreview?.open && $('#productModal')) { window.ClassicMartProductPreview.open(product.id, product.name); return; }
    location.assign(product.href);
  }
  async function addToCart(product, quantity = 1) {
    const source = $(`.cm-assistant-card[data-product-id="${CSS.escape(product.id)}"] .cm-assistant-card-add`, panel) || $('#productModal [data-add-to-cart], #productModal .add-to-cart') || launcher;
    if (window.ClassicMartCart?.add) { await window.ClassicMartCart.add({ id: product.id, variantId: product.variantId || '' }, quantity, { source }); return; }
    const token = (await fetch('/api/v1/cart', { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(r => r.json())).csrfToken;
    const response = await fetch('/api/v1/cart/items', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': token },
      body: JSON.stringify({ productId: product.id, ...(product.variantId ? { variantId: product.variantId } : {}), quantity }) });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error?.message || 'This item could not be added.');
  }
  function navigate(href, mode = '') {
    if (!href || !href.startsWith('/') || href.startsWith('//')) return;
    remember({ mode, modeStarted: mode ? Date.now() : 0, conversation });
    location.assign(href);
  }
  function readPage() {
    const modal = $('#productModal');
    if (visible(modal)) {
      const title = $('#productModalTitle', modal)?.textContent?.trim() || '';
      const price = $('.product-modal-price, [data-product-price], .price', modal)?.textContent?.trim() || '';
      const description = $('#productModalDescription', modal)?.textContent?.trim() || '';
      return [title, price, description.slice(0, 500)].filter(Boolean).join('. ');
    }
    const main = $('main') || document.body;
    const heading = $('h1', main)?.textContent?.trim() || document.title;
    const paragraph = $$('p', main).map(row => row.textContent.trim()).find(text => text.length > 40) || '';
    return [heading, paragraph.slice(0, 400)].filter(Boolean).join('. ');
  }

  // ---------- Guided flows ----------
  const spoken = {
    email(text) {
      return text.toLowerCase().replace(/\s+(at|et|kwa|ب)\s+/g, '@').replace(/\s+(dot|point|nukta|نقطة)\s+/g, '.')
        .replace(/\s+/g, '').replace(/[^a-z0-9@._+-]/g, '');
    },
    phone(text) {
      const words = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, sifuri: 0, moja: 1, mbili: 2, tatu: 3, nne: 4, tano: 5, sita: 6, saba: 7, nane: 8, tisa: 9 };
      return text.toLowerCase().split(/\s+/).map(word => words[word] ?? word).join('').replace(/[^\d+]/g, '');
    },
  };
  function choose(text, options) {
    const value = text.toLowerCase();
    return options.find(([, pattern]) => pattern.test(value))?.[0] || '';
  }
  const DELIVERY = [['express', /express|fast|haraka|rapide|سريع|mangu|vuba/], ['pickup', /pick ?up|collect|chukua|retrait|استلام|nzija|ndaza/], ['standard', /standard|normal|regular|kawaida|ordinaire|عادي|bulijjo|bisanzwe/]];
  const PAYMENT = [['mobile', /mobile|momo|mtn|airtel|m-?pesa|simu|pesa kwa simu|mobile money|محفظة/], ['cod', /cash|delivery|on arrival|pesa taslimu|wakati wa kupokea|livraison|esp[eè]ces|عند الاستلام|nkalo|kashi/], ['card', /card|visa|mastercard|kadi|carte|بطاقة/]];
  const FIELD_PROMPTS = { name: 'ask_name', fullname: 'ask_name', email: 'ask_email', phone: 'ask_phone', address: 'ask_address', city: 'ask_city',
    businessname: 'ask_store', focus: 'ask_focus', location: 'ask_location', title: 'ask_title', price: 'ask_price', quantity: 'ask_quantity' };

  function labelFor(element) {
    const label = element.labels?.[0]?.textContent || element.getAttribute('aria-label') || element.placeholder || element.name || '';
    return label.replace(/\s+/g, ' ').replace(/\(optional\)/i, '').trim().slice(0, 60);
  }
  function fillableFields(form) {
    return $$('input, textarea, select', form).filter(element => visible(element) && !element.disabled && !element.readOnly
      && !['hidden', 'checkbox', 'radio', 'file', 'submit', 'button', 'password', 'search'].includes(element.type)
      && element.name !== '_csrf' && !String(element.value || '').trim() && !element.closest('.cm-assistant-panel'));
  }
  function mainForm() {
    const forms = $$('main form, form').filter(form => visible(form) && !form.closest('.cm-assistant-panel') && fillableFields(form).length);
    return forms.find(form => $('[required]', form)) || forms[0] || null;
  }
  // Asks for each empty field in turn and writes the answer into it.
  function formFlow(form, { onDone } = {}) {
    const queue = fillableFields(form);
    let current = null;
    const next = async () => {
      current = queue.shift();
      if (!current) {
        flow = null;
        if (onDone) return onDone();
        const password = $('input[type="password"]', form);
        await say(password ? `${t('type_password')} ${t('form_done')}` : t('form_done'), { listenAfter: false });
        minimize();
        (password || $('[type="submit"]', form))?.focus();
        return;
      }
      const key = FIELD_PROMPTS[String(current.name || current.id || '').toLowerCase().replace(/^(signup|checkout)/, '')];
      current.scrollIntoView({ block: 'start', behavior: 'smooth' });
      current.focus({ preventScroll: true });
      return say(key ? t(key) : t('ask_field', { field: labelFor(current) }));
    };
    flow = {
      async answer(text) {
        if (/^(skip|next|ruka|passer|تخطي)$/i.test(text.trim())) { bubble(t('skipped'), 'classic'); return next(); }
        let value = text.trim();
        if (current.type === 'email' || /email/i.test(current.name)) value = spoken.email(value);
        else if (current.type === 'tel' || /phone/i.test(current.name)) value = spoken.phone(value);
        else if (current.type === 'number' || /price|quantity/i.test(current.name)) value = String(Number(value.replace(/[^\d.]/g, '')) || '');
        if (current instanceof HTMLSelectElement) {
          const option = [...current.options].find(row => row.value && row.textContent.toLowerCase().includes(value.toLowerCase()));
          if (option) value = option.value;
        }
        setField(current, value);
        return next();
      },
    };
    return next();
  }

  async function checkoutFlow() {
    const form = await waitFor(() => visible($('#checkoutDetailsForm')) && $('#checkoutDetailsForm'));
    if (!form) { await say(t('checkout'), { listenAfter: true }); return; }
    const fields = [['#checkoutName', 'ask_name', 'text'], ['#checkoutPhone', 'ask_phone', 'phone'], ['#checkoutEmail', 'ask_email', 'email'], ['#checkoutAddress', 'ask_address', 'text'], ['#checkoutCity', 'ask_city', 'text']]
      .filter(([selector]) => !String($(selector)?.value || '').trim());
    const steps = [...fields.map(([selector, key, kind]) => ({ key, apply: text => setField($(selector), kind === 'email' ? spoken.email(text) : kind === 'phone' ? spoken.phone(text) : text.trim()) })),
      { key: 'ask_delivery', apply: text => pick('delivery', choose(text, DELIVERY) || 'standard') },
      { key: 'ask_payment', apply: text => pick('payment', choose(text, PAYMENT) || 'mobile') }];
    let step = null, confirming = false;
    function pick(name, value) {
      const radio = $(`input[name="${name}"][value="${value}"]`);
      if (radio && !radio.disabled) { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); radio.closest('label')?.click(); }
      if (name === 'delivery' && value === 'pickup') {
        const point = $('#checkoutPickupPoint');
        if (point && !point.value && point.options.length > 1) setField(point, point.options[1].value);
      }
    }
    const next = async () => {
      step = steps.shift();
      if (step) return say(t(step.key));
      // Everything is filled: let the page review the order with the server.
      setStatus('thinking', t('thinking'));
      form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      const errorBefore = $('[data-flash-type="error"].show')?.textContent || '';
      const outcome = await waitFor(() => (visible($('[data-checkout-screen="3"]')) && 'review')
        || (($('[data-flash-type="error"].show')?.textContent || '') !== errorBefore && $('[data-flash-type="error"].show')?.textContent?.replace('×', '').trim()), 20000);
      if (outcome !== 'review') {
        // The server refused a detail, for example a phone number. Say why and
        // leave the form open so the shopper can correct it.
        flow = null;
        return say(`${outcome || ''} ${t('form_done')}`.trim(), { listenAfter: false });
      }
      confirming = true;
      const total = $('[data-checkout-screen="3"] [data-total-final]')?.textContent?.trim() || $('[data-total-final]')?.textContent?.trim() || '';
      return say(t('review_total', { total, city: $('#checkoutCity')?.value || '' }));
    };
    flow = {
      async answer(text, intent) {
        if (!confirming) { step.apply(text); return next(); }
        if (intent === 'yes') {
          flow = null;
          const terms = $('#confirmTerms');
          if (terms && !terms.checked) terms.click();
          bubble(t('placing'), 'classic');
          remember({ mode: 'order_placed', modeStarted: Date.now(), conversation: false });
          $('#placeOrderButton')?.click();
          return;
        }
        if (intent === 'no') { flow = null; return say(t('cancelled'), { listenAfter: false }); }
        return say(t('review_total', { total: $('[data-total-final]')?.textContent?.trim() || '', city: $('#checkoutCity')?.value || '' }));
      },
      needsIntent: () => confirming,
    };
    if (fields.length < 5) bubble(t('welcome_back'), 'classic');
    return next();
  }

  async function sellerSignupFlow() {
    const form = await waitFor(() => $('#signUpName')?.closest('form'));
    if (!form) return;
    const steps = [['#signUpName', 'ask_name', 'text'], ['#signUpEmail', 'ask_email', 'email'], ['#signUpPhone', 'ask_phone', 'phone']]
      .filter(([selector]) => !String($(selector)?.value || '').trim());
    let step = null;
    const next = async () => {
      step = steps.shift();
      if (step) { $(step[0])?.scrollIntoView({ block: 'start', behavior: 'smooth' }); $(step[0])?.focus({ preventScroll: true }); return say(t(step[1])); }
      flow = null;
      await say(`${t('type_password')} ${t('form_done')}`, { listenAfter: false });
      minimize();
      $('#signUpPassword')?.focus();
    };
    flow = { answer(text) { setField($(step[0]), step[2] === 'email' ? spoken.email(text) : step[2] === 'phone' ? spoken.phone(text) : text.trim()); return next(); } };
    return next();
  }

  async function listProductFlow() {
    const form = await waitFor(() => $('form [name="title"]')?.closest('form'));
    if (!form) return say(t('list_product'));
    flow = {
      async answer(text) {
        flow = null;
        setStatus('thinking', t('thinking'));
        try {
          const { draft } = await post('/api/v1/assistant/product-draft', { text });
          for (const [name, value] of [['title', draft.title], ['description', draft.description], ['tags', (draft.tags || []).join(', ')], ['price', draft.price ?? ''], ['variantTitle', 'Default']]) {
            const field = $(`[name="${name}"]`, form);
            if (field && value !== '' && value != null && !String(field.value || '').trim()) setField(field, String(value));
          }
          const leftover = fillableFields(form).filter(element => element.required);
          if (leftover.length) return formFlow(form);
          return say(t('form_done'), { listenAfter: false });
        } catch (error) { return say(error.message, { listenAfter: false }); }
      },
    };
    return say(t('list_product'));
  }

  function startModeFlow(mode) {
    if (mode === 'checkout' && /^\/(checkout|cart)/.test(location.pathname)) return checkoutFlow();
    if (mode === 'seller_signup' && location.pathname === '/signup') return sellerSignupFlow();
    if (mode === 'seller_signup' && location.pathname === '/onboarding') { const form = mainForm(); return form ? formFlow(form) : null; }
    if (mode === 'list_product' && location.pathname.startsWith('/seller/products')) return listProductFlow();
    if (mode === 'order_placed' && /^\/(track-order|payments)/.test(location.pathname)) { remember({ mode: '' }); return say(t('order_placed'), { listenAfter: false }); }
    if (mode === 'share_cart' && location.pathname === '/cart') { remember({ mode: '' }); return shareCartFlow(); }
    return null;
  }

  // "Ask my mum to pay": open the payment-link form on the cart and fill the name.
  function shareCartFlow() {
    const details = $('#cartSharePanel');
    if (!details) return null;
    details.open = true;
    details.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const name = $('#cartShareName');
    flow = {
      answer: async text => {
        flow = null;
        if (name && !name.value) setField(name, text.slice(0, 60));
        $('#cartShareForm')?.requestSubmit();
        await new Promise(resolve => setTimeout(resolve, 1500));
        const status = $('#cartShareStatus')?.textContent?.trim();
        return say(status || t('form_done'), { listenAfter: false });
      },
    };
    if (name && !name.value) { minimize(); return say(t('ask_name')); }
    flow = null;
    return say(t('share_cart'), { listenAfter: false });
  }

  // ---------- Commands ----------
  async function act(response) {
    if (response.language && response.language !== language && languages.some(row => row.code === response.language)) {
      language = response.language; prefs.language = language; write(localStorage, PREFS_KEY, prefs);
      select.value = language; renderStaticText(); shareWithSite(language);
    }
    if (Array.isArray(response.products) && response.actions?.some(action => action.type === 'show_results')) {
      const append = response.actions.find(action => action.type === 'show_results')?.append;
      results = append ? [...results, ...response.products].slice(0, 24) : response.products;
      remember({ results, lastQuery: response.query || memory.lastQuery || '', lastMaxPrice: response.maxPrice ?? null });
      renderResults();
    }
    for (const action of response.actions || []) {
      const templates = response.templates || {};
      const fill = (template, values) => String(template || '').replace(/\{([a-z]+)\}/g, (_, key) => String(values[key] ?? ''));
      switch (action.type) {
        case 'navigate': await say(response.say, { listenAfter: false }); navigate(action.href, action.mode || ''); return;
        case 'open_result': {
          const product = resolveProduct(action.index);
          if (!product) return say(templates.which_product || t('which_product'));
          await say(fill(templates.opening, { name: product.name }), { listenAfter: false });
          openProduct(product);
          if (conversation) listen();
          return;
        }
        case 'add_to_cart':
        case 'buy_now': {
          const product = resolveProduct(action.index);
          if (!product) return say(templates.which_product || t('which_product'));
          try { await addToCart(product, action.quantity || 1); }
          catch (error) { return say(error.message); }
          lastProductId = product.id; remember({ lastProductId });
          if (action.type === 'buy_now') { await say(fill(templates.buying, { name: product.name }), { listenAfter: false }); navigate('/checkout', 'checkout'); return; }
          return say(product.name ? fill(templates.added, { name: product.name }) : templates.added_generic);
        }
        case 'read_page': return say(readPage() || t('not_understood'));
        case 'ease': window.ClassicMartEase?.set(action.setting, true); return say(response.say);
        case 'alert': {
          const product = resolveProduct(action.index);
          if (!product) return say(templates.which_product || t('which_product'));
          if (!window.ClassicMartAlerts) return say(t('not_understood'));
          const email = window.ClassicMartAlerts.rememberedEmail();
          if (!email && !document.querySelector('[data-storefront-authenticated="true"]')) await say(templates.alert_email, { listenAfter: false });
          const message = await window.ClassicMartAlerts.follow(product.id, action.kind, { name: product.name, email });
          if (!message) return;
          if (/^Saved\./.test(message)) return say(fill(action.kind === 'restock' ? templates.alert_stock : templates.alert_price, { name: product.name || '' }));
          return say(message);
        }
        case 'coach': return shopCoach(action.focus, templates);
        case 'buy_again': {
          let result;
          try { result = await post('/api/v1/account/buy-again/last-order', {}); }
          catch (error) { return say(error.code === 'BUY_AGAIN_NONE' ? (templates.buy_again_none || error.message) : error.message); }
          if (!result.count) return say(result.message || templates.buy_again_none);
          await say(fill(templates.buy_again_done || 'I added {count} items from your last order to your cart.', { count: result.count }), { listenAfter: false });
          navigate('/cart');
          return;
        }
        case 'fill_form': { const form = mainForm(); if (form) return formFlow(form); return say(t('not_understood')); }
        case 'scroll': window.scrollBy({ top: (action.direction === 'up' ? -0.8 : 0.8) * window.innerHeight, behavior: 'smooth' }); if (conversation) listen(); return;
        case 'back': await say(response.say, { listenAfter: false }); history.back(); return;
        case 'stop': conversation = false; flow = null; remember({ mode: '', conversation: false }); await say(response.say, { listenAfter: false }); return;
        case 'set_language': await setLanguage(action.language); select.value = language; return say(response.say);
        default: break;
      }
    }
    return say(response.say);
  }

  // ---------- Shop coach for sellers ----------
  function tipsList(tips) {
    const list = document.createElement('ol');
    list.className = 'cm-assistant-tips';
    for (const tip of tips) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = tip.href && tip.href.startsWith('/') ? tip.href : '/seller/overview';
      link.textContent = tip.text;
      item.append(link);
      list.append(item);
    }
    log.append(list);
    log.scrollTop = log.scrollHeight;
  }
  async function shopCoach(focus = 'summary', templates = {}) {
    const fill = (template, values) => String(template || '').replace(/\{([a-z]+)\}/g, (_, key) => String(values[key] ?? ''));
    let coach;
    try {
      const response = await fetch('/api/v1/seller/coach', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      coach = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(coach.error?.message || 'The shop coach is not available right now.');
    } catch (error) { return say(error.message); }
    const { summary = {}, tips = [] } = coach;
    const summaryText = fill(templates.coach_summary || 'Here is your shop today: {prepare} orders to prepare, {low} items running low, {live} products live.',
      { prepare: summary.prepare || 0, low: summary.lowStock || 0, live: summary.live || 0 });
    if (!tips.length) return say(focus === 'tips' ? (templates.coach_good || 'Your shop looks good.') : `${summaryText} ${templates.coach_good || ''}`.trim());
    const shown = focus === 'tips' ? tips.slice(0, 5) : tips.slice(0, 3);
    // Tips are spoken one after another, then stay on screen as links.
    await say(`${focus === 'tips' ? '' : summaryText + ' '}${templates.coach_tips || 'Here is what I would do next:'}`, { listenAfter: false });
    tipsList(shown);
    // Tips are written in English; they are read aloud only when Classic speaks English.
    if (language === 'en') await speak(shown.map((tip, index) => `${index + 1}. ${tip.text}`).join(' '));
    if (conversation) listen();
  }

  async function handle(text) {
    const clean = String(text || '').trim().slice(0, 500);
    if (!clean || busy) return;
    bubble(clean, 'user');
    if (/^(stop|cancel|acha|basi|arr[eê]te|توقف|sirika)\b/i.test(clean)) { flow = null; conversation = false; remember({ mode: '', conversation: false }); stopListening(); return say(t('stop'), { listenAfter: false }); }
    busy = true;
    setStatus('thinking', t('thinking'));
    try {
      if (flow && !flow.needsIntent?.()) { busy = false; return await flow.answer(clean); }
      const response = await post('/api/v1/assistant/command', {
        text: clean, language,
        context: { path: location.pathname.slice(0, 300), productId: currentProductId(), lastQuery: memory.lastQuery || '', lastMaxPrice: memory.lastMaxPrice ?? null, resultCount: results.length },
      });
      busy = false;
      if (flow?.needsIntent?.()) return await flow.answer(clean, response.intent);
      return await act(response);
    } catch (error) {
      busy = false;
      return say(error.message || t('not_understood'));
    } finally { busy = false; }
  }

  // ---------- Opening and closing ----------
  function openPanel() {
    welcome.hidden = true;
    panel.hidden = false;
    launcher.setAttribute('aria-expanded', 'true');
    prefs.welcomed = true; write(localStorage, PREFS_KEY, prefs);
  }
  // Steps aside so the visitor can see and finish the form; the launcher reopens it.
  function minimize() {
    conversation = false;
    stopListening();
    panel.hidden = true;
    launcher.setAttribute('aria-expanded', 'false');
  }
  function closePanel() {
    conversation = false; flow = null;
    stopListening();
    try { synth?.cancel(); } catch { /* Nothing to cancel. */ }
    panel.hidden = true;
    launcher.setAttribute('aria-expanded', 'false');
    remember({ mode: '', conversation: false });
    launcher.focus();
  }
  async function begin({ greet = false } = {}) {
    activated = true;
    conversation = true;
    openPanel();
    // Starting the microphone inside the tap keeps the browser's permission prompt tied to it.
    const sessionReady = startSession().catch(error => { bubble(error.message, 'classic'); return null; });
    if (greet) {
      await sessionReady;
      const name = session?.firstName ? `${session.firstName}, ` : '';
      await say(log.childElementCount ? t('welcome_back') : (session?.signedIn && name ? `${name}${t('welcome_back')}` : t('welcome')));
      const resumed = startModeFlow(memory.mode);
      if (resumed) return;
    } else {
      listen();
      await sessionReady;
    }
  }

  launcher.addEventListener('click', () => {
    if (!panel.hidden && (listening || conversation)) { conversation = false; stopListening(); try { synth?.cancel(); } catch { /* Nothing to cancel. */ } return; }
    begin({ greet: !prefs.welcomed || !log.childElementCount });
  });
  $('.cm-assistant-close', panel).addEventListener('click', closePanel);
  $('.cm-assistant-welcome-close', welcome).addEventListener('click', () => { welcome.hidden = true; prefs.welcomed = true; write(localStorage, PREFS_KEY, prefs); });
  welcome.addEventListener('click', event => {
    const chip = event.target.closest('[data-language]');
    if (!chip) return;
    language = chip.dataset.language; prefs.language = language; write(localStorage, PREFS_KEY, prefs);
    shareWithSite(language);
    session = null;
    begin({ greet: true });
  });
  select.addEventListener('change', () => setLanguage(select.value, { announce: true }));
  micButton.addEventListener('click', () => { conversation = true; if (listening) stopListening(); else listen(); });
  $('.cm-assistant-send', panel).addEventListener('click', () => { const form = $('.cm-assistant-form', panel); form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); });
  $('.cm-assistant-form', panel).addEventListener('submit', event => {
    event.preventDefault();
    const text = input.value; input.value = '';
    conversation = false; // Typing answers stay quiet unless the visitor taps the microphone.
    handle(text);
  });
  resultsBox.addEventListener('click', event => {
    const add = event.target.closest('[data-assistant-add]');
    const open = event.target.closest('[data-assistant-open]');
    if (add) {
      const product = results[Number(add.dataset.assistantAdd) - 1];
      if (product) addToCart(product).then(() => bubble(`${product.name} ✓`, 'classic')).catch(error => bubble(error.message, 'classic'));
    }
    if (open && window.ClassicMartProductPreview?.open && $('#productModal')) {
      event.preventDefault();
      const product = results[Number(open.dataset.assistantOpen) - 1];
      if (product) openProduct(product);
    }
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !panel.hidden && panel.contains(document.activeElement)) closePanel(); });
  window.addEventListener('pagehide', () => { stopListening(); try { synth?.cancel(); } catch { /* Nothing to cancel. */ } });

  renderStaticText();
  // A guided task continues on the next page: checkout, seller signup or listing.
  if (memory.mode && memory.modeStarted && Date.now() - memory.modeStarted < MODE_TTL_MS && ['checkout', 'seller_signup', 'list_product', 'order_placed', 'share_cart'].includes(memory.mode)) {
    openPanel();
    conversation = Boolean(memory.conversation);
    startSession().then(() => {
      const started = startModeFlow(memory.mode);
      if (!started) remember({ mode: '' });
    }).catch(() => {});
  } else if (!prefs.welcomed && !/^\/(checkout|login|signup|mfa|verify|reset|forgot)/.test(location.pathname)) {
    // First visit: welcome right away. Speech needs one tap, so the welcome
    // is shown as text with language buttons that start the conversation.
    // Once the shopper starts using the page instead, the welcome steps aside
    // for the rest of this visit; the launcher stays one tap away.
    if (!memory.welcomeSkipped) {
      const skip = event => {
        if (welcome.hidden || welcome.contains(event.target) || launcher.contains(event.target)) return;
        welcome.hidden = true;
        remember({ welcomeSkipped: true });
      };
      document.addEventListener('pointerdown', skip, true);
      document.addEventListener('keydown', event => { if (event.key !== 'Tab') skip(event); }, true);
      setTimeout(() => { if (panel.hidden && !memory.welcomeSkipped) welcome.hidden = false; }, 900);
    }
  }

  // ---------- A helping hand for anyone who seems stuck ----------
  // Signs of being stuck: a form that keeps refusing to submit, repeated error
  // messages, a long pause at checkout with items in the cart, or a search that
  // finds nothing. Classic offers help once per page and never interrupts a
  // conversation already under way. "No thanks" quiets it for the visit.
  const NUDGE_TEXT = {
    en: { form: 'Having trouble with this form? I can fill it in with you.', errors: 'Something is not working? Tell me what you need and I will help.',
      idle: 'Need a hand finishing your order? I can walk you through it, no account needed.', empty: 'Nothing found? Tell me what you need, in any language, and I will search for you.',
      coach: 'Shop coach: orders to prepare: {prepare}. Items low on stock: {low}. Want my tips for today?', yes: 'Yes, help me', no: 'No thanks', ready: 'I am here. What do you need?' },
    sw: { form: 'Fomu hii inakusumbua? Naweza kuijaza pamoja nawe.', errors: 'Kuna kitu hakifanyi kazi? Niambie unachohitaji nami nitakusaidia.',
      idle: 'Unahitaji msaada kumaliza oda yako? Nitakuongoza, huhitaji akaunti.', empty: 'Hakuna kilichopatikana? Niambie unachohitaji kwa lugha yoyote nami nitatafuta.',
      coach: 'Mshauri wa duka: oda {prepare} za kuandaa, bidhaa {low} zinakaribia kuisha. Unataka ushauri wa leo?', yes: 'Ndiyo, nisaidie', no: 'Hapana, asante', ready: 'Niko hapa. Unahitaji nini?' },
    fr: { form: 'Un souci avec ce formulaire ? Je peux le remplir avec vous.', errors: 'Quelque chose ne marche pas ? Dites-moi ce qu\u2019il vous faut et je vous aide.',
      idle: 'Besoin d\u2019aide pour finir votre commande ? Je vous guide, sans compte.', empty: 'Rien trouvé ? Dites-moi ce qu\u2019il vous faut, dans votre langue, et je cherche pour vous.',
      coach: 'Coach boutique : {prepare} commandes à préparer, {low} articles presque épuisés. Voulez-vous mes conseils du jour ?', yes: 'Oui, aidez-moi', no: 'Non merci', ready: 'Je suis là. De quoi avez-vous besoin ?' },
    ar: { form: 'هل تواجه مشكلة في هذا النموذج؟ يمكنني ملؤه معك.', errors: 'هل هناك شيء لا يعمل؟ أخبرني بما تحتاج وسأساعدك.',
      idle: 'هل تحتاج مساعدة لإكمال طلبك؟ سأرشدك دون الحاجة إلى حساب.', empty: 'لم تجد شيئا؟ أخبرني بما تحتاج بأي لغة وسأبحث لك.',
      coach: 'مدرب المتجر: {prepare} طلبات للتجهيز و{low} منتجات قاربت على النفاد. هل تريد نصائح اليوم؟', yes: 'نعم، ساعدني', no: 'لا، شكرا', ready: 'أنا هنا. ماذا تحتاج؟' },
  };
  const nudgeText = key => (NUDGE_TEXT[language] || NUDGE_TEXT.en)[key] || NUDGE_TEXT.en[key];
  const nudge = document.createElement('section');
  nudge.className = 'cm-assistant-nudge';
  nudge.hidden = true;
  nudge.setAttribute('role', 'status');
  nudge.setAttribute('aria-label', 'Help from Classic');
  nudge.setAttribute('data-floating-tool', '');
  nudge.innerHTML = '<p class="cm-assistant-nudge-text"></p><div class="cm-assistant-nudge-actions"><button type="button" class="cm-assistant-nudge-yes"></button><button type="button" class="cm-assistant-nudge-no"></button></div>';
  document.body.append(nudge);
  let nudgeKind = '', nudgeTimer = 0;
  const pageNudged = () => (memory.nudgedPages || []).includes(location.pathname);
  function offerHelp(kind, values = {}) {
    if (nudgeKind || activated || !panel.hidden || !welcome.hidden || memory.noNudges || pageNudged()) return false;
    nudgeKind = kind;
    remember({ nudgedPages: [...(memory.nudgedPages || []), location.pathname].slice(-20) });
    $('.cm-assistant-nudge-text', nudge).textContent = nudgeText(kind).replace(/\{([a-z]+)\}/g, (_, key) => String(values[key] ?? 0));
    $('.cm-assistant-nudge-yes', nudge).textContent = nudgeText('yes');
    $('.cm-assistant-nudge-no', nudge).textContent = nudgeText('no');
    nudge.hidden = false;
    clearTimeout(nudgeTimer);
    nudgeTimer = setTimeout(() => { nudge.hidden = true; }, 25_000);
    return true;
  }
  $('.cm-assistant-nudge-no', nudge).addEventListener('click', () => { nudge.hidden = true; remember({ noNudges: true }); });
  $('.cm-assistant-nudge-yes', nudge).addEventListener('click', async () => {
    nudge.hidden = true;
    clearTimeout(nudgeTimer);
    conversation = true;
    activated = true;
    openPanel();
    await startSession().catch(() => null);
    if (nudgeKind === 'coach') return shopCoach('tips', phrases);
    if (nudgeKind === 'idle' && /^\/(cart|checkout)/.test(location.pathname)) { if (startModeFlow('checkout')) return; }
    if (nudgeKind === 'form') { const form = mainForm(); if (form) return formFlow(form); }
    return say(nudgeText('ready'));
  });

  // A form that refuses to submit twice.
  let invalidRounds = 0, lastInvalid = 0;
  document.addEventListener('invalid', event => {
    if (panel.contains(event.target) || nudge.contains(event.target)) return;
    const now = Date.now();
    if (now - lastInvalid > 1200) invalidRounds += 1;
    lastInvalid = now;
    if (invalidRounds >= 2) offerHelp('form');
  }, true);
  // Repeated error messages within a minute.
  let errorTimes = [];
  new MutationObserver(records => {
    if (!records.some(record => record.target.dataset?.flashType === 'error')) return;
    const now = Date.now();
    errorTimes = [...errorTimes.filter(time => now - time < 60_000), now];
    if (errorTimes.length >= 2) offerHelp('errors');
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-flash-type'] });
  // A long pause at the cart or checkout with something in the cart.
  if (/^\/(cart|checkout)\/?$/.test(location.pathname)) {
    let idleTimer = 0;
    const restart = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if ((window.ClassicMartCart?.getItems?.() || []).length) offerHelp('idle');
      }, 75_000);
    };
    ['pointerdown', 'keydown', 'scroll', 'input'].forEach(type => window.addEventListener(type, restart, { passive: true, capture: true }));
    restart();
  }
  // A search that found nothing.
  const empty = $('#catalogEmpty');
  if (empty) new MutationObserver(() => { if (!empty.hidden) setTimeout(() => { if (!empty.hidden) offerHelp('empty'); }, 2500); })
    .observe(empty, { attributes: true, attributeFilter: ['hidden'] });
  // Sellers: a short daily look at the shop when they open their overview.
  if (location.pathname === '/seller/overview') {
    const today = new Date().toISOString().slice(0, 10);
    if (prefs.coachDay !== today) {
      setTimeout(async () => {
        try {
          const response = await fetch('/api/v1/seller/coach', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
          if (!response.ok) return;
          const coach = await response.json();
          if (!coach.tips?.length) return;
          if (offerHelp('coach', { prepare: coach.summary?.prepare || 0, low: coach.summary?.lowStock || 0 })) { prefs.coachDay = today; write(localStorage, PREFS_KEY, prefs); }
        } catch { /* The coach is optional. */ }
      }, 2500);
    }
  }

  window.ClassicMartAssistant = Object.freeze({ open: () => begin({ greet: true }), close: closePanel, handle, isActivated: () => activated, useLanguage });
})();
