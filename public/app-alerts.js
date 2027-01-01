(() => {
  'use strict';
  // Two easy wins for phones: put Classic Mart on the home screen like an
  // app, and get an alert when an order moves or a followed price drops.
  // Both work without an account.
  if (window.ClassicMartPhoneAlerts) return;
  const STATE_KEY = 'classic-mart:phone-alerts';
  const VISITS_KEY = 'classic-mart:visits';
  const INSTALL_DISMISSED_KEY = 'classic-mart:install-dismissed';
  const LINKED_KEY = 'classic-mart:phone-alerts-linked';
  const DAY = 24 * 60 * 60_000;
  const store = {
    get: (key, area = localStorage) => { try { return area.getItem(key); } catch { return null; } },
    set: (key, value, area = localStorage) => { try { area.setItem(key, value); } catch { /* Storage is optional. */ } },
  };
  const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  const iPhone = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;

  // ---------- Phone alerts ----------
  let settingsTask = null;
  function settings() {
    settingsTask ||= fetch('/api/v1/web-push/key', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(async response => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.publicKey) throw new Error(payload.error?.message || 'Phone alerts are not available right now.');
        return payload;
      });
    settingsTask.catch(() => { settingsTask = null; });
    return settingsTask;
  }
  async function post(path, body) {
    const { csrfToken } = await settings();
    const response = await fetch(path, {
      method: 'POST', credentials: 'same-origin',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error?.message || 'Phone alerts could not be saved.');
    return payload;
  }
  function keyBytes(base64) {
    const raw = atob(base64.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(base64.length / 4) * 4, '='));
    return Uint8Array.from(raw, character => character.charCodeAt(0));
  }
  function sameKey(buffer, base64) {
    if (!buffer) return true;
    const own = new Uint8Array(buffer), wanted = keyBytes(base64);
    return own.length === wanted.length && own.every((value, index) => value === wanted[index]);
  }
  async function registration() {
    return await navigator.serviceWorker.getRegistration('/') || navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
  }
  async function currentSubscription() {
    if (!supported()) return null;
    const existing = await navigator.serviceWorker.getRegistration('/');
    return existing ? existing.pushManager.getSubscription() : null;
  }
  const subscriptionBody = (subscription, extra = {}) => {
    const json = subscription.toJSON();
    return { subscription: { endpoint: json.endpoint, expirationTime: json.expirationTime ?? null, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } }, language: window.ClassicMartLanguage?.current || 'en', ...extra };
  };

  /** Asks once, then remembers this phone. Returns its alert address (endpoint). */
  async function enable({ orderId = '' } = {}) {
    if (!supported()) throw new Error(iPhone() && !standalone() ? 'On iPhone, add Classic Mart to your Home Screen first, then turn on alerts there.' : 'This browser cannot show alerts.');
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('Alerts are blocked. Allow notifications for Classic Mart in your browser settings.');
    const { publicKey } = await settings();
    const worker = await registration();
    await navigator.serviceWorker.ready;
    let subscription = await worker.pushManager.getSubscription();
    // A subscription made for another server key cannot receive our alerts.
    if (subscription && !sameKey(subscription.options?.applicationServerKey, publicKey)) { await subscription.unsubscribe(); subscription = null; }
    subscription ||= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    await post('/api/v1/web-push/subscriptions', subscriptionBody(subscription, orderId ? { orderId } : {}));
    store.set(STATE_KEY, 'on');
    store.set(LINKED_KEY, signedIn() ? 'account' : 'guest', sessionStorage);
    return subscription.endpoint;
  }
  async function disable() {
    const subscription = await currentSubscription();
    if (subscription) {
      await post('/api/v1/web-push/subscriptions/stop', { endpoint: subscription.endpoint }).catch(() => {});
      await subscription.unsubscribe().catch(() => {});
    }
    store.set(STATE_KEY, 'off');
  }
  async function status(orderId = '') {
    if (!supported()) return { supported: false, iphoneNeedsHomeScreen: iPhone() && !standalone() };
    if (Notification.permission === 'denied') return { supported: true, blocked: true };
    const subscription = await currentSubscription();
    if (!subscription || store.get(STATE_KEY) !== 'on') return { supported: true, on: false };
    if (!orderId) return { supported: true, on: true };
    const result = await post('/api/v1/web-push/subscriptions/status', { endpoint: subscription.endpoint, orderId }).catch(() => ({ active: false }));
    // On an order page, "on" means this phone follows this order (or its account does).
    return { supported: true, on: Boolean(result.active && (result.following || result.account)) };
  }
  async function endpoint() { return store.get(STATE_KEY) === 'on' ? (await currentSubscription())?.endpoint || '' : ''; }
  const signedIn = () => document.querySelector('[data-storefront-authenticated]')?.dataset.storefrontAuthenticated === 'true' || Boolean(document.querySelector('meta[name="csrf-token"]'));

  // Keeps the server's copy in step: the account in use now and the language.
  async function refresh() {
    if (store.get(STATE_KEY) !== 'on' || !supported()) return;
    const want = signedIn() ? 'account' : 'guest';
    if (store.get(LINKED_KEY, sessionStorage) === want) return;
    const subscription = await currentSubscription().catch(() => null);
    if (!subscription) return;
    await post('/api/v1/web-push/subscriptions', subscriptionBody(subscription)).catch(() => {});
    store.set(LINKED_KEY, want, sessionStorage);
  }
  window.addEventListener('classicmart:languagechange', () => { store.set(LINKED_KEY, '', sessionStorage); refresh(); });

  const bell = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';
  async function mount(slot) {
    if (!slot || slot.dataset.phoneAlertsReady === 'true') return;
    slot.dataset.phoneAlertsReady = 'true';
    const orderId = slot.dataset.orderId || '';
    const render = async () => {
      const state = await status(orderId).catch(() => ({ supported: false }));
      slot.className = 'cm-phone-alerts';
      slot.hidden = false;
      if (!state.supported) {
        if (!state.iphoneNeedsHomeScreen) { slot.hidden = true; return; }
        slot.innerHTML = `<span class="cm-phone-alerts-icon">${bell}</span><div><strong>Get alerts on this phone</strong><p>On iPhone, add Classic Mart to your Home Screen first: tap Share, then Add to Home Screen. Then turn on alerts there.</p></div>`;
        return;
      }
      if (state.blocked) {
        slot.innerHTML = `<span class="cm-phone-alerts-icon">${bell}</span><div><strong>Alerts are blocked</strong><p>Allow notifications for Classic Mart in your browser settings, then come back here.</p></div>`;
        return;
      }
      const on = state.on;
      slot.innerHTML = on
        ? `<span class="cm-phone-alerts-icon on">${bell}</span><div><strong>${orderId ? 'This phone gets alerts for this order' : 'Alerts are on for this phone'}</strong><p>We tell you when it is packed, on the way and delivered, and when a price you follow drops.</p></div><button type="button" class="cm-phone-alerts-off">Turn off</button>`
        : `<span class="cm-phone-alerts-icon">${bell}</span><div><strong>Get alerts on this phone</strong><p>${orderId ? 'We tell you when your order is packed, on the way and delivered. No account needed.' : 'Order updates, deliveries and price drops, straight to this phone. No account needed.'}</p><p class="cm-phone-alerts-error" role="alert"></p></div><button type="button" class="cm-phone-alerts-on">Turn on alerts</button>`;
    };
    slot.addEventListener('click', async event => {
      const button = event.target.closest('button');
      if (!button) return;
      button.disabled = true;
      try {
        if (button.classList.contains('cm-phone-alerts-on')) {
          await enable({ orderId });
          window.ClassicMartFlash?.show?.('Alerts are on. We will tell this phone when something changes.');
        } else if (button.classList.contains('cm-phone-alerts-off')) {
          await disable();
        }
        await render();
      } catch (error) {
        button.disabled = false;
        const message = slot.querySelector('.cm-phone-alerts-error');
        if (message) message.textContent = error.message;
      }
    });
    await render();
  }
  const mountAll = root => (root || document).querySelectorAll?.('[data-phone-alerts]').forEach(mount);

  // ---------- Install as an app ----------
  function countVisit() {
    if (store.get('classic-mart:visit-counted', sessionStorage)) return Number(store.get(VISITS_KEY) || 0);
    const visits = Number(store.get(VISITS_KEY) || 0) + 1;
    store.set(VISITS_KEY, String(visits));
    store.set('classic-mart:visit-counted', '1', sessionStorage);
    return visits;
  }
  function installSheet({ ios }) {
    if (document.querySelector('.cm-install-sheet')) return;
    const sheet = document.createElement('section');
    sheet.className = 'cm-install-sheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-labelledby', 'cmInstallTitle');
    sheet.innerHTML = `<img src="/assets/pwa-192.png" alt="" width="52" height="52"><div class="cm-install-copy"><strong id="cmInstallTitle">Put Classic Mart on your home screen</strong><p>${ios ? 'Tap the Share button, then Add to Home Screen. It opens in one tap like an app.' : 'Opens in one tap like an app, works on slow internet and can alert you when your order moves.'}</p></div><div class="cm-install-actions">${ios ? '' : `<button type="button" class="cm-install-yes">Install</button>`}<button type="button" class="cm-install-later">Not now</button></div>`;
    const close = () => { sheet.classList.remove('open'); setTimeout(() => sheet.remove(), 250); };
    sheet.querySelector('.cm-install-later').addEventListener('click', () => { store.set(INSTALL_DISMISSED_KEY, String(Date.now())); close(); });
    sheet.querySelector('.cm-install-yes')?.addEventListener('click', async () => {
      const accepted = await window.ClassicMartInstall?.prompt?.();
      if (!accepted) store.set(INSTALL_DISMISSED_KEY, String(Date.now()));
      close();
    });
    document.body.append(sheet);
    requestAnimationFrame(() => sheet.classList.add('open'));
  }
  function maybeOfferInstall({ soon = false } = {}) {
    if (standalone() || !document.querySelector('header.site-header')) return;
    const dismissed = Number(store.get(INSTALL_DISMISSED_KEY) || 0);
    if (dismissed && Date.now() - dismissed < 14 * DAY) return;
    const ios = iPhone() && /safari/i.test(navigator.userAgent) && !/crios|fxios|edgios/i.test(navigator.userAgent);
    const ready = () => ios || window.ClassicMartInstall?.available?.();
    const show = () => {
      // Never on top of an open window or the assistant's first hello.
      if (!ready() || document.querySelector('dialog[open], [aria-modal="true"].open, .cm-assistant-welcome:not([hidden])')) return;
      installSheet({ ios });
    };
    setTimeout(show, soon ? 1500 : 8000);
  }

  function start() {
    const visits = countVisit();
    mountAll(document);
    refresh();
    // A returning shopper, or one who has just ordered, sees the offer once.
    if (visits >= 2 || document.querySelector('[data-phone-alerts][data-order-id]')) maybeOfferInstall();
    window.addEventListener('classicmart:installable', () => { if (visits >= 2) maybeOfferInstall({ soon: true }); }, { once: true });
  }

  window.ClassicMartPhoneAlerts = Object.freeze({ supported, enable, disable, status, endpoint, mount, mountAll });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
