(() => {
  'use strict';

  // The browser keeps only an in-memory projection for rendering. MongoDB is the
  // source of truth for cart contents; page reloads always rehydrate from /api/v1/cart.
  let items = [];
  let serverCart = null;
  let csrfToken = '';
  let initialized = false;
  // Units the shopper has added that the server has not confirmed yet. The
  // badge shows them at once; the server's cart replaces them when it answers.
  let pendingUnits = 0;
  let addQueue = Promise.resolve();
  let readyResolve;
  const ready = new Promise((resolve) => { readyResolve = resolve; });

  const asId = (value) => String(value?.id ?? value?.product?.variantId ?? value?.product?.id ?? value ?? '');

  function normalizeServerItems(cart) {
    return (cart?.items || []).map((item) => ({
      id: item.variantId,
      quantity: Number(item.quantity) || 0,
      product: {
        id: item.productId,
        cartLineId: item.variantId,
        variantId: item.variantId,
        currency: item.currency || cart?.totals?.currency || 'UGX',
        name: item.name,
        subtitle: item.variant,
        category: 'product',
        brand: item.brand || 'Classic Mart',
        image: item.image || '/assets/product-placeholder.svg',
        images: item.image ? [item.image] : [],
        price: Number(item.price) || 0,
        oldPrice: Number(item.price) || 0,
        rating: Number(item.rating) || 0,
        reviews: Number(item.reviews) || 0,
        stock: Number(item.available) || 0,
        shippingInformation: 'Delivery options are calculated by the server at checkout',
      },
    })).filter((item) => item.id && item.quantity > 0);
  }

  function emit() {
    try {
      window.dispatchEvent(new CustomEvent('classicmart:cartchange', { detail: { items: getItems() } }));
    } catch { /* older browsers can still render from direct calls */ }
    updateBadges();
  }

  function setProjection(cart, notify = true) {
    serverCart = cart || null;
    items = normalizeServerItems(cart);
    if (notify) emit();
    return getItems();
  }

  function getItems() {
    return items.map((item) => ({ ...item, product: { ...item.product } }));
  }


  function getServerTotals() { return serverCart?.totals ? { ...serverCart.totals } : null; }
  function getPromotions() { return Array.isArray(serverCart?.promotions) ? serverCart.promotions.map((row) => ({ ...row })) : []; }
  function getVersion() { return serverCart?.version; }

  function count() {
    return items.reduce((total, item) => total + item.quantity, 0);
  }

  function asLegacyCart() {
    return items.reduce((result, item) => {
      result[asId(item)] = item.quantity;
      return result;
    }, {});
  }

  async function request(path, options = {}) {
    if (!initialized) await ready;
    const method = options.method || 'GET';
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken) headers['x-csrf-token'] = csrfToken;
    const response = await fetch(path, { credentials: 'same-origin', ...options, method, headers });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.error?.message || 'Cart request failed.');
    if (payload.csrfToken) csrfToken = payload.csrfToken;
    return payload;
  }

  async function refresh() {
    const response = await fetch('/api/v1/cart', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.error?.message || 'Cart could not be loaded.');
    csrfToken = payload.csrfToken || csrfToken;
    setProjection(payload.cart);
    return getItems();
  }

  async function initialize() {
    try {
      await refresh();
    } catch (error) {
      console.error('Classic Mart server cart could not be loaded.', error);
      items = [];
      emit();
    } finally {
      initialized = true;
      readyResolve();
      flushOfflineQueue().catch(() => {});
    }
  }

  // Adds run one after another so each answer reflects every earlier click,
  // and a later click never renders an older cart over a newer one.
  function add(product, quantity = 1, options = {}) {
    const productId = String(product?.id || '');
    const variantId = String(product?.variantId || product?.variants?.[0]?.id || '');
    if (!productId) return Promise.reject(new Error('Product is unavailable.'));
    const units = Math.max(1, Number(quantity) || 1);
    pendingUnits += units;
    // With an animation, the count changes as the item lands in the cart.
    if (!options.source || !flyToCart(options.source, updateBadges)) updateBadges();
    const run = addQueue.then(async () => {
      try {
        if (navigator.onLine === false) throw new TypeError('offline');
        const payload = await request('/api/v1/cart/items', {
          method: 'POST',
          body: JSON.stringify({ productId, ...(variantId ? { variantId } : {}), quantity: units }),
        });
        pendingUnits -= units;
        return setProjection(payload.cart);
      } catch (error) {
        pendingUnits -= units;
        updateBadges();
        // On a dropped connection the add is kept on this device and sent
        // as soon as the browser is back online.
        if (error instanceof TypeError && !options.fromOfflineQueue && queueOffline({ productId, variantId, quantity: units, name: String(product?.name || '') })) {
          throw new Error('You are offline. We saved it and will add it to your cart when you are back online.');
        }
        throw error;
      }
    });
    addQueue = run.catch(() => {});
    return run;
  }

  const OFFLINE_KEY = 'classic-mart:offline-cart:v1';
  function offlineQueue() {
    try { const rows = JSON.parse(localStorage.getItem(OFFLINE_KEY) || '[]'); return Array.isArray(rows) ? rows.slice(0, 30) : []; } catch { return []; }
  }
  function queueOffline(row) {
    try {
      const rows = offlineQueue();
      const same = rows.find(item => item.productId === row.productId && item.variantId === row.variantId);
      if (same) same.quantity = Math.min(99, Number(same.quantity || 0) + row.quantity);
      else rows.push({ ...row, at: Date.now() });
      localStorage.setItem(OFFLINE_KEY, JSON.stringify(rows.slice(-30)));
      return true;
    } catch { return false; }
  }
  let flushing = false;
  async function flushOfflineQueue() {
    if (flushing || navigator.onLine === false) return;
    const rows = offlineQueue().filter(row => Date.now() - Number(row.at || 0) < 7 * 24 * 60 * 60_000);
    if (!rows.length) { try { localStorage.removeItem(OFFLINE_KEY); } catch { /* Storage is optional. */ } return; }
    flushing = true;
    try { localStorage.removeItem(OFFLINE_KEY); } catch { /* Storage is optional. */ }
    const added = [];
    for (const row of rows) {
      try {
        await add({ id: row.productId, variantId: row.variantId, name: row.name }, row.quantity, { fromOfflineQueue: true });
        added.push(row.name || 'An item');
      } catch (error) {
        if (error instanceof TypeError) queueOffline(row);
      }
    }
    flushing = false;
    if (added.length) {
      window.dispatchEvent(new CustomEvent('classicmart:offlinecartsynced', { detail: { added } }));
      window.ClassicMartFlash?.show?.(`Back online: ${added.length} saved item(s) added to your cart.`);
    }
  }
  window.addEventListener('online', () => { flushOfflineQueue().catch(() => {}); });

  const reducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  function visibleRect(element) {
    if (!element || typeof element.getBoundingClientRect !== 'function') return null;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom < 0 || rect.top > window.innerHeight
      || rect.right < 0 || rect.left > window.innerWidth) return null;
    return rect;
  }

  function cartTarget() {
    const selectors = ['#cartTrigger .header-action-icon', '#cartTrigger', '[data-cart-link]', 'a[href="/cart"]'];
    for (const selector of selectors) {
      for (const element of document.querySelectorAll(selector)) {
        if (visibleRect(element)) return element;
      }
    }
    return null;
  }

  // The header heart, or any visible wishlist link (the phone header or bottom bar).
  function wishlistTarget() {
    const selectors = ['.wishlist-trigger .header-action-icon', '.wishlist-trigger', '[data-wishlist-link]', 'a[href="/wishlist"]'];
    for (const selector of selectors) {
      for (const element of document.querySelectorAll(selector)) {
        if (visibleRect(element)) return element;
      }
    }
    return null;
  }

  function productImageFor(source) {
    const scope = source.closest?.('[data-product-id], .product-card, article, [role="dialog"], dialog, .modal, #productModal');
    if (!scope) return null;
    for (const image of scope.querySelectorAll('img')) {
      if (image.complete !== false && (image.currentSrc || image.src) && visibleRect(image)) return image;
    }
    return null;
  }

  function bump(target) {
    if (reducedMotion() || typeof target?.animate !== 'function') return;
    target.animate([
      { transform: 'scale(1)' }, { transform: 'scale(1.18)' }, { transform: 'scale(0.96)' }, { transform: 'scale(1)' },
    ], { duration: 420, easing: 'ease-out' });
    const badge = document.querySelector('#cartCount');
    badge?.animate?.([
      { transform: 'scale(1)' }, { transform: 'scale(1.45)' }, { transform: 'scale(1)' },
    ], { duration: 360, easing: 'cubic-bezier(.3,1.6,.5,1)' });
  }

  // The product picture (or a small dot when the card has none) flies along an
  // arc into the header cart, then the cart icon and its count pop once.
  // Returns true when a flight started; onLand runs when it reaches the cart.
  function flyToCart(source, onLand, targetElement = null) {
    try {
      const target = targetElement || cartTarget();
      const from = source && visibleRect(source);
      if (!target || !from || !document.body || typeof document.body.animate !== 'function' || reducedMotion()) {
        bump(target);
        return false;
      }
      const image = productImageFor(source);
      const start = visibleRect(image) || from;
      const end = target.getBoundingClientRect();
      const size = image ? Math.max(48, Math.min(96, start.width, start.height)) : 18;
      const startX = start.left + start.width / 2 - size / 2;
      const startY = start.top + start.height / 2 - size / 2;
      const dx = end.left + end.width / 2 - size / 2 - startX;
      const dy = end.top + end.height / 2 - size / 2 - startY;

      const track = document.createElement('div');
      Object.assign(track.style, {
        position: 'fixed', left: `${startX}px`, top: `${startY}px`, width: `${size}px`, height: `${size}px`,
        zIndex: '2147483000', pointerEvents: 'none', willChange: 'transform',
      });
      const ghost = document.createElement(image ? 'img' : 'span');
      if (image) {
        ghost.src = image.currentSrc || image.src;
        ghost.alt = '';
        ghost.decoding = 'async';
      }
      ghost.setAttribute('aria-hidden', 'true');
      Object.assign(ghost.style, {
        display: 'block', width: '100%', height: '100%', objectFit: 'cover', borderRadius: image ? '14px' : '50%',
        background: image ? '#fff' : '#f97316', boxShadow: '0 10px 28px rgba(15, 23, 42, .28)', willChange: 'transform, opacity',
      });
      track.appendChild(ghost);
      document.body.appendChild(track);

      const duration = Math.round(Math.min(900, Math.max(560, Math.hypot(dx, dy) * 0.75)));
      // Sideways motion eases out while the vertical motion eases in, which
      // traces a natural curve instead of a straight line.
      track.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${dx}px)` }],
        { duration, easing: 'cubic-bezier(.2,.7,.4,1)', fill: 'forwards' });
      const flight = ghost.animate([
        { transform: 'translateY(0) scale(1)', opacity: 1, borderRadius: image ? '14px' : '50%' },
        { transform: `translateY(${dy * 0.25}px) scale(.85)`, opacity: 1, offset: 0.35 },
        { transform: `translateY(${dy}px) scale(.16)`, opacity: 0.55, borderRadius: '50%' },
      ], { duration, easing: 'cubic-bezier(.55,0,.8,.45)', fill: 'forwards' });
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        track.remove();
        onLand?.();
        bump(target);
      };
      flight.finished.then(finish, finish);
      setTimeout(finish, duration + 400);
      return true;
    } catch {
      return false; // the cart still updates when an animation cannot run
    }
  }

  async function setQuantity(idValue, quantity) {
    const id = String(idValue || '');
    const item = items.find((entry) => String(entry.id) === id || String(entry.product?.variantId) === id);
    if (!item) return getItems();
    const next = Math.max(0, Math.min(99, Number(quantity) || 0));
    const variantId = String(item.product?.variantId || '');
    if (!variantId) throw new Error('Cart item variant is unavailable.');
    const payload = next === 0
      ? await request(`/api/v1/cart/items/${encodeURIComponent(variantId)}`, { method: 'DELETE' })
      : await request(`/api/v1/cart/items/${encodeURIComponent(variantId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ quantity: next }),
        });
    return setProjection(payload.cart);
  }

  async function remove(idValue) {
    return setQuantity(idValue, 0);
  }

  async function clear() {
    const payload = await request('/api/v1/cart', { method: 'DELETE' });
    return setProjection(payload.cart);
  }

  function updateBadges() {
    const total = count() + Math.max(0, pendingUnits);
    document.querySelectorAll('#cartCount, [data-cart-count]').forEach((element) => { element.textContent = total; });
  }

  function decorateLinks() {
    document.querySelectorAll('a[href="/cart"], a[href^="/cart?"], a[data-cart-link]').forEach((link) => {
      link.setAttribute('href', '/cart');
    });
    updateBadges();
  }

  function navigate() { window.location.assign('/cart'); }
  function cartUrl() { return '/cart'; }
  function getCsrfToken() { return csrfToken; }

  // replace() intentionally does not mutate server state. It remains only as a
  // compatibility rendering helper and is not exposed as an authority path.
  function replace(serverItems) {
    items = Array.isArray(serverItems) ? serverItems : [];
    emit();
    return getItems();
  }

  window.ClassicMartCart = {
    getItems, replace, add, setQuantity, remove, clear, count,
    asLegacyCart, cartUrl, getCsrfToken, navigate, decorateLinks, updateBadges,
    refresh, ready, getServerTotals, getPromotions, getVersion, flyToCart,
    // Saving to the wishlist flies the picture to the heart, like adding to the cart.
    flyToWishlist: (source, onLand) => flyToCart(source, onLand, wishlistTarget()),
  };

  initialize();
  document.addEventListener('DOMContentLoaded', decorateLinks);
  window.addEventListener('classicmart:cartchange', decorateLinks);
  window.addEventListener('pageshow', (event) => {
    // Initialization already loads the cart. Refresh when a cached page is restored.
    if (event.persisted) refresh().catch(() => {});
    decorateLinks();
  });
})();
