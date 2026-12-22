(() => {
  'use strict';
  // Easy view (bigger text, high contrast, read aloud, data saver), the
  // offline banner, and product alerts that work without an account.
  // Settings stay on this device only.
  const PREFS_KEY = 'classic-mart:ease:v1';
  const root = document.documentElement;
  const read = () => { try { const value = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); return value && typeof value === 'object' ? value : {}; } catch { return {}; } };
  const write = value => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(value)); } catch { /* Storage is optional. */ } };
  let prefs = read();
  const serverLowData = root.dataset.lowData === 'true';

  function apply() {
    root.classList.toggle('cm-ease-large', Boolean(prefs.large));
    root.classList.toggle('cm-ease-contrast', Boolean(prefs.contrast));
    root.classList.toggle('cm-ease-read', Boolean(prefs.read));
    root.dataset.lowData = serverLowData || prefs.saver ? 'true' : 'false';
  }
  // Runs before the page paints, so the chosen view never flashes.
  apply();

  const $ = (selector, scope = document) => scope.querySelector(selector);
  const SETTINGS = [
    ['large', 'Bigger text', 'Makes words and buttons larger'],
    ['contrast', 'High contrast', 'Stronger colours and underlined links'],
    ['read', 'Read aloud when I tap', 'Tap any text to hear it'],
    ['saver', 'Data saver', 'Loads fewer pictures on slow or costly internet'],
  ];
  const listeners = new Set();

  function set(name, value) {
    if (name === 'normal') { prefs = { ...prefs, large: false, contrast: false, read: false }; }
    else if (SETTINGS.some(([key]) => key === name)) prefs = { ...prefs, [name]: Boolean(value), chosen: true };
    write(prefs);
    apply();
    if (!prefs.read) window.speechSynthesis?.cancel?.();
    listeners.forEach(listener => listener(prefs));
    return { ...prefs };
  }

  // ---- Read aloud on tap -------------------------------------------------
  const READABLE = 'h1,h2,h3,h4,p,li,label,button,a,summary,td,th,dt,dd,figcaption,blockquote,.price,[role="status"],input[placeholder]';
  let highlighted = null;
  function textOf(element) {
    if (element.matches('input')) return element.getAttribute('aria-label') || element.placeholder || '';
    const label = element.getAttribute('aria-label');
    const text = (element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim();
    return (text.length >= 2 ? text : label || text).slice(0, 400);
  }
  function speak(text) {
    const synth = window.speechSynthesis;
    if (!synth || !text) return;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = root.lang || 'en';
    utterance.rate = 0.95;
    synth.speak(utterance);
  }
  function readElement(target) {
    if (!prefs.read || !(target instanceof Element) || target.closest('.cm-ease-panel, .cm-assistant-panel')) return;
    const element = target.closest(READABLE);
    if (!element) return;
    const text = textOf(element);
    if (!text) return;
    highlighted?.classList.remove('cm-ease-reading');
    highlighted = element;
    element.classList.add('cm-ease-reading');
    setTimeout(() => element.classList.remove('cm-ease-reading'), 1800);
    speak(text);
  }
  document.addEventListener('pointerdown', event => readElement(event.target), { passive: true });
  document.addEventListener('focusin', event => { if (event.target.matches?.(':focus-visible')) readElement(event.target); });

  // ---- Easy view button and panel ----------------------------------------
  let button = null;
  let panel = null;
  function buildPanel() {
    if (panel || !document.body) return;
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-ease-button';
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', 'cmEasePanel');
    button.setAttribute('aria-label', 'Easy view: language, bigger text, contrast, read aloud and data saver');
    button.innerHTML = '<span aria-hidden="true">Aa</span>';
    panel = document.createElement('section');
    panel.id = 'cmEasePanel';
    panel.className = 'cm-ease-panel';
    panel.hidden = true;
    panel.setAttribute('aria-label', 'Easy view settings');
    const site = window.ClassicMartLanguage;
    const languageRow = site ? `<label class="cm-ease-language"><b>Language</b><select data-site-language-select translate="no">${Object.entries(site.languages).map(([code, language]) => `<option value="${code}" lang="${code}"${code === site.current ? ' selected' : ''}>${language.name}</option>`).join('')}</select></label>` : '';
    panel.innerHTML = `<div class="cm-ease-head"><strong>Easy view</strong><button type="button" class="cm-ease-close" aria-label="Close easy view">×</button></div>${languageRow}${SETTINGS.map(([key, title, help]) => `<label class="cm-ease-row"><input type="checkbox" data-ease="${key}"><span><b>${title}</b><small>${help}</small></span></label>`).join('')}<p class="cm-ease-tip">You can also say "bigger text" or "high contrast" to Classic, the voice assistant.</p><div class="cm-ease-move"><p>Drag the voice and Aa buttons anywhere on the screen. They stay where you put them.</p><button type="button" data-floating-reset>Put them back in the corners</button></div>`;
    button.setAttribute('data-floating-tool', '');
    panel.setAttribute('data-floating-tool', '');
    document.body.append(button, panel);
    const sync = () => {
      panel.querySelectorAll('[data-ease]').forEach(input => { input.checked = Boolean(prefs[input.dataset.ease]); });
      button.classList.toggle('active', Boolean(prefs.large || prefs.contrast || prefs.read || prefs.saver));
    };
    sync();
    listeners.add(sync);
    const toggle = open => {
      panel.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
      if (open) panel.querySelector('input')?.focus();
    };
    button.addEventListener('click', () => toggle(panel.hidden));
    panel.querySelector('.cm-ease-close').addEventListener('click', () => { toggle(false); button.focus(); });
    panel.addEventListener('change', event => {
      const input = event.target.closest('[data-ease]');
      if (!input) return;
      set(input.dataset.ease, input.checked);
      if (input.dataset.ease === 'read' && input.checked) speak('Read aloud is on. Tap any text to hear it.');
    });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && !panel.hidden) { toggle(false); button.focus(); } });
    document.addEventListener('pointerdown', event => { if (!panel.hidden && !panel.contains(event.target) && !button.contains(event.target)) toggle(false); });
  }

  // ---- Weak and lost connections -----------------------------------------
  let banner = null;
  function connectionBanner(online) {
    if (!document.body) return;
    if (!banner) {
      banner = document.createElement('div');
      banner.className = 'cm-net-banner';
      banner.setAttribute('role', 'status');
      banner.setAttribute('aria-live', 'polite');
      document.body.append(banner);
    }
    banner.classList.toggle('online', online);
    banner.textContent = online
      ? 'You are back online.'
      : 'You are offline. Pages you opened before still work, and anything you add to your cart is saved until you reconnect.';
    banner.hidden = false;
    clearTimeout(banner.timer);
    if (online) banner.timer = setTimeout(() => { banner.hidden = true; }, 3500);
  }
  window.addEventListener('offline', () => connectionBanner(false));
  window.addEventListener('online', () => connectionBanner(true));

  // A slow or metered connection turns data saver on once, unless the shopper
  // has already chosen for themselves.
  function suggestDataSaver() {
    const connection = navigator.connection;
    if (prefs.chosen || prefs.saver || !connection) return;
    if (!(connection.saveData || ['slow-2g', '2g'].includes(connection.effectiveType))) return;
    set('saver', true);
    window.ClassicMartFlash?.show?.('Your connection looks slow, so Data saver is on. Turn it off any time from the Aa button.');
  }

  // ---- Product alerts that need no account --------------------------------
  const ALERT_EMAIL_KEY = 'classic-mart:alert-email:v1';
  const signedIn = () => $('[data-storefront-authenticated]')?.dataset.storefrontAuthenticated === 'true';
  const csrf = () => window.ClassicMartCart?.getCsrfToken?.() || $('meta[name="csrf-token"]')?.content || '';
  function rememberedEmail() {
    try {
      const own = localStorage.getItem(ALERT_EMAIL_KEY);
      if (own) return own;
      const checkout = JSON.parse(localStorage.getItem('classic-mart:guest-checkout:v1') || 'null');
      return typeof checkout?.email === 'string' ? checkout.email : '';
    } catch { return ''; }
  }
  let phoneWanted = false;
  function askEmail({ opener, type, name } = {}) {
    phoneWanted = false;
    return new Promise(resolve => {
      const dialog = document.createElement('dialog');
      dialog.className = 'cm-alert-dialog';
      const what = type === 'restock' ? 'back in stock' : 'cheaper';
      // Where the browser can show alerts, the same alert can also reach this phone.
      const phoneOption = window.ClassicMartPhoneAlerts?.supported?.() && Notification.permission !== 'denied'
        ? '<label class="cm-alert-keep cm-alert-phone"><input type="checkbox" class="cm-alert-phone-input" checked> Also alert this phone</label>' : '';
      dialog.innerHTML = `<form method="dialog" class="cm-alert-form"><h2>Tell me when it is ${what}</h2>${name ? '<p class="cm-alert-name"><strong></strong></p>' : ''}<p>We email you once. No account needed.</p><label><span>Your email</span><input type="email" required maxlength="254" autocomplete="email" placeholder="you@example.com"></label><label class="cm-alert-keep"><input type="checkbox" checked> Remember this email on this device</label>${phoneOption}<p class="cm-alert-error" role="alert"></p><div><button type="button" value="cancel" class="cm-alert-cancel">Cancel</button><button type="submit" value="save">Save alert</button></div></form>`;
      if (name) dialog.querySelector('strong').textContent = name;
      // Inside an open product preview the rest of the page is inert, so the
      // email box opens within that preview.
      const host = [...document.querySelectorAll('[aria-modal="true"], dialog[open]')].find(element => !element.closest('[inert]') && element.getClientRects().length) || document.body;
      host.append(dialog);
      const input = dialog.querySelector('input[type="email"]');
      input.value = rememberedEmail();
      const finish = value => { dialog.close(); dialog.remove(); opener?.focus?.(); resolve(value); };
      dialog.querySelector('.cm-alert-cancel').addEventListener('click', () => finish(null));
      dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
      dialog.querySelector('form').addEventListener('submit', event => {
        event.preventDefault();
        if (!input.checkValidity()) { dialog.querySelector('.cm-alert-error').textContent = 'Enter a valid email address.'; input.focus(); return; }
        const email = input.value.trim().toLowerCase();
        phoneWanted = Boolean(dialog.querySelector('.cm-alert-phone-input')?.checked);
        try { if (dialog.querySelector('.cm-alert-keep input').checked) localStorage.setItem(ALERT_EMAIL_KEY, email); else localStorage.removeItem(ALERT_EMAIL_KEY); } catch { /* Storage is optional. */ }
        finish(email);
      });
      dialog.showModal();
      input.focus();
    });
  }
  async function post(path, body) {
    if (window.ClassicMartCart?.ready) await window.ClassicMartCart.ready;
    const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrf() }, body: JSON.stringify(body) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error?.message || 'The alert could not be saved.');
    return payload;
  }
  // Returns a sentence for the page or the voice assistant to show.
  async function follow(productId, type, { opener = null, name = '', email = '', ask = true } = {}) {
    const kind = type === 'restock' ? 'restock' : 'price_drop';
    const done = kind === 'restock' ? 'Saved. We will tell you when it is back in stock.' : 'Saved. We will tell you when the price drops.';
    try {
      if (signedIn()) {
        await post(`/api/v1/storefront/alerts/${encodeURIComponent(productId)}`, { type: kind });
        return done;
      }
      let address = email || '';
      if (!address && ask) address = await askEmail({ opener, type: kind, name });
      if (!address) return ask ? '' : 'needs_email';
      const device = phoneWanted ? await window.ClassicMartPhoneAlerts.enable().catch(() => '') : '';
      await post(`/api/v1/storefront/guest-alerts/${encodeURIComponent(productId)}`, { email: address, type: kind, ...(device ? { device } : {}) });
      return device ? `${done} We will email ${address} and alert this phone.` : `${done} We will email ${address}.`;
    } catch (error) { return error.message || 'The alert could not be saved.'; }
  }

  window.ClassicMartAlerts = { follow, rememberedEmail };
  window.ClassicMartEase = { set, get: () => ({ ...prefs }), speak, onChange: listener => listeners.add(listener) };

  // Every page gets a back-to-top button; the home page already has its own.
  function backToTop() {
    if (document.getElementById('backToTop') || document.querySelector('.cm-back-to-top')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-back-to-top';
    button.setAttribute('aria-label', 'Back to top');
    button.setAttribute('data-floating-tool', '');
    button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>';
    button.addEventListener('click', () => window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
    const toggle = () => button.classList.toggle('show', window.scrollY > 600);
    window.addEventListener('scroll', toggle, { passive: true });
    document.body.append(button);
    toggle();
  }

  const start = () => {
    buildPanel();
    backToTop();
    // Arrived from a friend's invite link.
    const params = new URLSearchParams(location.search);
    if (params.get('invited') === '1') {
      params.delete('invited');
      history.replaceState(history.state, '', location.pathname + (params.size ? `?${params}` : '') + location.hash);
      setTimeout(() => window.ClassicMartFlash?.show('A friend invited you to Classic Mart. Buy without an account, or join free and you both get points after your first order.'), 600);
    }
    suggestDataSaver();
    if (navigator.onLine === false) connectionBanner(false);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
