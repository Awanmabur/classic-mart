// Fair price badge and 30-day price history on product previews. The server
// says whether today's price is the lowest in 30 days, below or at its usual
// price, or higher than usual, and whether the seller's "was" price was ever
// really charged; a "was" price that never was is hidden.
(() => {
  const say = text => window.ClassicMartLanguage?.translate?.(text) || text;
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const VERDICTS = {
    lowest: ['is-good', 'Lowest price in 30 days'],
    below_usual: ['is-good', 'Below its usual price'],
    usual: ['is-fair', 'Fair price: its usual price'],
  };

  function money(value, currency, locale) {
    try { return new Intl.NumberFormat(locale || undefined, { style: 'currency', currency }).format(Number(value) || 0); }
    catch { return `${currency} ${Number(value || 0).toLocaleString()}`; }
  }

  function chart(days) {
    const prices = days.map(day => Number(day.price) || 0);
    const low = Math.min(...prices);
    const high = Math.max(...prices);
    const width = 300;
    const height = 64;
    const x = index => (days.length === 1 ? width : (index / (days.length - 1)) * width);
    const y = price => (high === low ? height / 2 : 8 + ((high - price) / (high - low)) * (height - 16));
    // A step line: a price holds until it changes.
    const points = [];
    prices.forEach((price, index) => {
      if (index > 0) points.push(`${x(index).toFixed(1)},${y(prices[index - 1]).toFixed(1)}`);
      points.push(`${x(index).toFixed(1)},${y(price).toFixed(1)}`);
    });
    const last = prices.length - 1;
    return `<svg class="cm-price-chart" viewBox="-4 0 ${width + 8} ${height}" role="img" aria-label="${escapeHtml(say(`Prices from the last ${days.length} days`))}" preserveAspectRatio="none">
      <polyline points="${points.join(' ')}" fill="none" stroke="#ff6500" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      <line x1="${x(last).toFixed(1)}" y1="${y(prices[last]).toFixed(1)}" x2="${x(last).toFixed(1)}" y2="${y(prices[last]).toFixed(1)}" stroke="#ff6500" stroke-width="9" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`;
  }

  function render(slot, data) {
    const copy = slot.closest('.product-modal-copy') || document;
    const oldPrice = copy.querySelector('#previewOldPrice');
    if (!data) { slot.hidden = true; return; }
    const locale = data.locale || document.documentElement.lang || undefined;
    const price = value => money(value, data.currency, locale);
    const parts = [];
    const verdict = VERDICTS[data.verdict];
    if (verdict) parts.push(`<span class="cm-fair-badge ${verdict[0]}"><img src="/assets/icons/circle-check.svg" alt=""> ${escapeHtml(say(verdict[1]))}</span>`);
    else if (data.verdict === 'above_usual' && data.usual) parts.push(`<span class="cm-fair-badge is-high">${escapeHtml(say(`Higher than its usual price of ${price(data.usual)}`))}</span>`);
    if (data.oldPriceReal === false) {
      if (oldPrice) oldPrice.hidden = true;
      parts.push(`<p class="cm-fair-note">${escapeHtml(say('The old price was not charged in the last 30 days, so we do not show it.'))}</p>`);
    }
    if ((data.days || []).length >= 2) {
      const facts = [`<span>${escapeHtml(say(`Lowest ${price(data.lowest)} · Highest ${price(data.highest)}`))}</span>`];
      if (data.usual) facts.push(`<span>${escapeHtml(say(`Usual price ${price(data.usual)}`))}</span>`);
      parts.push(`<details class="cm-price-details"><summary>${escapeHtml(say('See the price history'))}</summary>${chart(data.days)}<div class="cm-price-facts">${facts.join('')}<span>${escapeHtml(say(`Prices from the last ${data.days.length} days`))}</span></div></details>`);
    }
    slot.innerHTML = parts.join('');
    slot.hidden = parts.length === 0;
  }

  const requests = new Map();
  function load(slot, variant = '') {
    const product = slot.dataset.productId;
    if (!product) return;
    const key = `${product}|${variant}`;
    if (!requests.has(key)) {
      requests.set(key, fetch(`/api/v1/storefront/products/${encodeURIComponent(product)}/price-history${variant ? `?variant=${encodeURIComponent(variant)}` : ''}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .then(response => (response.ok ? response.json() : null)).catch(() => null));
    }
    slot.dataset.variant = variant;
    requests.get(key).then(data => { if (slot.isConnected && slot.dataset.variant === variant) render(slot, data); });
  }

  const mount = root => {
    if (root.matches?.('[data-price-history]')) load(root);
    root.querySelectorAll?.('[data-price-history]').forEach(slot => load(slot));
  };

  // Another option of the product has its own price and history.
  document.addEventListener('click', event => {
    const option = event.target.closest?.('[data-preview-option]');
    if (!option) return;
    const slot = option.closest('.product-modal-copy')?.querySelector('[data-price-history]');
    // After the preview has shown the option's own prices.
    if (slot) setTimeout(() => load(slot, option.dataset.previewOption), 0);
  });
  window.addEventListener('classicmart:languagechange', () => {
    document.querySelectorAll('[data-price-history]').forEach(slot => load(slot, slot.dataset.variant || ''));
  });

  const start = () => {
    mount(document.body);
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1 && !node.closest?.('[data-price-history]')) mount(node);
    }).observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
