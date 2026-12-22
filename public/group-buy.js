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

  // ---------- The box on a product ----------
  function nameForm(action) {
    return `<form class="cm-group-name" data-group-name-form="${escapeHtml(action)}"><label>Your first name<input name="name" maxlength="40" autocomplete="given-name" required value="${escapeHtml(store.get(NAME_KEY))}"></label><button type="submit">Continue</button></form>`;
  }
  function renderOffer(slot, data) {
    const { offer, groups, mine } = data;
    if (!offer) { slot.hidden = true; return; }
    const head = `<div class="cm-group-offer-head"><span class="cm-group-badge">Buy together</span><strong>${escapeHtml(money(offer.groupPriceMinor, offer.currency))}</strong><del>${escapeHtml(money(offer.regularPriceMinor, offer.currency))}</del></div><p>Save ${escapeHtml(offer.savingPercent)}% when ${escapeHtml(offer.groupSize)} people buy together. Joining is free and needs no account.</p>`;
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
  async function act(slot, action, name) {
    store.set(NAME_KEY, name);
    const extra = await device();
    const result = action.startsWith('start:')
      ? await send('/api/v1/group-buys', { productId: action.slice(6), name, ...(extra ? { device: extra } : {}) })
      : await send(`/api/v1/group-buys/${encodeURIComponent(action.slice(5))}/join`, { name, ...(extra ? { device: extra } : {}) });
    location.assign(`/group/${encodeURIComponent(result.group.token)}`);
  }
  document.addEventListener('click', event => {
    const slot = event.target.closest('[data-group-buy]');
    if (!slot) return;
    const start = event.target.closest('[data-group-start]'), join = event.target.closest('[data-group-token]');
    if (!start && !join) return;
    const action = start ? `start:${start.dataset.groupStart}` : `join:${join.dataset.groupToken}`;
    slot.querySelector('.cm-group-name')?.remove();
    (start || join).insertAdjacentHTML('afterend', nameForm(action));
    slot.querySelector('.cm-group-name input')?.focus();
  });
  document.addEventListener('submit', async event => {
    const form = event.target.closest('[data-group-name-form]');
    if (!form) return;
    event.preventDefault();
    const slot = form.closest('[data-group-buy]'), button = form.querySelector('button');
    const name = form.querySelector('input').value.trim();
    if (!name) return;
    button.disabled = true;
    try { await act(slot, form.dataset.groupNameForm, name); }
    catch (error) {
      button.disabled = false;
      form.querySelector('[role="alert"]')?.remove();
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
        const button = form.querySelector('button');
        button.disabled = true;
        try {
          store.set(NAME_KEY, input.value.trim());
          const extra = await device();
          await send(`/api/v1/group-buys/${encodeURIComponent(token)}/join`, { name: input.value.trim(), ...(extra ? { device: extra } : {}) });
          location.reload();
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
