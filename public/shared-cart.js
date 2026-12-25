(() => {
  'use strict';
  // Someone opened a cart that another shopper asked them to pay for.
  const button = document.querySelector('[data-shared-cart-claim]');
  const status = document.querySelector('#sharedCartStatus');
  const csrf = document.querySelector('#sharedCartCsrf')?.value || '';
  const PREFILL_KEY = 'classic-mart:checkout-prefill:v1';

  button?.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    const label = button.textContent;
    button.textContent = 'Adding to your checkout…';
    try {
      const response = await fetch(`/api/v1/cart/shared/${encodeURIComponent(button.dataset.sharedCartClaim)}/claim`, {
        method: 'POST', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrf },
        body: '{}',
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error?.message || 'This cart could not be added.');
      const claimed = payload.claimed || {};
      try {
        sessionStorage.setItem(PREFILL_KEY, JSON.stringify({
          source: 'shared-cart', channel: ['whatsapp', 'sms'].includes(claimed.source) ? claimed.source : '', requesterName: claimed.requesterName || '', deliverTo: claimed.deliverTo || null, skipped: claimed.skipped || [], at: Date.now(),
        }));
      } catch { /* Storage is optional: checkout still works without the prefill. */ }
      window.ClassicMartCart?.refresh?.().catch(() => {});
      location.assign('/checkout');
    } catch (error) {
      if (status) status.textContent = error.message;
      button.disabled = false;
      button.textContent = label;
    }
  });
})();
