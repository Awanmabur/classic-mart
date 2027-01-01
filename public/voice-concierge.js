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
    searching: 'Looking for {query}…', check_answer: 'That does not look right.', suggest_gift: 'Help me find a gift', suggest_phone: 'Show me phones', suggest_delivery: 'What does delivery cost?',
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
  // The conversation so far, kept for this visit so it carries on from page to page.
  let turns = Array.isArray(memory.turns) ? memory.turns.slice(-20) : [];
  let suggestions = Array.isArray(memory.suggestions) ? memory.suggestions : [];
  let recognition = null, recorder = null, listening = false, busy = false, conversation = false, silentTurns = 0;
  let aloud = false; // Classic speaks when spoken to; a typed message gets a written answer.
  let turn = 0, request = null; // The latest message wins: a new one stops the answer before it.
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
  const soundOn = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/></svg>';
  const soundOff = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9zM17 9l5 6M22 9l-5 6"/></svg>';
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
    + '<button type="button" class="cm-assistant-icon-button cm-assistant-sound" aria-pressed="false"></button>'
    + '<button type="button" class="cm-assistant-icon-button cm-assistant-close" aria-label="Close assistant">' + closeIcon + '</button></header>'
    + '<div class="cm-assistant-log" aria-live="polite" aria-relevant="additions"></div>'
    + '<div class="cm-assistant-results" hidden></div>'
    + '<div class="cm-assistant-suggestions" role="group" aria-label="Quick replies" hidden></div>'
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
  const input = $('.cm-assistant-input', panel), micButton = $('.cm-assistant-mic', panel), soundButton = $('.cm-assistant-sound', panel), suggestionBox = $('.cm-assistant-suggestions', panel), select = $('.cm-assistant-language-select', panel);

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
    soundButton.innerHTML = prefs.muted ? soundOff : soundOn;
    soundButton.setAttribute('aria-pressed', String(Boolean(prefs.muted)));
    soundButton.setAttribute('aria-label', prefs.muted ? 'Turn sound on' : 'Turn sound off');
    renderSuggestions();
  }
  // Things to tap instead of type: Classic's own ideas, or a few to start with.
  function renderSuggestions() {
    const rows = suggestions.length ? suggestions : turns.length ? [] : [t('suggest_gift'), t('suggest_phone'), t('suggest_delivery')];
    suggestionBox.hidden = !rows.length || Boolean(flow);
    suggestionBox.replaceChildren(...rows.map(row => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'cm-assistant-suggestion';
      chip.textContent = row;
      return chip;
    }));
    log.scrollTop = log.scrollHeight; // The rows below the talk change its height.
  }
  function suggest(rows = []) { suggestions = rows.slice(0, 3); remember({ suggestions }); renderSuggestions(); }
  renderLanguages();

  function setStatus(state, text = '') {
    panel.dataset.state = state;
    launcher.dataset.state = state;
    status.textContent = text;
    micButton.setAttribute('aria-pressed', String(state === 'listening'));
  }
  // `keep` is false for form answers (names, phone numbers, addresses): they
  // stay on this page and are never part of the conversation sent to Classic.
  function bubble(text, who, { keep = true } = {}) {
    if (!text) return null;
    const row = document.createElement('p');
    row.className = 'cm-assistant-bubble ' + (who === 'user' ? 'is-user' : 'is-classic');
    row.textContent = text;
    log.append(row);
    while (log.childElementCount > 40) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
    if (keep) recall(text, who);
    return row;
  }
  function recall(text, who) {
    turns = [...turns, { role: who === 'user' ? 'shopper' : 'assistant', text: String(text).slice(0, 600) }].slice(-20);
    remember({ turns });
  }
  // The answer as it is being written: words appear and are spoken sentence by sentence.
  function liveReply() {
    let row = null, said = '', voice = null;
    return {
      get text() { return said; },
      add(piece) {
        said += piece;
        row ||= bubble(piece, 'classic', { keep: false });
        if (row) row.textContent = said;
        log.scrollTop = log.scrollHeight;
        voice ||= sentenceSpeaker();
        voice.add(piece);
      },
      reset() { row?.remove(); voice?.stop(); row = null; said = ''; voice = null; },
      // Resolves when everything has been spoken.
      finish(text) {
        if (!said) return null;
        if (text && text !== said.trim()) row.textContent = text;
        recall(text || said, 'classic');
        return voice.end();
      },
    };
  }
  let typing = null;
  function showTyping(on) {
    if (!on) { typing?.remove(); typing = null; return; }
    if (typing) return;
    typing = document.createElement('p');
    typing.className = 'cm-assistant-bubble is-classic cm-assistant-typing';
    typing.setAttribute('aria-hidden', 'true');
    typing.innerHTML = '<i></i><i></i><i></i>';
    log.append(typing);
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
      // A size or colour is chosen on the product itself.
      const choose = product.options > 1;
      if (choose) add.dataset.assistantChoose = '1';
      add.textContent = choose ? 'Choose' : '+ Cart';
      add.setAttribute('aria-label', choose ? `Choose options for ${product.name}` : `Add ${product.name} to cart`);
      card.append(number, image, name, price, add);
      return card;
    }));
    resultsBox.scrollLeft = 0;
    log.scrollTop = log.scrollHeight;
  }
  renderResults();
  for (const row of turns) bubble(row.text, row.role === 'shopper' ? 'user' : 'classic', { keep: false });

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
  // Sends one message and hears the answer while it is still being written.
  async function ask(body, onEvent, signal, retried = false) {
    const ready = await startSession();
    const response = await fetch('/api/v1/assistant/command', {
      method: 'POST', credentials: 'same-origin', signal,
      headers: { Accept: 'application/x-ndjson, application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': ready.csrfToken },
      body: JSON.stringify(body),
    });
    if (response.status === 403 && !retried) { session = null; return ask(body, onEvent, signal, true); }
    if (!response.ok || !response.body || !/ndjson/.test(response.headers.get('content-type') || '')) {
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(payload.error?.message || 'Classic could not do that.'), { code: payload.error?.code || '' });
      return payload;
    }
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = '', reply = null;
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = done ? '' : lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.type === 'error') throw Object.assign(new Error(event.error?.message || 'Classic could not do that.'), { code: event.error?.code || '' });
        if (event.type === 'done') reply = event.reply; else onEvent(event);
      }
      if (done) break;
    }
    if (!reply) throw new Error('The connection dropped. Please ask again.');
    return reply;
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
      if (!text || !synth || !Utterance || prefs.muted || !aloud) { resolve('skipped'); return; }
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
  // Speaks an answer that is still arriving, one whole sentence at a time.
  function sentenceSpeaker() {
    let pending = '', stopped = false, last = Promise.resolve('skipped');
    const queue = sentence => { if (sentence.trim()) last = last.then(before => (stopped || before === 'blocked' || before === 'interrupted') ? before : speak(sentence.trim())); };
    return {
      add(piece) {
        pending += piece;
        let end;
        while ((end = pending.search(/[.!?؟。]\s/)) >= 0) { queue(pending.slice(0, end + 1)); pending = pending.slice(end + 1); }
      },
      end() { queue(pending); pending = ''; return last; },
      stop() { stopped = true; },
    };
  }
  async function afterSpeech(outcome, listenAfter) {
    if (outcome === 'blocked') { askForTap(); return; }
    if (!listening && !busy) setStatus('ready', '');
    if (listenAfter && conversation && !busy) listen();
  }
  async function say(text, { listenAfter = true, keep = true } = {}) {
    if (!text) return;
    const mine = turn;
    bubble(text, 'classic', { keep });
    const outcome = await speak(text);
    // A newer message took over while this was being spoken.
    if (mine === turn) await afterSpeech(outcome, listenAfter);
  }
  // Stops whatever Classic is saying or working out.
  function interrupt() {
    turn += 1;
    request?.abort(); request = null;
    busy = false;
    showTyping(false);
    try { synth?.cancel(); } catch { /* Nothing to cancel. */ }
  }
  function askForTap() {
    resume.hidden = false;
    const go = () => {
      resume.hidden = true;
      activated = true;
      document.removeEventListener('pointerdown', go, true);
      document.removeEventListener('keydown', go, true);
      conversation = true; aloud = true;
      openPanel();
      const last = $$('.cm-assistant-bubble.is-classic', log).at(-1)?.textContent || '';
      speak(last).then(() => { setStatus('ready', ''); if (conversation) listen(); });
    };
    document.addEventListener('pointerdown', go, true);
    document.addEventListener('keydown', go, true);
  }

  function stopListening() {
    recorder?.cancel();
    const active = recognition; recognition = null; listening = false;
    if (active) { active.onresult = active.onerror = active.onend = null; try { active.abort(); } catch { /* Stopped. */ } }
    setStatus('ready', '');
  }
  function listen(tag = speechTag(), retried = false) {
    if (listening || busy) return;
    if (!Recognition || !window.isSecureContext || prefs.record?.includes(language)) { record(); return; }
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
      if (finalText.trim()) { const text = finalText.trim(); finalText = ''; stopListening(); input.value = ''; silentTurns = 0; handle(text, { spoken: true }); }
    };
    current.onerror = event => {
      if (recognition !== current) return;
      listening = false; recognition = null;
      if (event.error === 'language-not-supported' && !retried) {
        // Luganda and Kinyarwanda are not heard by every browser. A recording
        // is understood in any language; without that, listen in English,
        // which many speakers mix in, and keep answering in their language.
        if (canRecord()) { prefs.record = [...new Set([...(prefs.record || []), language])]; write(localStorage, PREFS_KEY, prefs); record(); return; }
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
      // Some browsers have speech recognition in name only.
      if (['service-not-allowed', 'network', 'audio-capture'].includes(event.error) && canRecord() && !retried) { record(); return; }
      conversation = false;
      setStatus('ready', event.error === 'not-allowed' ? 'Allow the microphone for this site, or type below.' : t('voice_unsupported'));
    };
    current.onend = () => { if (recognition === current) { recognition = null; listening = false; setStatus('ready', ''); } };
    try { current.start(); } catch { recognition = null; listening = false; }
  }

  // ---------- Recording, for browsers that cannot hear speech themselves ----------
  const canRecord = () => Boolean(window.isSecureContext && window.MediaRecorder && navigator.mediaDevices?.getUserMedia && session?.canHear);
  const RECORD_MS = 15_000, QUIET_MS = 1_300, NOTHING_MS = 6_000;
  // Records one sentence: it ends after a short silence, a tap, or 15 seconds.
  async function record() {
    if (listening || busy || recorder) return;
    await startSession().catch(() => null);
    if (!canRecord()) { setStatus('ready', t('voice_unsupported')); input.focus(); return; }
    let stream = null, cancelled = false, media = null, sound = null, timer = 0;
    const release = () => { clearInterval(timer); stream?.getTracks().forEach(track => track.stop()); sound?.close?.().catch(() => {}); };
    const current = {
      stop() { if (media?.state === 'recording') media.stop(); },
      cancel() { cancelled = true; if (recorder === current) recorder = null; listening = false; current.stop(); release(); },
    };
    recorder = current;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch {
      if (recorder === current) recorder = null;
      conversation = false;
      setStatus('ready', 'Allow the microphone for this site, or type below.');
      return;
    }
    if (cancelled) { release(); return; }
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(value => MediaRecorder.isTypeSupported?.(value)) || '';
    const pieces = [];
    media = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 32_000 });
    media.ondataavailable = event => { if (event.data?.size) pieces.push(event.data); };
    const started = Date.now();
    let heard = 0;
    try {
      const Sound = window.AudioContext || window.webkitAudioContext;
      sound = new Sound();
      const meter = sound.createAnalyser();
      meter.fftSize = 1024;
      sound.createMediaStreamSource(stream).connect(meter);
      const wave = new Uint8Array(meter.fftSize);
      timer = setInterval(() => {
        meter.getByteTimeDomainData(wave);
        let power = 0;
        for (const value of wave) power += ((value - 128) / 128) ** 2;
        const now = Date.now();
        if (Math.sqrt(power / wave.length) > 0.03) heard = now;
        if (now - started > RECORD_MS || (heard ? now - heard > QUIET_MS : now - started > NOTHING_MS)) current.stop();
      }, 100);
    } catch { heard = started; timer = setInterval(() => { if (Date.now() - started > RECORD_MS) current.stop(); }, 200); }
    media.onstop = async () => {
      release();
      if (cancelled) return;
      recorder = null; listening = false;
      if (!heard || !pieces.length) {
        silentTurns += 1;
        if (silentTurns >= 2) conversation = false;
        setStatus('ready', t('tap_to_talk'));
        return;
      }
      const mine = turn;
      busy = true;
      setStatus('thinking', t('thinking'));
      try {
        const body = new FormData(), blob = new Blob(pieces, { type: (media.mimeType || type || 'audio/webm').split(';')[0] });
        body.append('audio', blob, 'speech');
        const response = await fetch('/api/v1/assistant/listen', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'X-CSRF-Token': session.csrfToken }, body });
        const payload = await response.json().catch(() => ({}));
        if (mine !== turn) return;
        busy = false;
        if (!response.ok) throw new Error(payload.error?.message || t('not_understood'));
        if (!payload.text) { setStatus('ready', t('tap_to_talk')); return; }
        silentTurns = 0;
        await handle(payload.text, { spoken: true });
      } catch (error) { if (mine === turn) { busy = false; conversation = false; setStatus('ready', ''); bubble(error.message, 'classic', { keep: false }); } }
    };
    listening = true;
    setStatus('listening', t('listening'));
    media.start();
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
  function resolveProduct(index, action = {}) {
    if (action.productId) {
      const known = results.find(row => row.id === action.productId);
      return { href: `/products/${encodeURIComponent(action.productId)}`, ...known, id: action.productId, name: action.name || known?.name || '', variantId: action.variantId || known?.variantId || '' };
    }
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
  // Moves on at once; the next page shows the conversation and says the words there.
  function navigate(href, mode = '', words = '') {
    if (!href || !href.startsWith('/') || href.startsWith('//')) return;
    if (words) bubble(words, 'classic');
    remember({ mode, modeStarted: mode ? Date.now() : 0, conversation, aloud, reopen: Date.now(), announce: aloud && !mode ? words : '' });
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
  // "My name is Grace" fills in "Grace".
  function plainAnswer(text) {
    return String(text).trim().replace(/^(?:(?:um+|uh+|okay|ok|so|well)[, ]+)*/i, '')
      .replace(/^(?:my (?:full |phone |email )?(?:name|number|address|email|phone|city|town|store|shop)(?: number| address| name)? is|the (?:name|number|address|city|town|price) is|i am called|call me|i live in|i(?:'|’)?m in|we are in|deliver (?:it )?to|bring it to|it(?:'|’)?s called|it is called|it(?:'|’)?s|it is|jina langu ni|namba yangu ni|ninaishi|je m(?:'|’)appelle|mon (?:nom|num[eé]ro|adresse) est|j(?:'|’)habite [aà]|اسمي|رقمي)\s+/i, '')
      .replace(/[\s.,!]+$/, '').trim();
  }
  // A question or a new instruction half way through a form is not an answer to it.
  const ASKS = /[?؟]|^(what|how|why|when|where|which|who|can (you|i)|could (you|i)|do (you|i)|does|is (it|there|this)|are (you|there)|wait|actually|go back|show me|find|search|remove|add|change|i (don'?t|do not) (know|want|have|understand)|nini|kwa nini|vipi|je |lini|quel|quelle|comment|pourquoi|combien|est-ce|ما |كيف|لماذا|هل|كم)(?=\s|$|[?؟])/i;
  const reads = {
    email: text => { const value = spoken.email(plainAnswer(text)); return /^[^@]+@[^@]+\.[a-z]{2,}$/.test(value) ? value : ''; },
    phone: text => { const value = spoken.phone(plainAnswer(text)); return value.replace(/\D/g, '').length >= 9 ? value : ''; },
    text: text => plainAnswer(text),
  };
  // Reads one answer. A value that cannot be right is asked for once more, then kept as said for the form to check.
  function readAnswer(kind, text, step) {
    const value = reads[kind](text);
    if (value || step.asked) return value || (kind === 'email' ? spoken.email(text) : kind === 'phone' ? spoken.phone(text) : String(text).trim());
    step.asked = true;
    return null;
  }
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
    let current = null, state = {};
    const question = () => {
      const key = FIELD_PROMPTS[String(current.name || current.id || '').toLowerCase().replace(/^(signup|checkout)/, '')];
      return key ? t(key) : t('ask_field', { field: labelFor(current) });
    };
    const next = async () => {
      current = queue.shift(); state = {};
      if (!current) {
        flow = null;
        if (onDone) return onDone();
        const password = $('input[type="password"]', form);
        await say(password ? `${t('type_password')} ${t('form_done')}` : t('form_done'), { listenAfter: false });
        minimize();
        (password || $('[type="submit"]', form))?.focus();
        return;
      }
      current.scrollIntoView({ block: 'start', behavior: 'smooth' });
      current.focus({ preventScroll: true });
      return say(question(), { keep: false });
    };
    flow = {
      question,
      async answer(text) {
        if (/^(skip|next|ruka|passer|تخطي)$/i.test(text.trim())) { bubble(t('skipped'), 'classic'); return next(); }
        const kind = current.type === 'email' || /email/i.test(current.name) ? 'email' : current.type === 'tel' || /phone/i.test(current.name) ? 'phone' : 'text';
        let value = readAnswer(kind, text, state);
        if (value === null) return say(`${t('check_answer')} ${question()}`, { keep: false });
        if (kind !== 'text') { /* Already read. */ }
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
    const steps = [...fields.map(([selector, key, kind]) => ({ key, kind, apply: value => setField($(selector), value) })),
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
      if (step) return say(t(step.key), { keep: false });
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
      return say(review(), { keep: false });
    };
    const review = () => t('review_total', { total: $('[data-checkout-screen="3"] [data-total-final]')?.textContent?.trim() || $('[data-total-final]')?.textContent?.trim() || '', city: $('#checkoutCity')?.value || '' });
    flow = {
      question: () => (confirming ? review() : t(step.key)),
      async answer(text, intent) {
        if (!confirming) {
          const value = step.kind ? readAnswer(step.kind, text, step) : text;
          if (value === null) return say(`${t('check_answer')} ${t(step.key)}`, { keep: false });
          step.apply(value);
          return next();
        }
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
        return say(review(), { keep: false });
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
    let step = null, state = {};
    const next = async () => {
      step = steps.shift(); state = {};
      if (step) { $(step[0])?.scrollIntoView({ block: 'start', behavior: 'smooth' }); $(step[0])?.focus({ preventScroll: true }); return say(t(step[1]), { keep: false }); }
      flow = null;
      await say(`${t('type_password')} ${t('form_done')}`, { listenAfter: false });
      minimize();
      $('#signUpPassword')?.focus();
    };
    flow = {
      question: () => t(step[1]),
      answer(text) {
        const value = readAnswer(step[2], text, state);
        if (value === null) return say(`${t('check_answer')} ${t(step[1])}`, { keep: false });
        setField($(step[0]), value);
        return next();
      },
    };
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
  async function act(response, live = null) {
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
    suggest(response.suggestions || []);
    const templates = response.templates || {};
    const fill = (template, values) => String(template || '').replace(/\{([a-z_]+)\}/g, (_, key) => String(values[key] ?? ''));
    // Words that already arrived while they were being written are not said twice.
    const written = Boolean(live?.text);
    const words = written ? '' : response.say || '';
    const spokenOut = written ? live.finish(response.say) : null;
    const settle = async (text = '') => {
      if (text) return say(text);
      if (!spokenOut) { setStatus('ready', ''); if (conversation) listen(); return undefined; }
      const mine = turn, outcome = await spokenOut;
      return mine === turn ? afterSpeech(outcome, true) : undefined;
    };
    const notes = []; // What was done, said together at the end.
    const cartActions = (response.actions || []).filter(action => ['add_to_cart', 'set_quantity', 'remove_from_cart', 'clear_cart'].includes(action.type));
    for (const action of cartActions) {
      try {
        if (action.type === 'clear_cart') { await window.ClassicMartCart?.clear?.(); notes.push(templates.cart_cleared); continue; }
        if (action.type === 'add_to_cart') {
          const product = resolveProduct(action.index, action);
          if (!product) return settle(templates.which_product || t('which_product'));
          await addToCart(product, action.quantity || 1);
          lastProductId = product.id; remember({ lastProductId });
          notes.push(product.name ? fill(templates.added, { name: product.name }) : templates.added_generic);
          continue;
        }
        const line = cartLine(action);
        if (!line) throw new Error(t('not_understood'));
        if (action.type === 'remove_from_cart') await window.ClassicMartCart.remove(line.id);
        else await window.ClassicMartCart.setQuantity(line.id, action.quantity);
        notes.push(fill(action.type === 'remove_from_cart' ? templates.removed : templates.quantity_set, { name: action.name || line.product?.name || '', quantity: action.quantity }));
      } catch (error) { return settle(error.message); } // Always said, even after a cheerful answer.
    }
    const done = written || response.say ? '' : notes.filter(Boolean).join(' ');
    for (const action of response.actions || []) {
      switch (action.type) {
        case 'navigate': navigate(action.href, action.mode || '', words); return;
        case 'open_result': {
          const product = resolveProduct(action.index, action);
          if (!product) return settle(templates.which_product || t('which_product'));
          openProduct(product);
          return settle(written ? '' : words || fill(templates.opening, { name: product.name }));
        }
        case 'buy_now': {
          const product = resolveProduct(action.index, action);
          if (!product) return settle(templates.which_product || t('which_product'));
          try { await addToCart(product, action.quantity || 1); }
          catch (error) { return settle(error.message); }
          lastProductId = product.id; remember({ lastProductId });
          navigate('/checkout', 'checkout', written ? '' : words || fill(templates.buying, { name: product.name }));
          return;
        }
        case 'read_page': return say(readPage() || t('not_understood'));
        case 'ease': window.ClassicMartEase?.set(action.setting, true); return settle(words);
        case 'alert': {
          const product = resolveProduct(action.index, action);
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
        case 'back': bubble(words, 'classic'); remember({ conversation, aloud, reopen: Date.now() }); history.back(); return;
        case 'stop': conversation = false; flow = null; remember({ mode: '', conversation: false }); await say(response.say, { listenAfter: false }); return;
        case 'set_language': await setLanguage(action.language); select.value = language; return say(response.say);
        default: break;
      }
    }
    return settle(words || done);
  }
  function cartLine(action) {
    const items = window.ClassicMartCart?.getItems?.() || [];
    return items.find(item => action.variantId && item.id === action.variantId) || items.find(item => action.productId && item.product?.id === action.productId) || null;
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

  function screenContext() {
    const cart = (window.ClassicMartCart?.getItems?.() || []).slice(0, 30).map(item => ({ name: String(item.product?.name || '').slice(0, 200), quantity: item.quantity, productId: String(item.product?.id || ''), variantId: String(item.id || '') }));
    return { path: location.pathname.slice(0, 300), productId: currentProductId(), lastQuery: memory.lastQuery || '', lastMaxPrice: memory.lastMaxPrice ?? null, resultCount: results.length,
      history: turns.slice(-10), cart, results: results.map(row => ({ id: row.id, name: String(row.name).slice(0, 200), price: Number.isFinite(row.price) ? row.price : null, options: Number(row.options) || 0 })) };
  }
  async function handle(text, { spoken: bySpeech = false } = {}) {
    const clean = String(text || '').trim().slice(0, 500);
    if (!clean) return;
    // A new message always gets through: it stops the answer before it.
    interrupt();
    stopListening();
    const mine = turn;
    aloud = bySpeech;
    const waiting = flow, confirming = Boolean(waiting?.needsIntent?.());
    const aside = Boolean(waiting?.question) && ASKS.test(clean);
    const context = { ...screenContext(), ...(aside ? { asking: waiting.question().slice(0, 200) } : confirming ? { confirming: true } : {}) };
    // Form answers stay on the page; only questions and requests reach Classic.
    bubble(clean, 'user', { keep: !waiting || aside });
    suggest([]);
    if (/^(stop|cancel|acha|basi|arr[eê]te|توقف|sirika)[.!]?$/i.test(clean)) { flow = null; conversation = false; remember({ mode: '', conversation: false }); return say(t('stop'), { listenAfter: false }); }
    if (waiting && !aside && !confirming) return waiting.answer(clean);
    busy = true;
    setStatus('thinking', t('thinking'));
    showTyping(true);
    const live = liveReply(), control = new AbortController();
    request = control;
    try {
      const response = await ask({ text: clean, language, context }, event => {
        if (mine !== turn) return;
        if (event.type === 'status') setStatus('thinking', t('searching', { query: event.query }));
        else if (event.type === 'products') { results = event.products; renderResults(); }
        else if (event.type === 'text') { showTyping(false); live.add(event.text); }
        else if (event.type === 'reset') { live.reset(); showTyping(true); }
      }, control.signal);
      if (mine !== turn) return;
      busy = false; showTyping(false);
      if (confirming && !aside) return await waiting.answer(clean, response.intent);
      await act(response, live);
      // Back to the form once the question has been answered.
      if (aside && flow === waiting && mine === turn) { stopListening(); await say(waiting.question(), { keep: false }); }
    } catch (error) {
      if (mine !== turn) return;
      busy = false; showTyping(false);
      const offline = error instanceof TypeError;
      return say(offline ? 'The connection dropped. Please ask again.' : error.message || t('not_understood'), { keep: false });
    } finally { if (mine === turn) { busy = false; request = null; } }
  }

  // ---------- Opening and closing ----------
  function openPanel() {
    welcome.hidden = true;
    panel.hidden = false;
    log.scrollTop = log.scrollHeight;
    launcher.setAttribute('aria-expanded', 'true');
    prefs.welcomed = true; write(localStorage, PREFS_KEY, prefs);
  }
  // Steps aside so the visitor can see and finish the form; the launcher reopens it.
  function minimize() {
    conversation = false;
    renderSuggestions();
    stopListening();
    panel.hidden = true;
    launcher.setAttribute('aria-expanded', 'false');
  }
  function closePanel() {
    interrupt();
    conversation = false; flow = null;
    stopListening();
    try { synth?.cancel(); } catch { /* Nothing to cancel. */ }
    panel.hidden = true;
    launcher.setAttribute('aria-expanded', 'false');
    remember({ mode: '', conversation: false, reopen: 0 });
    launcher.focus();
  }
  async function begin({ greet = false } = {}) {
    activated = true;
    conversation = true;
    aloud = true;
    openPanel();
    // Starting the microphone inside the tap keeps the browser's permission prompt tied to it.
    const sessionReady = startSession().catch(error => { bubble(error.message, 'classic'); return null; });
    if (greet) {
      await sessionReady;
      const name = session?.firstName ? `${session.firstName}, ` : '';
      await say(session?.signedIn && name ? `${name}${t('welcome_back')}` : t('welcome'), { keep: false });
      const resumed = startModeFlow(memory.mode);
      if (resumed) return;
    } else {
      listen();
      await sessionReady;
    }
  }

  launcher.addEventListener('click', () => {
    if (!panel.hidden && (listening || conversation)) { conversation = false; stopListening(); try { synth?.cancel(); } catch { /* Nothing to cancel. */ } return; }
    begin({ greet: !log.childElementCount });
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
  soundButton.addEventListener('click', () => {
    prefs.muted = !prefs.muted; write(localStorage, PREFS_KEY, prefs);
    if (prefs.muted) { try { synth?.cancel(); } catch { /* Nothing to cancel. */ } }
    renderStaticText();
  });
  suggestionBox.addEventListener('click', event => {
    const chip = event.target.closest('.cm-assistant-suggestion');
    if (chip) handle(chip.textContent, { spoken: conversation && aloud });
  });
  micButton.addEventListener('click', () => {
    if (recorder && listening) { recorder.stop(); return; } // Finished talking.
    if (listening) { conversation = false; stopListening(); return; }
    interrupt();
    conversation = true; aloud = true;
    listen();
  });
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
      if (product && add.dataset.assistantChoose) openProduct(product);
      else if (product) addToCart(product).then(() => bubble(`${product.name} ✓`, 'classic')).catch(error => bubble(error.message, 'classic'));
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
    conversation = Boolean(memory.conversation); aloud = memory.aloud ?? conversation;
    startSession().then(() => {
      const started = startModeFlow(memory.mode);
      if (!started) remember({ mode: '' });
    }).catch(() => {});
  } else if (memory.reopen && Date.now() - memory.reopen < 60_000 && turns.length && (memory.conversation || innerWidth > 760)) {
    // Classic opened this page, so the conversation carries on here.
    const words = memory.announce || '';
    conversation = Boolean(memory.conversation); aloud = Boolean(memory.aloud);
    remember({ reopen: 0, announce: '' });
    openPanel();
    if (words && conversation) startSession().then(() => speak(words)).then(outcome => afterSpeech(outcome, true)).catch(() => {});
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
    aloud = true;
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

  // The Ask Classic page has the same conversation: its question box opens it.
  document.addEventListener('submit', event => {
    const form = event.target, question = form.matches?.('form[action="/ask-classic"]') && $('[name="question"]', form);
    if (!question || !question.value.trim()) return;
    event.preventDefault();
    activated = true; conversation = false;
    openPanel();
    handle(question.value);
    question.value = '';
  });

  window.ClassicMartAssistant = Object.freeze({ open: () => begin({ greet: true }), close: closePanel, handle, isActivated: () => activated, useLanguage });
})();
