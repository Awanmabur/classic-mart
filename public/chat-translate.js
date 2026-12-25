// Chat with sellers, translated: each side writes in its own language and
// reads the other side's messages in the language the site is shown in.
// The original is always one tap away. Labels are written in English here;
// the site language script translates them like the rest of the page.
(() => {
  const NAMES = { en: 'English', sw: 'Kiswahili', lg: 'Luganda', fr: 'Français', ar: 'العربية' };
  // Each language's name as the reader says it ("Translated from Kiingereza").
  const NAMES_IN = {
    en: { en: 'English', sw: 'Kiswahili', lg: 'Luganda', fr: 'French', ar: 'Arabic' },
    sw: { en: 'Kiingereza', sw: 'Kiswahili', lg: 'Kiganda', fr: 'Kifaransa', ar: 'Kiarabu' },
    lg: { en: 'Lungereza', sw: 'Luswayiri', lg: 'Luganda', fr: 'Lufalansa', ar: 'Luwarabu' },
    fr: { en: 'anglais', sw: 'swahili', lg: 'luganda', fr: 'français', ar: 'arabe' },
    ar: { en: 'الإنجليزية', sw: 'السواحيلية', lg: 'اللوغندية', fr: 'الفرنسية', ar: 'العربية' },
  };
  const AUTO_LIMIT = 40;
  const csrf = () => document.querySelector('meta[name="csrf-token"]')?.content || '';
  const language = () => {
    const code = window.ClassicMartLanguage?.current || String(document.documentElement.lang || '').slice(0, 2).toLowerCase();
    return NAMES[code] ? code : 'en';
  };
  const state = new WeakMap();
  const queue = [];
  let running = 0, autoCount = 0, noticeShown = false, generation = 0;

  function fillWriterLanguage() {
    document.querySelectorAll('input[data-chat-lang]').forEach(input => { input.value = language(); });
  }

  function textEl(line) { return line.querySelector('[data-chat-text]'); }
  function info(line) {
    if (!state.has(line)) state.set(line, { original: textEl(line)?.textContent || '', translations: {}, showing: 'original' });
    return state.get(line);
  }

  function clearExtras(line) {
    line.querySelectorAll('.chat-translated,.chat-translate-button,.chat-translate-note').forEach(node => node.remove());
    line.removeAttribute('aria-busy');
  }

  function showOriginal(line) {
    const data = info(line), text = textEl(line);
    if (text) { text.textContent = data.original; text.removeAttribute('lang'); text.removeAttribute('dir'); }
    data.showing = 'original';
  }

  function showTranslation(line, to) {
    const data = info(line), text = textEl(line), translated = data.translations[to];
    if (!text || !translated) return;
    text.textContent = translated.text;
    text.lang = to;
    text.dir = to === 'ar' ? 'rtl' : 'auto';
    data.showing = 'translation';
  }

  function label(line, to) {
    const data = info(line), translated = data.translations[to];
    line.querySelector('.chat-translated')?.remove();
    const small = document.createElement('small');
    small.className = 'chat-translated';
    const from = NAMES_IN[to]?.[translated.from] || '';
    const words = document.createElement('span');
    words.textContent = from ? `Translated from ${from}` : 'Translated';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'chat-translate-toggle';
    toggle.dataset.chatToggle = '';
    toggle.textContent = data.showing === 'translation' ? 'Show original' : 'Show translation';
    toggle.setAttribute('aria-pressed', data.showing === 'original' ? 'true' : 'false');
    small.append(words, ' · ', toggle);
    textEl(line)?.after(' ', small);
  }

  function translateButton(line) {
    if (line.querySelector('.chat-translate-button')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chat-translate-button';
    button.dataset.chatTranslate = '';
    button.textContent = 'Translate';
    textEl(line)?.after(' ', button);
  }

  function pageNotice() {
    if (noticeShown) return;
    const first = document.querySelector('[data-chat-message]');
    if (!first) return;
    noticeShown = true;
    const note = document.createElement('p');
    note.className = 'chat-translate-notice';
    note.setAttribute('role', 'status');
    note.textContent = 'Translation is not available right now, so messages show as they were written.';
    first.parentElement.insertBefore(note, first);
  }

  async function request(line, to) {
    const response = await fetch(`/api/v1/messages/${encodeURIComponent(line.dataset.thread)}/translate`, {
      method: 'POST', credentials: 'same-origin',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrf() },
      body: JSON.stringify({ index: Number(line.dataset.index || 0), to }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) { const error = new Error(body?.error?.message || 'Translation failed'); error.status = response.status; error.code = body?.error?.code; throw error; }
    return body;
  }

  async function translate(line, to, { manual = false } = {}) {
    const data = info(line), mine = generation;
    clearExtras(line);
    if (data.translations[to]) { showTranslation(line, to); label(line, to); return; }
    line.setAttribute('aria-busy', 'true');
    try {
      const result = await request(line, to);
      if (mine !== generation || language() !== to) return;
      line.removeAttribute('aria-busy');
      if (!result.translated) { showOriginal(line); return; }
      data.translations[to] = result;
      showTranslation(line, to);
      label(line, to);
    } catch (error) {
      if (mine !== generation) return;
      line.removeAttribute('aria-busy');
      if (error.code === 'TRANSLATION_NOT_ALLOWED') {
        const note = document.createElement('small');
        note.className = 'chat-translate-note';
        note.textContent = 'This message can only be shown as it was written.';
        textEl(line)?.after(' ', note);
      } else if (manual) {
        const note = document.createElement('small');
        note.className = 'chat-translate-note';
        note.textContent = 'Translation is not available right now.';
        textEl(line)?.after(' ', note);
      } else {
        translateButton(line);
        pageNotice();
      }
    }
  }

  function pump() {
    while (running < 2 && queue.length) {
      const [line, to] = queue.shift();
      running += 1;
      translate(line, to).finally(() => { running -= 1; pump(); });
    }
  }

  function refresh() {
    generation += 1;
    queue.length = 0;
    autoCount = 0;
    fillWriterLanguage();
    const to = language();
    // Newest messages first: they matter most when a page holds many.
    const lines = [...document.querySelectorAll('[data-chat-message]')].reverse();
    for (const line of lines) {
      info(line);
      clearExtras(line);
      showOriginal(line);
      if (line.dataset.mine === 'true') continue;
      const from = line.dataset.lang || '';
      if (from === to) continue;
      if (from && autoCount < AUTO_LIMIT) { autoCount += 1; queue.push([line, to]); }
      else translateButton(line);
    }
    pump();
  }

  document.addEventListener('click', event => {
    const toggle = event.target.closest?.('[data-chat-toggle]');
    if (toggle) {
      const line = toggle.closest('[data-chat-message]'), to = language();
      if (info(line).showing === 'translation') showOriginal(line); else showTranslation(line, to);
      label(line, to);
      line.querySelector('[data-chat-toggle]')?.focus();
      return;
    }
    const button = event.target.closest?.('[data-chat-translate]');
    if (button) {
      const line = button.closest('[data-chat-message]');
      button.disabled = true;
      button.textContent = 'Translating…';
      translate(line, language(), { manual: true });
    }
  });
  document.addEventListener('submit', event => {
    if (event.target.matches?.('form[data-chat-form]')) fillWriterLanguage();
  }, true);
  window.addEventListener('classicmart:languagechange', refresh);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh, { once: true });
  else refresh();
})();
