(() => {
  'use strict';
  if (window.ClassicMartSharing) return;

  let pending = false;
  let operation = 0;
  const query = selector => document.querySelector(selector);
  const notify = message => window.ClassicMartFlash?.show(message);

  function productUrl(id) {
    const identifier = String(id || '');
    if (!/^[A-Za-z0-9_-]{1,180}$/.test(identifier)) return '';
    const url = new URL(`/products/${encodeURIComponent(identifier)}`, window.location.origin);
    const country = query('#productModal')?.dataset.shareCountry;
    if (/^[A-Z]{2}$/.test(country || '')) url.searchParams.set('country', country);
    return url.href;
  }

  function closeFallback({ returnFocus = false, preserveRequest = false } = {}) {
    if (!preserveRequest) operation += 1;
    const panel = query('#productShareFallback');
    if (panel) panel.hidden = true;
    const button = query('#productModalShare');
    button?.setAttribute('aria-expanded', 'false');
    if (returnFocus && button && !button.closest('[hidden], [inert]')) button.focus({ preventScroll: true });
  }

  function showFallback(url) {
    const panel = query('#productShareFallback'), input = query('#productShareLink');
    if (!panel || !input) return false;
    input.value = url;
    panel.hidden = false;
    query('#productModalShare')?.setAttribute('aria-expanded', 'true');
    input.focus();
    input.select();
    return true;
  }

  async function copyLink(url, isCurrent = () => true) {
    try {
      if (window.isSecureContext && typeof navigator.clipboard?.writeText === 'function') {
        await navigator.clipboard.writeText(url);
        return true;
      }
    } catch { /* Permission denial falls back to a selectable local link. */ }

    // A permission prompt can outlive its preview. Do not select or copy an old
    // product into a newly opened dialog after that asynchronous prompt ends.
    if (!isCurrent()) return false;
    const input = document.createElement('textarea');
    input.value = url;
    input.setAttribute('readonly', '');
    input.setAttribute('aria-label', 'Product link');
    input.style.position = 'fixed';
    input.style.opacity = '0';
    const owner = query('#productModal:not([hidden])') || document.body;
    owner.append(input);
    input.select();
    input.setSelectionRange(0, input.value.length);
    let copied = false;
    try { copied = document.execCommand('copy') === true; } catch { /* Manual copy remains available. */ }
    input.remove();
    return copied;
  }

  async function shareProduct(button) {
    if (!button || button.disabled || pending) return 'unavailable';
    const url = productUrl(button.dataset.shareProduct);
    if (!url) return 'unavailable';
    const title = String(button.dataset.shareTitle || 'Classic Mart product');
    const data = { title, text: `Take a look at ${title} on Classic Mart.`, url };
    const hadFocus = document.activeElement === button;
    pending = true;
    button.disabled = true;
    closeFallback({ preserveRequest: true });
    const request = ++operation;
    try {
      // Invoke the platform share sheet directly during the user's click. No
      // API fetch or artificial menu consumes the browser's user activation.
      if (window.isSecureContext && typeof navigator.share === 'function') {
        try {
          await navigator.share(data);
          return 'shared';
        } catch (error) {
          if (error?.name === 'AbortError') return 'cancelled';
        }
      }
      if (request !== operation) return 'cancelled';
      const copied = await copyLink(url, () => request === operation);
      if (request !== operation) return 'cancelled';
      if (copied) {
        notify('Product link copied. Paste it into the app you want to share with.');
        return 'copied';
      }
      if (showFallback(url)) return 'manual';
      notify(`Copy this product link: ${url}`);
      return 'manual';
    } finally {
      pending = false;
      if (request === operation) {
        button.disabled = false;
        if (hadFocus && document.activeElement === document.body && !button.closest('[hidden], [inert]')) button.focus({ preventScroll: true });
      }
    }
  }

  document.addEventListener('click', async event => {
    if (query('#productShareFallback')?.hidden === false && !event.target.closest('#productShareFallback, #productModalShare')) closeFallback();
    if (event.target.closest('[data-close-product-share]')) {
      closeFallback({ returnFocus: true });
      return;
    }
    if (!event.target.closest('[data-copy-share-link]')) return;
    const input = query('#productShareLink');
    const panel = query('#productShareFallback');
    if (!input?.value || !panel || panel.hidden) return;
    const request = operation;
    const url = input.value;
    const isCurrent = () => request === operation && !panel.hidden && input.value === url;
    const copied = await copyLink(url, isCurrent);
    if (!isCurrent()) return;
    if (copied) {
      closeFallback({ returnFocus: true });
      notify('Product link copied. Paste it into the app you want to share with.');
    } else {
      input.focus(); input.select();
      notify('Select the product link and copy it with your browser or keyboard.');
    }
  });

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || query('#productShareFallback')?.hidden !== false) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    closeFallback({ returnFocus: true });
  });

  window.ClassicMartSharing = Object.freeze({ productUrl, shareProduct, closeFallback });
})();

(() => {
  'use strict';
  if (window.ClassicMartProductPreviewData) return;

  const pending = new Map();
  // A product warmed by hover, focus or touch is used once by the next open,
  // within a short window. Every later open checks price and stock again.
  const warmed = new Map();
  const WARM_TTL_MS = 20_000;
  const SAFE_ID = /^[A-Za-z0-9_-]{1,180}$/;

  function thumbnailUrl(url) {
    const value = String(url || '');
    return /^\/media\/catalogue\/[^?#]+$/.test(value) ? `${value}?size=thumb` : value;
  }

  function cardFor(productId) {
    const id = String(productId || '');
    if (!SAFE_ID.test(id)) return null;
    const escaped = window.CSS?.escape ? CSS.escape(id) : id;
    const holder = document.querySelector(`[data-product-id="${escaped}"], [data-product-preview="${escaped}"]`);
    return holder?.closest('article, .product-card, li') || holder || null;
  }

  function cardCategory(productId) {
    return cardFor(productId)?.querySelector('.category-badge, .catalog-product-category')?.textContent.trim() || '';
  }

  function cardImage(productId) {
    const card = cardFor(productId);
    const image = card?.querySelector('img:not([aria-hidden="true"])') || card?.querySelector('img');
    const src = image?.currentSrc || image?.getAttribute('src') || '';
    return src && !/\/assets\/icons\//.test(src) ? src : '';
  }

  function preloadImage(url, priority = 'low') {
    if (!url) return;
    const image = new Image();
    image.decoding = 'async';
    try { image.fetchPriority = priority; } catch { /* Optional browser hint. */ }
    image.src = url;
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  // The pending view uses the same layout classes as the finished preview, so
  // the photo, title and columns stay where they are when details arrive.
  // It shows the card photo the visitor already downloaded, never a price.
  function showPending(container, name, { productId = '', image = '', category = '' } = {}) {
    const status = element('div', 'product-preview product-preview-loading');
    status.setAttribute('role', 'status');

    const breadcrumb = element('nav', 'preview-breadcrumb');
    breadcrumb.setAttribute('aria-hidden', 'true');
    const categoryName = category || cardCategory(productId);
    breadcrumb.append(element('a', '', 'Home'), element('b', '', '›'));
    if (categoryName) breadcrumb.append(element('a', '', categoryName), element('b', '', '›'));
    breadcrumb.append(element('strong', '', name || 'Product details'));

    const source = image || cardImage(productId) || '/assets/product-placeholder.svg';
    const picture = (className) => {
      const img = element('img', className);
      img.src = source;
      img.alt = '';
      img.decoding = 'async';
      return img;
    };
    const gallery = element('div', 'product-gallery');
    const main = element('div', 'gallery-main');
    const mainImage = picture('');
    mainImage.setAttribute('fetchpriority', 'high');
    main.append(mainImage);
    const thumbnails = element('div', 'gallery-thumbnails');
    thumbnails.setAttribute('aria-hidden', 'true');
    const thumb = element('span', 'gallery-thumb active');
    thumb.append(picture(''));
    thumbnails.append(thumb);
    gallery.append(main, thumbnails);

    const copy = element('div', 'product-modal-copy');
    const badges = element('div', 'preview-badges');
    badges.setAttribute('aria-hidden', 'true');
    badges.append(element('span', 'product-preview-skeleton product-preview-skeleton-badge'));
    const title = element('h2', '', name || 'Product details');
    title.id = 'productModalTitle';
    const description = element('p', 'product-preview-loading-note', 'Checking current price and availability.');
    description.id = 'productModalDescription';
    const lines = element('div', 'product-preview-loading-lines');
    lines.setAttribute('aria-hidden', 'true');
    lines.append(...[0, 1, 2, 3].map(() => element('span', 'product-preview-skeleton')));
    copy.append(badges, title, description, lines);

    const layout = element('div', 'product-preview-main');
    layout.append(gallery, copy);
    status.append(breadcrumb, layout);
    container.replaceChildren(status);
    container.scrollTop = 0;
  }

  function request(id) {
    if (pending.has(id)) return pending.get(id);
    const task = (async () => {
      const response = await fetch(`/api/v1/storefront/products/${encodeURIComponent(id)}`, {
        credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store',
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.product?.id !== id) {
        throw new Error(payload.error?.message || 'This product could not be refreshed. Please try again.');
      }
      return payload.product;
    })().finally(() => pending.delete(id));
    pending.set(id, task);
    return task;
  }

  let lastOpened = { id: '', at: 0 };
  function load(productId) {
    const id = String(productId);
    lastOpened = { id, at: Date.now() };
    const warm = warmed.get(id);
    warmed.delete(id);
    const age = warm ? Date.now() - warm.at : Infinity;
    if (warm?.error && age <= 3_000) return Promise.reject(warm.error);
    if (warm && !warm.error && age <= WARM_TTL_MS) return Promise.resolve(warm.product);
    return request(id);
  }

  function prefetch(productId) {
    const id = String(productId || '');
    if (!SAFE_ID.test(id) || pending.has(id)) return;
    // Focus returns to the opener when a preview closes; that is not intent.
    if (lastOpened.id === id && Date.now() - lastOpened.at < 5_000) return;
    const warm = warmed.get(id);
    if (warm && !warm.error && Date.now() - warm.at <= WARM_TTL_MS / 2) return;
    request(id).then((product) => {
      warmed.set(id, { product, at: Date.now() });
      if (warmed.size > 24) warmed.delete(warmed.keys().next().value);
      const images = Array.isArray(product.images) && product.images.length ? product.images : [product.image];
      preloadImage(images[0]);
    }).catch((error) => {
      // A press that follows shows this answer instead of asking again.
      warmed.set(id, { error, at: Date.now() });
    });
  }

  // Open the preview's largest image at a small size first, then swap in the
  // full photograph once it has downloaded. Thumbnails use small renditions.
  function enhanceGallery(root) {
    const main = root?.querySelector('#previewMainImage');
    root?.querySelectorAll('.gallery-thumb img').forEach((image) => {
      const small = thumbnailUrl(image.getAttribute('src'));
      if (small !== image.getAttribute('src')) image.setAttribute('src', small);
      image.decoding = 'async';
    });
    if (!main) return;
    main.setAttribute('fetchpriority', 'high');
    main.decoding = 'async';
    const full = main.getAttribute('src') || '';
    const small = thumbnailUrl(full);
    if (small === full) return;
    main.setAttribute('src', small);
    const loader = new Image();
    loader.decoding = 'async';
    try { loader.fetchPriority = 'high'; } catch { /* Optional browser hint. */ }
    loader.onload = () => {
      if (main.isConnected && main.getAttribute('src') === small) main.setAttribute('src', full);
    };
    loader.src = full;
  }

  function productIdFrom(target) {
    const element = target instanceof Element ? target : null;
    const preview = element?.closest('[data-product-preview]');
    if (preview) return preview.dataset.productPreview;
    const link = element?.closest('a[href^="/products/"]');
    if (!link) return '';
    const match = new URL(link.href, window.location.origin).pathname.match(/^\/products\/([^/]+)$/);
    return match ? decodeURIComponent(match[1]) : '';
  }

  const saveData = () => navigator.connection?.saveData === true || document.documentElement.dataset.lowData === 'true';
  let hoverTimer = 0;
  let hoverId = '';
  document.addEventListener('pointerover', (event) => {
    if (event.pointerType !== 'mouse' || saveData()) return;
    const id = productIdFrom(event.target);
    if (!id || id === hoverId) return;
    hoverId = id;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => prefetch(id), 90);
  }, { passive: true });
  document.addEventListener('pointerout', (event) => {
    if (event.pointerType !== 'mouse') return;
    if (productIdFrom(event.relatedTarget) === hoverId) return;
    clearTimeout(hoverTimer);
    hoverId = '';
  }, { passive: true });
  // A press opens the preview itself; it must not trigger a second request.
  document.addEventListener('pointerdown', () => { clearTimeout(hoverTimer); }, { passive: true, capture: true });
  for (const type of ['touchstart', 'focusin']) {
    document.addEventListener(type, (event) => {
      if (type === 'focusin' && (saveData() || !event.target.matches?.(':focus-visible'))) return;
      const id = productIdFrom(event.target);
      if (id) prefetch(id);
    }, { passive: true });
  }

  function focusReady(modal) {
    enhanceGallery(modal);
    const share = modal.querySelector('#productModalShare');
    const active = document.activeElement;
    if (share && (active === document.body || active === modal.querySelector('[data-close-product-preview]'))) {
      share.focus({ preventScroll: true });
    }
  }

  window.ClassicMartProductPreviewData = Object.freeze({ showPending, load, prefetch, focusReady, enhanceGallery, thumbnailUrl });
})();
