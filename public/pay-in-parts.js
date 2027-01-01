(() => {
  'use strict';
  // Pay in parts: the box on a product, and the buttons on the plan page.
  if (window.ClassicMartPayInParts) return;
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[character]);
  const money = (minor, currency) => {
    const zero = ['UGX', 'RWF', 'JPY', 'KRW'].includes(currency);
    try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'UGX', maximumFractionDigits: zero ? 0 : 2 }).format(zero ? Number(minor || 0) : Number(minor || 0) / 100); }
    catch { return `${currency} ${minor}`; }
  };
  const say = text => window.ClassicMartLanguage?.translate?.(text) || text;
  const key = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`).replace(/[^A-Za-z0-9_-]/g, '');
  let csrfToken = document.querySelector('#planCsrf')?.value || '';

  async function send(path, body) {
    if (!csrfToken) {
      const fresh = await fetch('/api/v1/pay-in-parts/products/none', { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(response => response.json()).catch(() => ({}));
      csrfToken = fresh.csrfToken || '';
    }
    const response = await fetch(path, { method: 'POST', credentials: 'same-origin',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify(body || {}) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error?.message || 'That did not work. Try again.');
    return payload;
  }

  // ---------- The box on a product ----------
  // The option the shopper picked in the preview, if the preview offers options.
  const chosenVariant = slot => slot.closest('#productModal, .product-preview, [role="dialog"], main')?.querySelector('[data-preview-option].active')?.dataset.previewOption || '';
  function render(slot, data) {
    const { offer, plan, signedIn } = data;
    if (!offer && !plan) { slot.hidden = true; return; }
    if (plan) {
      slot.innerHTML = `<div class="cm-parts-head"><span class="cm-parts-badge">Pay in parts</span></div><p>${escapeHtml(`You are paying for this in parts: ${money(plan.paidMinor, data.currency)} of ${money(plan.totalMinor, data.currency)} paid.`)}</p><a class="cm-parts-primary" href="/pay-in-parts/${encodeURIComponent(plan.id)}">See my plan</a>`;
      slot.hidden = false;
      return;
    }
    const weeks = Number(slot.dataset.weeks || offer.defaultWeeks);
    const option = offer.options.find(item => item.weeks === weeks) || offer.options[0];
    const next = `/products/${encodeURIComponent(slot.dataset.productId)}`;
    slot.innerHTML = `<div class="cm-parts-head"><span class="cm-parts-badge">Pay in parts</span><strong>${escapeHtml(`Pay ${money(option.depositMinor, offer.currency)} today`)}</strong></div>
      <p>${escapeHtml(`Then ${option.weeks} weekly parts of about ${money(option.partMinor, offer.currency)}.`)}</p>
      <fieldset class="cm-parts-weeks"><legend>How many weeks</legend>${offer.options.map(item => `<button type="button" data-parts-weeks="${item.weeks}" aria-pressed="${item.weeks === option.weeks}">${escapeHtml(`${item.weeks} weeks`)}</button>`).join('')}</fieldset>
      <p>Your money is kept safe in your Classic Wallet. You get the item when it is all paid.</p>
      ${signedIn ? '<button type="button" class="cm-parts-primary" data-parts-start>Start paying in parts</button>' : `<a class="cm-parts-primary" href="/login?next=${encodeURIComponent(next)}">Sign in to pay in parts</a>`}`;
    slot.hidden = false;
  }
  async function load(slot) {
    const variant = chosenVariant(slot);
    try {
      const response = await fetch(`/api/v1/pay-in-parts/products/${encodeURIComponent(slot.dataset.productId)}${variant ? `?variant=${encodeURIComponent(variant)}` : ''}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      const payload = await response.json().catch(() => ({}));
      if (payload.csrfToken) csrfToken = payload.csrfToken;
      if (!response.ok) { slot.hidden = true; return; }
      slot.payOffer = payload;
      render(slot, payload);
    } catch { slot.hidden = true; }
  }
  function mount(slot) {
    if (slot.dataset.partsReady === 'true') return;
    slot.dataset.partsReady = 'true';
    load(slot);
  }
  document.addEventListener('click', async event => {
    // Another option of the product can have another price.
    const optionChip = event.target.closest('[data-preview-option]');
    if (optionChip) {
      const scope = optionChip.closest('#productModal, .product-preview, [role="dialog"], main') || document;
      setTimeout(() => scope.querySelectorAll('[data-pay-parts]').forEach(load), 0);
      return;
    }
    const slot = event.target.closest('[data-pay-parts]');
    if (!slot) return;
    const weeksButton = event.target.closest('[data-parts-weeks]');
    if (weeksButton && slot.payOffer) { slot.dataset.weeks = weeksButton.dataset.partsWeeks; render(slot, slot.payOffer); slot.querySelector(`[data-parts-weeks="${weeksButton.dataset.partsWeeks}"]`)?.focus(); return; }
    const start = event.target.closest('[data-parts-start]');
    if (!start) return;
    start.disabled = true;
    slot.querySelector('.cm-parts-error')?.remove();
    try {
      const result = await send('/api/v1/pay-in-parts', { productId: slot.dataset.productId, variantId: chosenVariant(slot), weeks: Number(slot.dataset.weeks || slot.payOffer?.offer?.defaultWeeks || 4) });
      location.assign(result.checkoutUrl || `/pay-in-parts/${encodeURIComponent(result.plan)}`);
    } catch (error) {
      start.disabled = false;
      start.insertAdjacentHTML('afterend', `<p class="cm-parts-error" role="alert">${escapeHtml(error.message)}</p>`);
    }
  });
  const mountAll = root => (root || document).querySelectorAll?.('[data-pay-parts]').forEach(mount);
  new MutationObserver(records => { for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1) { if (node.matches?.('[data-pay-parts]')) mount(node); else mountAll(node); } })
    .observe(document.documentElement, { childList: true, subtree: true });

  // ---------- The plan page ----------
  function planPage(page) {
    const plan = page.dataset.plan, status = page.querySelector('[data-plan-status]');
    const keys = {};
    const fail = (button, error) => { button.disabled = false; if (status) status.textContent = error.message; };
    page.querySelectorAll('[data-plan-pay]').forEach(button => button.addEventListener('click', async () => {
      button.disabled = true;
      // One key per amount on this page, so a double tap opens one payment, not two.
      const amount = button.dataset.planPay;
      keys[amount] ||= key();
      try {
        const result = await send(`/api/v1/pay-in-parts/${encodeURIComponent(plan)}/pay`, { amount, idempotencyKey: keys[amount] });
        if (result.checkoutUrl) location.assign(result.checkoutUrl); else location.reload();
      } catch (error) { fail(button, error); }
    }));
    page.querySelector('[data-plan-buy]')?.addEventListener('click', async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const result = await send(`/api/v1/pay-in-parts/${encodeURIComponent(plan)}/buy`, {});
        window.ClassicMartCart?.refresh?.().catch(() => {});
        location.assign(result.checkout || '/checkout?pay=wallet');
      } catch (error) { fail(button, error); }
    });
    page.querySelector('[data-plan-cancel]')?.addEventListener('click', async event => {
      const button = event.currentTarget;
      // A second tap confirms, so a stray tap never stops a plan.
      if (button.dataset.confirming !== 'true') { button.dataset.confirming = 'true'; button.textContent = say('Tap again to stop'); return; }
      button.disabled = true;
      try { await send(`/api/v1/pay-in-parts/${encodeURIComponent(plan)}/cancel`, {}); location.reload(); }
      catch (error) { fail(button, error); }
    });
    page.querySelectorAll('[data-local-date]').forEach(element => {
      const when = new Date(element.getAttribute('datetime'));
      if (Number.isFinite(when.getTime())) element.textContent = when.toLocaleDateString(document.documentElement.lang || [], { weekday: 'short', day: 'numeric', month: 'short' });
    });
  }

  window.ClassicMartPayInParts = Object.freeze({ mountAll });
  const start = () => { mountAll(document); const page = document.querySelector('[data-plan-page]'); if (page) planPage(page); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
})();
