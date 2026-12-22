(() => {
  'use strict';
  // Buy together: the group price box on a product and the group page.
  if (window.ClassicMartGroupBuy) return;
  const NAME_KEY = 'classic-mart:group-name';
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[character]);
  const money = (minor, currency) => {
    const zero = ['UGX', 'RWF', 'BIF', 'KMF', 'DJF', 'GNF', 'XAF', 'XOF'].includes(currency);
    try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'UGX', maximumFractionDigits: zero ? 0 : 2 }).format(zero ? Number(minor || 0) : Number(minor || 0) / 100); }
    catch { return `${currency} ${minor}`; }
  };
  const store = { get: key => { try { return localStorage.getItem(key) || ''; } catch { return ''; } }, set: (key, value) => { try { localStorage.setItem(key, value); } catch { /* optional */ } } };
  const hoursLeft = minutes => (minutes >= 60 ? `${Math.floor(minutes / 60)} h left` : `${Math.max(1, minutes)} min left`);
  let csrfToken = document.querySelector('#groupCsrf')?.value || '';

  async function send(path, body) {
    if (!csrfToken) {
      const fresh = await fetch('/api/v1/group-buys/products/none', { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(response => response.json()).catch(() => ({}));
      csrfToken = fresh.csrfToken || '';
    }
    const response = await fetch(path, { method: 'POST', credentials: 'same-origin',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify(body || {}) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error?.message || 'That did not work. Try again.');
    return payload;
  }
  // Phone alerts tell members when the group fills, if this phone has them on.
  const device = async () => (window.ClassicMartPhoneAlerts?.endpoint ? await window.ClassicMartPhoneAlerts.endpoint().catch(() => '') : '');

  // ---------- Taking a place: one per phone number ----------
  const signInHref = () => `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
  const joinNote = join => (join?.mode === 'code' ? 'Joining is free. We text you a code: one place per phone number.'
    : join?.mode === 'sign_in' ? 'Joining is free. Sign in to take a place.' : 'Joining is free.');
  // The same steps on a product and on the group page: name and phone, then
  // the code from the text message. Signed-in shoppers whose number is
  // already confirmed skip the code.
  function placeFields(join, action) {
    if (join?.mode === 'sign_in') return `<p>Sign in to take a place in a group.</p><a class="cm-group-primary" href="${escapeHtml(signInHref())}">Sign in to join</a>`;
    const name = `<label>Your first name<input name="name" maxlength="40" autocomplete="given-name" required value="${escapeHtml(store.get(NAME_KEY))}"></label>`;
    const go = action.startsWith('start:') ? 'Start the group' : 'Join the group';
    if (join?.mode !== 'code') {
      const note = join?.mode === 'account' ? `<small>Your place uses your confirmed phone number ending ${escapeHtml(join.phoneEnding)}.</small>` : '';
      return `${name}<button type="submit">${go}</button>${note}`;
    }
    return `${name}<label>Your phone number<input name="phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="30" required placeholder="0772 123 456"></label>`
      + `<label data-group-code hidden>The 6-digit code we texted you<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6"></label>`
      + `<button type="submit" data-group-next="${go}">Text me a code</button><button type="button" class="cm-group-resend" data-group-resend hidden>Send a new code</button><small data-group-sent>One place per phone number.</small>`;
  }
  function placeForm(action, join) {
    if (join?.mode === 'sign_in') return `<div class="cm-group-name">${placeFields(join, action)}</div>`;
    return `<form class="cm-group-name" data-group-name-form="${escapeHtml(action)}" data-step="${join?.mode === 'code' ? 'phone' : 'ready'}">${placeFields(join, action)}</form>`;
  }
  function codeStep(form, on) {
    const code = form.querySelector('[data-group-code]'), submit = form.querySelector('button[type="submit"]'), resend = form.querySelector('[data-group-resend]');
    if (!code || !submit) return;
    form.dataset.step = on ? 'code' : 'phone';
    code.hidden = !on;
    code.querySelector('input').required = on;
    if (resend) resend.hidden = !on;
    if (!submit.dataset.first) submit.dataset.first = submit.textContent;
    submit.textContent = on ? submit.dataset.groupNext : submit.dataset.first;
    if (!on) { code.querySelector('input').value = ''; const sent = form.querySelector('[data-group-sent]'); if (sent) sent.textContent = 'One place per phone number.'; }
  }
  /** Runs one step of the form: asks for the code, or takes the place. Returns the group once taken. */
  async function takePlace(form, action) {
    const value = name => form.querySelector(`[name="${name}"]`)?.value.trim() || '';
    const name = value('name'), phone = value('phone'), code = value('code');
    if (name) store.set(NAME_KEY, name);
    const target = action.startsWith('start:') ? { productId: action.slice(6) } : { token: action.slice(5) };
    if (form.dataset.step === 'phone') {
      const result = await send('/api/v1/group-buys/phone-code', { phone, ...target });
      codeStep(form, true);
      const sent = form.querySelector('[data-group-sent]');
      if (sent) {
        sent.innerHTML = `<span>We texted a code to the number ending ${escapeHtml(result.phoneEnding)}.</span>${result.developmentCode ? ` <span>Development code: ${escapeHtml(result.developmentCode)}</span>` : ''}`;
      }
      form.querySelector('[name="code"]')?.focus();
      return null;
    }
    const extra = await device();
    const body = { name, ...(phone ? { phone } : {}), ...(code ? { code } : {}), ...(extra ? { device: extra } : {}) };
    const result = target.productId ? await send('/api/v1/group-buys', { productId: target.productId, ...body })
      : await send(`/api/v1/group-buys/${encodeURIComponent(target.token)}/join`, body);
    return result.group;
  }
  // A changed number needs a new code; "Send a new code" asks again.
  document.addEventListener('input', event => {
    const form = event.target.closest?.('form[data-step="code"]');
    if (form && event.target.name === 'phone') codeStep(form, false);
  });
  document.addEventListener('click', event => {
    const resend = event.target.closest('[data-group-resend]');
    if (!resend) return;
    const form = resend.closest('form');
    codeStep(form, false);
    form.requestSubmit();
  });

  // ---------- The box on a product ----------
  function renderOffer(slot, data) {
    const { offer, groups, mine } = data;
    if (!offer) { slot.hidden = true; return; }
    slot.joinMethod = data.join || { mode: 'code' };
    const head = `<div class="cm-group-offer-head"><span class="cm-group-badge">Buy together</span><strong>${escapeHtml(money(offer.groupPriceMinor, offer.currency))}</strong><del>${escapeHtml(money(offer.regularPriceMinor, offer.currency))}</del></div><p><span>Save ${escapeHtml(offer.savingPercent)}% when ${escapeHtml(offer.groupSize)} people buy together.</span> <span>${joinNote(slot.joinMethod)}</span></p>`;
    let body = '';
    if (mine) {
      body = mine.status === 'complete'
        ? `<a class="cm-group-primary" href="/group/${encodeURIComponent(mine.token)}">Your group is full: buy at the group price</a>`
        : `<a class="cm-group-primary" href="/group/${encodeURIComponent(mine.token)}">Your group: ${escapeHtml(mine.joined)} of ${escapeHtml(mine.groupSize)} joined. Share it</a>`;
    } else {
      const join = groups.map(group => `<button type="button" class="cm-group-join" data-group-token="${escapeHtml(group.token)}"><span>Join ${escapeHtml(group.leader)}'s group</span><small><span>${group.spotsLeft === 1 ? '1 spot left' : `${escapeHtml(group.spotsLeft)} spots left`}</span> · <span>${escapeHtml(hoursLeft(group.minutesLeft))}</span></small></button>`).join('');
      body = `${join ? `<div class="cm-group-open">${join}</div>` : ''}<button type="button" class="cm-group-primary" data-group-start="${escapeHtml(slot.dataset.productId)}">Start a group</button>`;
    }
    slot.innerHTML = head + body;
    slot.hidden = false;
  }
  async function mountOffer(slot) {
    if (slot.dataset.groupReady === 'true') return;
    slot.dataset.groupReady = 'true';
    try {
      const response = await fetch(`/api/v1/group-buys/products/${encodeURIComponent(slot.dataset.productId)}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      const payload = await response.json().catch(() => ({}));
      if (payload.csrfToken) csrfToken = payload.csrfToken;
      if (response.ok) renderOffer(slot, payload); else slot.hidden = true;
    } catch { slot.hidden = true; }
  }
  document.addEventListener('click', event => {
    const slot = event.target.closest('[data-group-buy]');
    if (!slot) return;
    const start = event.target.closest('[data-group-start]'), join = event.target.closest('[data-group-token]');
    if (!start && !join) return;
    const action = start ? `start:${start.dataset.groupStart}` : `join:${join.dataset.groupToken}`;
    slot.querySelector('.cm-group-name')?.remove();
    (start || join).insertAdjacentHTML('afterend', placeForm(action, slot.joinMethod));
    slot.querySelector('.cm-group-name input, .cm-group-name a')?.focus();
  });
  document.addEventListener('submit', async event => {
    const form = event.target.closest('[data-group-name-form]');
    if (!form) return;
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    form.querySelector('[role="alert"]')?.remove();
    try {
      const group = await takePlace(form, form.dataset.groupNameForm);
      if (group) location.assign(`/group/${encodeURIComponent(group.token)}`); else button.disabled = false;
    } catch (error) {
      button.disabled = false;
      form.insertAdjacentHTML('beforeend', `<p class="cm-group-error" role="alert">${escapeHtml(error.message)}</p>`);
    }
  });
  const mountAll = root => (root || document).querySelectorAll?.('[data-group-buy]').forEach(mountOffer);
  new MutationObserver(records => { for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1) { if (node.matches?.('[data-group-buy]')) mountOffer(node); else mountAll(node); } })
    .observe(document.documentElement, { childList: true, subtree: true });

  // ---------- The group page ----------
  function groupPage(page) {
    const token = page.dataset.token, status = page.querySelector('[data-group-status]');
    const title = document.querySelector('.cm-group-product h2')?.textContent.trim() || 'this';
    const price = document.querySelector('.cm-group-prices strong')?.textContent.trim() || '';
    const link = new URL(`/group/${encodeURIComponent(token)}`, location.origin).href;
    const whatsapp = page.querySelector('[data-group-whatsapp]');
    // The invitation is written in the language the page is shown in.
    const say = text => window.ClassicMartLanguage?.translate?.(text) || text;
    const invite = () => `${say('Join my group on Classic Mart so we all pay less. Joining is free.')} ${title}: ${price}\n${link}`;
    const share = () => { if (whatsapp) whatsapp.href = `https://wa.me/?text=${encodeURIComponent(invite())}`; };
    share();
    whatsapp?.addEventListener('click', share);
    page.querySelector('[data-group-copy]')?.addEventListener('click', async event => {
      try { await navigator.clipboard.writeText(link); event.target.textContent = say('Link copied'); } catch { if (status) status.textContent = link; }
    });
    const timer = page.querySelector('[data-group-timer]');
    const tick = () => {
      const minutes = Math.round((new Date(page.dataset.expires).getTime() - Date.now()) / 60_000);
      if (timer) timer.textContent = minutes > 0 ? `Closes in ${minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`}` : 'Closing now';
    };
    if (timer) { tick(); setInterval(tick, 30_000); }
    const form = page.querySelector('#groupJoinForm');
    if (form) {
      const input = form.querySelector('input[name="name"]');
      if (input && !input.value) input.value = store.get(NAME_KEY);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const button = form.querySelector('button[type="submit"]');
        button.disabled = true;
        if (status) status.textContent = '';
        try {
          const group = await takePlace(form, `join:${token}`);
          if (group) location.reload(); else button.disabled = false;
        } catch (error) { button.disabled = false; if (status) status.textContent = error.message; }
      });
    }
    page.querySelector('[data-group-claim]')?.addEventListener('click', async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const result = await send(`/api/v1/group-buys/${encodeURIComponent(token)}/claim`, {});
        window.ClassicMartCart?.refresh?.().catch(() => {});
        location.assign(result.checkout || '/checkout');
      } catch (error) { button.disabled = false; if (status) status.textContent = error.message; }
    });
    page.querySelectorAll('[data-local-time]').forEach(element => {
      const when = new Date(element.getAttribute('datetime'));
      if (Number.isFinite(when.getTime())) element.textContent = when.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
    });
  }

  window.ClassicMartGroupBuy = Object.freeze({ mountAll });
  const start = () => { mountAll(document); const page = document.querySelector('[data-group-page]'); if (page) groupPage(page); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
})();
