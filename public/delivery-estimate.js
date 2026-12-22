// Arrival date and delivery cost on every product. The shopper picks a town
// once (or it comes from their saved address or last checkout) and every
// product preview and catalogue card says when it arrives and what delivery
// costs, using the same zones and fees checkout charges.
(() => {
  const CITY_KEY = 'classic-mart:delivery-city:v1';
  const GUEST_KEY = 'classic-mart:guest-checkout:v1';
  const say = text => window.ClassicMartLanguage?.translate?.(text) || text;
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  let estimate = null;
  let pending = null;
  let pendingCity = null;

  function storedCity() {
    try {
      const chosen = localStorage.getItem(CITY_KEY);
      if (chosen) return chosen.slice(0, 120);
      const guest = JSON.parse(localStorage.getItem(GUEST_KEY) || 'null');
      return typeof guest?.city === 'string' ? guest.city.slice(0, 120) : '';
    } catch { return ''; }
  }

  function load(city = storedCity()) {
    if (pending && pendingCity === city) return pending;
    pendingCity = city;
    pending = fetch(`/api/v1/delivery/estimate?city=${encodeURIComponent(city)}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(response => (response.ok ? response.json() : null))
      .catch(() => null)
      .then(data => { estimate = data; return data; });
    return pending;
  }

  // Prices are written the way product prices are (the country's format);
  // day names follow the page language.
  const dateLocale = () => {
    const language = document.documentElement.lang || 'en';
    return language === 'en' ? estimate?.locale || 'en' : language;
  };

  function money(value) {
    const currency = estimate?.currency || 'UGX';
    try { return new Intl.NumberFormat(estimate?.locale || undefined, { style: 'currency', currency }).format(Number(value) || 0); }
    catch { return `${currency} ${Number(value || 0).toLocaleString()}`; }
  }

  // "tomorrow" or "Thu 24 Dec", from a YYYY-MM-DD day in the country's time zone.
  function day(ymd, { short = false } = {}) {
    const [year, month, date] = String(ymd || '').split('-').map(Number);
    if (!year || !month || !date) return '';
    const when = Date.UTC(year, month - 1, date);
    const [ty, tm, td] = String(estimate?.today || '').split('-').map(Number);
    if (ty && Math.round((when - Date.UTC(ty, tm - 1, td)) / 86_400_000) === 1) return say('tomorrow');
    try {
      return new Intl.DateTimeFormat(dateLocale(), { timeZone: 'UTC', ...(short ? {} : { weekday: 'short' }), day: 'numeric', month: 'short' }).format(new Date(when));
    } catch { return ymd; }
  }

  const free = price => Number(estimate?.freeStandardThreshold) > 0 && Number(price) >= Number(estimate.freeStandardThreshold);

  function cityOptions(selected) {
    const cities = [...(estimate?.cities || [])];
    if (selected && !cities.some(city => city.toLowerCase() === selected.toLowerCase())) cities.unshift(selected);
    return `<option value="">${escapeHtml(say('Choose your town'))}</option>${cities.map(city => `<option value="${escapeHtml(city)}" ${city.toLowerCase() === String(selected || '').toLowerCase() ? 'selected' : ''}>${escapeHtml(city)}</option>`).join('')}`;
  }

  function renderBox(box) {
    if (!estimate?.available) { box.hidden = true; return; }
    const price = Number(box.dataset.price || 0);
    const lines = [];
    let headline = '';
    const city = estimate.city || '';
    if (!city) {
      headline = say('Choose your town to see the delivery cost and date');
      if (estimate.cheapestStandardFee !== null && estimate.cheapestStandardFee !== undefined) lines.push(say(`Delivery from ${money(estimate.cheapestStandardFee)}`));
    } else if (!estimate.known) {
      headline = say(`We do not deliver to ${city} yet. Choose a nearby town.`);
    } else if (estimate.standard) {
      const by = day(estimate.standard.by);
      headline = by === say('tomorrow') ? say('Arrives tomorrow') : say(`Arrives by ${by}`);
      lines.push(free(price) ? say(`Free delivery to ${city}`) : say(`Delivery to ${city}: ${money(estimate.standard.fee)}`));
    } else if (estimate.express) {
      headline = say(`Express delivery to ${city}`);
    }
    if (city && estimate.known && estimate.express) {
      const by = day(estimate.express.by);
      lines.push(by === say('tomorrow') ? say(`Express tomorrow: ${money(estimate.express.fee)}`) : say(`Express by ${by}: ${money(estimate.express.fee)}`));
    }
    // The area's shared trip with neighbours: one rider trip, a lower fee.
    if (city && estimate.known && estimate.shared && !free(price)) {
      const by = day(estimate.shared.by);
      lines.push(by === say('tomorrow') ? say(`Share the ride with neighbours tomorrow: ${money(estimate.shared.fee)}`) : say(`Share the ride with neighbours on ${by}: ${money(estimate.shared.fee)}`));
      if (estimate.shared.neighbours > 0) lines.push(say(`${estimate.shared.neighbours} neighbours are already on that trip`));
    }
    const standardOffered = estimate.known ? Boolean(estimate.standard) : estimate.cheapestStandardFee !== null && estimate.cheapestStandardFee !== undefined;
    if (standardOffered && !free(price) && Number(estimate.freeStandardThreshold) > 0) lines.push(say(`Free delivery on orders over ${money(estimate.freeStandardThreshold)}`));
    if (city && estimate.pickupPoints > 0) lines.push(estimate.pickupPoints === 1 ? say(`1 pickup point in ${city}`) : say(`${estimate.pickupPoints} pickup points in ${city}`));
    box.innerHTML = `<img src="/assets/icons/truck-fast.svg" alt="">
      <div class="cm-delivery-copy"><strong data-delivery-headline>${escapeHtml(headline)}</strong>${lines.map(line => `<span>${escapeHtml(line)}</span>`).join('')}</div>
      <label class="cm-delivery-city"><span>${escapeHtml(say('Deliver to'))}</span><select data-delivery-city>${cityOptions(city)}</select></label>`;
    box.hidden = false;
  }

  function renderLine(line) {
    const text = line.querySelector('[data-delivery-text]');
    if (!text || !estimate?.available) return;
    const price = Number(line.dataset.price || 0);
    let value = say('Delivery at checkout');
    if (estimate.known && estimate.standard) {
      // Cards are narrow: the day without its name.
      const by = day(estimate.standard.by, { short: true });
      value = free(price) ? say(`By ${by} · Free delivery`) : say(`By ${by} · ${money(estimate.standard.fee)}`);
    } else if (!estimate.city && estimate.cheapestStandardFee !== null && estimate.cheapestStandardFee !== undefined) {
      value = free(price) ? say('Free delivery') : say(`Delivery from ${money(estimate.cheapestStandardFee)}`);
    }
    text.textContent = value;
  }

  function renderAll(root = document) {
    root.querySelectorAll?.('[data-delivery-box]').forEach(renderBox);
    root.querySelectorAll?.('[data-delivery-line]').forEach(renderLine);
  }

  function mount(root) {
    const found = root.matches?.('[data-delivery-box], [data-delivery-line]') || root.querySelector?.('[data-delivery-box], [data-delivery-line]');
    if (!found) return;
    load().then(() => {
      if (root.matches?.('[data-delivery-box]')) renderBox(root);
      else if (root.matches?.('[data-delivery-line]')) renderLine(root);
      else renderAll(root);
    });
  }

  document.addEventListener('change', async event => {
    const select = event.target.closest?.('[data-delivery-city]');
    if (!select) return;
    const city = select.value.trim();
    try { if (city) localStorage.setItem(CITY_KEY, city); else localStorage.removeItem(CITY_KEY); } catch { /* The choice lasts for this page. */ }
    const box = select.closest('[data-delivery-box]');
    await load(city);
    renderAll();
    // The list was redrawn: keep the keyboard where the shopper was.
    box?.querySelector('[data-delivery-city]')?.focus();
    window.dispatchEvent(new CustomEvent('classicmart:deliverycity', { detail: { city } }));
  });
  window.addEventListener('classicmart:languagechange', () => { if (estimate) renderAll(); });

  const start = () => {
    mount(document.body);
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1 && !node.closest?.('[data-delivery-box]')) mount(node);
    }).observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

  window.ClassicMartDelivery = Object.freeze({ city: () => estimate?.city || storedCity(), refresh: () => load(storedCity()).then(() => renderAll()) });
})();
