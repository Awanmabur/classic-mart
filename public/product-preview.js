(() => {
  'use strict';

  const qs = (selector, root = document) => root.querySelector(selector);
  const qsa = (selector, root = document) => [...root.querySelectorAll(selector)];
  const modal = qs('#productModal');
  const backdrop = qs('#modalBackdrop');
  const content = qs('#productModalContent');
  if (!modal || !backdrop || !content) return;

  const state = {
    products: [],
    categories: [],
    wishlist: [],
    csrfToken: '',
    locale: 'en-UG',
    currency: 'UGX',
    productId: '',
    variantId: '',
    quantity: 1,
    loaded: false,
    loading: null,
    lastFocused: null,
    operation: 0,
  };

  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;',
  })[character]);

  function normalizeProduct(product = {}) {
    const price = Number(product.price) || 0;
    const oldPrice = Number(product.oldPrice ?? price) || price;
    const stock = Math.max(0, Number(product.stock) || 0);
    const seller = product.seller || {};
    const images = (Array.isArray(product.images) && product.images.length ? product.images : [product.image])
      .filter(Boolean);
    return {
      ...product,
      id: String(product.id || ''),
      name: String(product.name || 'Product'),
      subtitle: String(product.subtitle || ''),
      description: String(product.description || 'Product information is provided by the seller.'),
      category: String(product.category || ''),
      brand: String(product.brand || 'Classic Mart'),
      sku: String(product.sku || 'Not provided'),
      barcode: String(product.barcode || product.variants?.[0]?.barcode || ''),
      videoUrl: String(product.videoUrl || ''),
      attributes: product.attributes && typeof product.attributes === 'object' ? product.attributes : {},
      publishedAt: product.publishedAt || '',
      qualityScore: Math.max(0, Math.min(100, Number(product.qualityScore) || 0)),
      policyVersion: String(product.policyVersion || ''),
      deliveryOptions: product.deliveryOptions && typeof product.deliveryOptions === 'object' ? product.deliveryOptions : {},
      doorTrial: product.doorTrial === true,
      ratingDistribution: product.ratingDistribution && typeof product.ratingDistribution === 'object' ? product.ratingDistribution : { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      promoterCommissionBps: Math.max(0, Math.min(5000, Number(product.promoterCommissionBps) || 0)),
      badge: String(product.badge || (oldPrice > price ? 'Deal' : 'Featured')),
      badgeTone: product.badgeTone || (product.badge === 'Deal' ? 'red' : product.badge === 'New Arrival' ? 'teal' : 'orange'),
      price,
      oldPrice,
      currency: product.currency || state.currency,
      stock,
      rating: Math.max(0, Math.min(5, Number(product.rating) || 0)),
      reviews: Math.max(0, Number(product.reviews) || 0),
      sold: Math.max(0, Number(product.sold) || 0),
      image: images[0] || '/assets/product-placeholder.svg',
      images: images.length ? images : ['/assets/product-placeholder.svg'],
      variants: Array.isArray(product.variants) ? product.variants : [],
      reviewItems: Array.isArray(product.reviewItems) ? product.reviewItems : [],
      mediaReviews: Math.max(0, Number(product.mediaReviews) || 0),
      questions: Array.isArray(product.questions) ? product.questions : [],
      reviewPage: product.reviewPage || { count: 0, total: 0, hasMore: false, next: '' },
      questionPage: product.questionPage || { count: 0, total: 0, hasMore: false, next: '' },
      tags: Array.isArray(product.tags) && product.tags.length
        ? product.tags
        : [product.categoryName, product.category, product.brand].filter(Boolean),
      availabilityStatus: stock > 0 ? 'In stock' : 'Out of stock',
      warrantyInformation: product.warrantyInformation || product.attributes?.warranty || 'Seller warranty terms were not provided',
      shippingInformation: product.shippingInformation || (Number(product.freeStandardShippingThreshold) > 0 ? `Free standard delivery on eligible orders from ${money(Number(product.freeStandardShippingThreshold), product.currency || state.currency)}; final delivery options are shown at checkout.` : 'Delivery options and fees are shown at checkout'),
      returnPolicy: product.returnPolicy || (Number(product.returnWindowDays) > 0 ? `${Number(product.returnWindowDays)}-day return window for eligible items; final eligibility is frozen with the order.` : 'Return eligibility is shown before purchase'),
      weight: product.weight || (product.variants?.[0]?.weightGrams ? `${(Number(product.variants[0].weightGrams) / 1000).toFixed(2)} kg` : 'Not provided'),
      minimumOrderQuantity: Math.max(1, Number(product.minimumOrderQuantity) || 1),
      paymentMethods: Array.isArray(product.paymentMethods) ? product.paymentMethods : [],
      seller: {
        name: String(seller.name || 'Classic Mart Seller'),
        slug: String(seller.slug || ''),
        country: String(seller.country || 'Marketplace seller'),
        description: String(seller.description || 'Classic Mart marketplace seller.'),
        verified: seller.verified !== false,
        documentsChecked: seller.documentsChecked === true,
        verifiedAt: seller.verifiedAt || '',
        trust: seller.trust && typeof seller.trust === 'object' ? seller.trust : null,
      },
    };
  }

  function money(value, currency = state.currency) {
    try {
      return new Intl.NumberFormat(state.locale, { style: 'currency', currency }).format(Number(value) || 0);
    } catch {
      return `${currency} ${Number(value || 0).toLocaleString()}`;
    }
  }

  function deliveryTimeLabel(hours) {
    const value = Math.max(1, Number(hours) || 1);
    if (value < 24) return `${Math.ceil(value)} hour${Math.ceil(value) === 1 ? '' : 's'}`;
    const days = Math.ceil(value / 24);
    return `${days} day${days === 1 ? '' : 's'}`;
  }

  function reviewCount(value) {
    const number = Number(value) || 0;
    if (number >= 1000) return `${(number / 1000).toFixed(number >= 10000 ? 0 : 1)}K`;
    return String(number);
  }

  function feedbackReviewMarkup(review) {
    return `<article class="preview-review" data-review-id="${escapeHtml(review.publicId || '')}"><div class="review-avatar">V</div><div class="review-content"><div class="review-head"><div><strong>Verified buyer</strong><small>${review.verifiedPurchase ? 'Verified purchase' : 'Published review'}</small></div><span aria-label="${Number(review.rating) || 5} out of 5 stars">${starMarkup(Number(review.rating) || 5)}</span></div><p>${escapeHtml(review.body || review.title || 'Verified purchase review.')}</p>${window.ClassicMartCommunity?.reviewMedia(review) || ''}<div class="review-meta"><span>${review.publishedAt ? new Date(review.publishedAt).toLocaleDateString() : 'Published review'}</span></div></div></article>`;
  }

  function feedbackQuestionMarkup(item) {
    if (window.ClassicMartCommunity) return window.ClassicMartCommunity.question(item);
    return `<article data-question-id="${escapeHtml(item.publicId || '')}"><strong>${escapeHtml(item.question)}</strong><p>${escapeHtml(item.answer?.body || item.answer || '')}</p></article>`;
  }

  function starMarkup(value) {
    const rating = Math.max(0, Math.min(5, Math.round(Number(value) || 0)));
    return `${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}`;
  }

  function imageWithFallback(image, alt, className = '') {
    return `<img class="${escapeHtml(className)}" src="${escapeHtml(image || '/assets/product-placeholder.svg')}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async" data-fallback-src="/assets/product-placeholder.svg">`;
  }

  function badgeClass(product) {
    return `badge-${product.badgeTone || 'orange'}`;
  }

  function wishlistIcon(wished) {
    return wished ? '/assets/icons/heart.svg' : '/assets/icons/heart-regular.svg';
  }

  function categoryLabel(category = '') {
    return state.categories.find((item) => item.id === category)?.name ||
      String(category || 'Products').replaceAll('-', ' ').replace(/\b\w/g, (character) => character.toUpperCase());
  }

  function productById(id) {
    return state.products.find((product) => String(product.id) === String(id));
  }

  function variantById(product, variantId) {
    const variants = Array.isArray(product?.variants) ? product.variants : [];
    return variants.find((variant) => String(variant.id) === String(variantId)) ||
      variants.find((variant) => String(variant.id) === String(product?.variantId)) ||
      variants[0] || null;
  }

  function selectedProduct() {
    const product = productById(state.productId);
    if (!product) return null;
    const variant = variantById(product, state.variantId);
    if (!variant) return { ...product };
    return {
      ...product,
      variantId: variant.id,
      subtitle: variant.title || product.subtitle,
      price: Number(variant.price ?? product.price) || 0,
      oldPrice: Number(variant.oldPrice ?? variant.price ?? product.oldPrice ?? product.price) || 0,
      currency: variant.currency || product.currency,
      stock: Math.max(0, Number(variant.stock ?? product.stock) || 0),
      sku: variant.sku || product.sku,
      selectedVariant: variant,
    };
  }

  function showToast(message, options) {
    window.ClassicMartFlash.show(message, options);
  }

  // A guest's wishlist and comparison live in their session; this flag only
  // says there is something to load, so other guests skip the request.
  const guestLists = () => { try { return localStorage.getItem('classic-mart:guest-lists') === '1'; } catch { return false; } };
  const markGuestLists = () => { try { localStorage.setItem('classic-mart:guest-lists', '1'); } catch { /* Storage is optional. */ } };

  async function ensureCatalogue() {

    if (state.loaded) return;
    if (state.loading) return state.loading;
    state.loading = (async () => {
      let payload = window.ClassicMartCatalogueReady ? await window.ClassicMartCatalogueReady : null;
      if (!payload || !Array.isArray(payload.products)) {
        const response = await fetch('/api/v1/storefront/catalogue', {
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        });
        payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error?.message || 'Products could not be loaded.');
      }
      state.products = (payload.products || []).map(normalizeProduct);
      state.categories = payload.categories || [];
      state.wishlist = payload.state?.wishlist || [];
      state.csrfToken = payload.csrfToken || '';
      state.locale = payload.country?.locale || state.locale;
      state.currency = payload.country?.currency || state.currency;
      state.loaded = true;
    })().finally(() => { state.loading = null; });
    return state.loading;
  }

  function openModal(returnFocus = document.activeElement) {
    state.lastFocused = returnFocus;
    modal.hidden = false;
    modal.inert = false;
    backdrop.hidden = false;
    backdrop.classList.add('show');
    modal.classList.add('open');
    window.ClassicMartDialogIsolation.activate(modal, [backdrop]);
    document.body.classList.add('no-scroll');
  }

  function closeModal() {
    state.operation += 1;
    if (modal.hidden || modal.inert) return;
    modal.classList.remove('open');
    modal.inert = true;
    backdrop.classList.remove('show');
    window.ClassicMartSharing?.closeFallback();
    document.body.classList.remove('no-scroll');
    modal.hidden = true;
    backdrop.hidden = true;
    content.replaceChildren();
    window.ClassicMartDialogIsolation.release(modal);
    state.lastFocused?.focus?.({ preventScroll: true });
  }

  function updatePurchaseSummary() {
    const product = selectedProduct();
    if (!product) return;
    const maxQuantity = Math.max(1, Math.min(20, Number(product.stock) || 1));
    state.quantity = Math.max(1, Math.min(maxQuantity, Number(state.quantity) || 1));
    const quantity = state.quantity;
    const discount = product.oldPrice > product.price
      ? Math.max(0, Math.round((1 - product.price / product.oldPrice) * 100))
      : 0;
    const setText = (selector, value) => { const element = qs(selector, modal); if (element) element.textContent = value; };
    setText('#modalQuantity', String(quantity));
    // The original price is the only live total. No duplicate quantity-price block is rendered.
    setText('#previewUnitPrice', money(product.price * quantity, product.currency));
    setText('#previewOldPrice', product.oldPrice > product.price ? money(product.oldPrice * quantity, product.currency) : '');
    setText('#previewDiscount', discount ? `Save ${discount}%` : '');
    setText('#previewAvailability', Number(product.stock) > 0 ? 'In stock' : 'Out of stock');
    setText('#previewVariantTitle', product.subtitle || product.selectedVariant?.title || 'Default option');
    setText('#previewStockCount', `${product.stock} unit${Number(product.stock) === 1 ? '' : 's'} ready to order`);
    setText('#previewSku', `SKU: ${product.sku || 'Not provided'}`);

    const oldPrice = qs('#previewOldPrice', modal);
    if (oldPrice) oldPrice.hidden = !(product.oldPrice > product.price);
    const discountElement = qs('#previewDiscount', modal);
    if (discountElement) discountElement.hidden = !discount;
    const minus = qs('[data-modal-qty-minus]', modal);
    const plus = qs('[data-modal-qty-plus]', modal);
    if (minus) minus.disabled = quantity <= 1;
    if (plus) plus.disabled = product.stock <= quantity || quantity >= 20;
    const unavailable = Number(product.stock) <= 0;
    const addButton = qs('[data-modal-add-cart]', modal);
    const buyButton = qs('[data-buy-now]', modal);
    for (const button of [addButton, buyButton]) {
      if (!button) continue;
      button.disabled = unavailable;
      button.setAttribute('aria-disabled', String(unavailable));
    }
    const addLabel = addButton?.querySelector('[data-preview-add-label]');
    if (addLabel) addLabel.textContent = unavailable ? 'Out of stock' : 'Add to Cart';
    if (buyButton) buyButton.textContent = unavailable ? 'Out of stock' : 'Buy Now';
    const shareUrl = window.ClassicMartSharing.productUrl(product.id);
    const whatsapp = qs('.preview-whatsapp-button', modal);
    if (whatsapp) {
      whatsapp.href = `https://wa.me/?text=${encodeURIComponent(`Hello Classic Mart, I am interested in ${quantity} × ${product.name} (${product.subtitle || 'Default'}) for ${money(product.price * quantity, product.currency)}. ${shareUrl}`)}`;
    }
  }

  function configureToolbar(product) {
    const wished = state.wishlist.includes(product.id);
    const shareButton = qs('#productModalShare');
    const wishlistButton = qs('#productModalWishlist');
    if (shareButton) {
      shareButton.disabled = false;
      shareButton.dataset.shareProduct = product.id;
      shareButton.dataset.shareTitle = product.name;
    }
    window.ClassicMartSharing.closeFallback();
    if (wishlistButton) {
      wishlistButton.disabled = false;
      wishlistButton.dataset.wishlist = product.id;
      wishlistButton.classList.toggle('active', wished);
      wishlistButton.setAttribute('aria-pressed', String(wished));
      const icon = wishlistButton.querySelector('img');
      if (icon) icon.src = wishlistIcon(wished);
    }
  }

  function renderProduct(product) {
    const initialVariant = variantById(product, product.variantId);
    state.productId = product.id;
    state.variantId = initialVariant?.id || '';
    state.quantity = 1;
    const lowData = document.documentElement.dataset.lowData === 'true' || navigator.connection?.saveData === true;
    const images = (product.images || [product.image]).slice(0, lowData ? 1 : 5);
    const discount = product.oldPrice > product.price
      ? Math.max(0, Math.round((1 - product.price / product.oldPrice) * 100))
      : 0;
    const dimensions = product.dimensions
      ? `${product.dimensions.width || '—'} × ${product.dimensions.height || '—'} × ${product.dimensions.depth || '—'} cm`
      : 'See packaging details';
    const shareUrl = window.ClassicMartSharing.productUrl(product.id);
    const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(`Hello Classic Mart, I am interested in ${product.name} (${money(product.price, product.currency)}). ${shareUrl}`)}`;

    const reviewItems = product.reviewItems.slice(0, 4);
    const reviewMarkup = reviewItems.length ? reviewItems.map(feedbackReviewMarkup).join('') : '<p class="empty-preview-copy">Customer feedback will appear here after verified purchases.</p>';

    const ratingTotal = Math.max(0, Number(product.reviews) || 0);
    const ratingRows = [5, 4, 3, 2, 1].map((stars) => {
      const count = Math.max(0, Number(product.ratingDistribution?.[stars] ?? product.ratingDistribution?.[String(stars)]) || 0);
      const value = ratingTotal ? Math.round((count / ratingTotal) * 100) : 0;
      return `<div class="rating-breakdown-row"><span>${stars} ★</span><i><b style="width:${value}%"></b></i><small>${count}</small></div>`;
    }).join('');

    const tagMarkup = (product.tags || [product.category, 'quality checked', 'buyer protected']).slice(0, 4)
      .map((tag) => `<span>${escapeHtml(String(tag).replaceAll('-', ' '))}</span>`).join('');
    const attributeMarkup = Object.entries(product.attributes || {}).filter(([, value]) => String(value || '').trim()).slice(0, 20).map(([name, value]) => `<div><dt>${escapeHtml(String(name).replaceAll('_', ' '))}</dt><dd>${escapeHtml(value)}</dd></div>`).join('');
    const promoterEarning = Math.max(0, Number(product.promoterCommissionBps) || 0) > 0 ? product.price * Math.max(0, Number(product.promoterCommissionBps) || 0) / 10000 : 0;
    const publishedLabel = product.publishedAt ? new Date(product.publishedAt).toLocaleDateString() : 'Published listing';
    const videoMarkup = product.videoUrl ? `<a class="preview-video-link" href="${escapeHtml(product.videoUrl)}" target="_blank" rel="noopener noreferrer">Watch product video ↗</a>` : '';
    const variantDetailMarkup = (product.variants || []).map((variant) => {
      const options = Object.entries(variant.options || {}).map(([key, value]) => `${escapeHtml(key)}: ${escapeHtml(value)}`).join(' · ');
      return `<article class="preview-variant-detail"><div><strong>${escapeHtml(variant.title || 'Default')}</strong><small>${options || 'Standard option'}</small></div><div><span>${money(Number(variant.price || product.price), variant.currency || product.currency)}</span><small>${Math.max(0, Number(variant.stock) || 0)} in stock</small></div><dl><div><dt>SKU</dt><dd>${escapeHtml(variant.sku || 'Not provided')}</dd></div>${variant.barcode ? `<div><dt>Barcode</dt><dd>${escapeHtml(variant.barcode)}</dd></div>` : ''}${Number(variant.weightGrams) > 0 ? `<div><dt>Weight</dt><dd>${(Number(variant.weightGrams)/1000).toFixed(2)} kg</dd></div>` : ''}</dl></article>`;
    }).join('');
    const paymentMarkup = (product.paymentMethods || []).map((method) => ({card:'Card',mobile:'Mobile money',cod:'Cash on delivery'}[method] || method).replaceAll('_',' ')).join(' · ');
    const deliveryOptions = product.deliveryOptions || {};
    const standardDeliveryLabel = deliveryOptions.standardEnabled === false ? 'Not available' : `Usually within ${deliveryTimeLabel(deliveryOptions.standardSlaHours || 72)}`;
    const expressDeliveryLabel = deliveryOptions.expressEnabled ? `Usually within ${deliveryTimeLabel(deliveryOptions.expressSlaHours || 24)}` : 'Not available';
    const pickupLabel = deliveryOptions.pickupEnabled ? 'Available at eligible pickup points' : 'Not available';
    const sellerVerifiedLabel = product.seller?.verifiedAt ? new Date(product.seller.verifiedAt).toLocaleDateString() : (product.seller?.verified ? 'Verified seller' : 'Verification unavailable');
    const mediaSummary = `${images.length} image${images.length === 1 ? '' : 's'}${product.videoUrl ? ' · video available' : ''}`;


    const relatedProducts = state.products
      .filter((item) => item.id !== product.id)
      .sort((left, right) => {
        const categoryDifference = Number(right.category === product.category) - Number(left.category === product.category);
        if (categoryDifference) return categoryDifference;
        const brandDifference = Number(right.brand === product.brand) - Number(left.brand === product.brand);
        if (brandDifference) return brandDifference;
        return right.rating - left.rating || right.sold - left.sold;
      })
      .slice(0, 5);

    const relatedMarkup = relatedProducts.map((item) => `
      <article class="preview-related-card" data-product-preview="${escapeHtml(item.id)}">
        <div class="preview-related-image">${imageWithFallback(item.image, item.name)}</div>
        <div class="preview-related-copy">
          <h4><button aria-label="Open ${escapeHtml(item.name)} preview" class="product-preview-button" data-product-preview="${escapeHtml(item.id)}" type="button">${escapeHtml(item.name)}</button></h4>
          <div class="preview-related-commerce"><strong>${money(item.price, item.currency)}</strong><span>${item.reviews ? `${item.rating.toFixed(1)} ★ (${reviewCount(item.reviews)})` : 'New'}</span></div>
          <button type="button" data-preview-related-add="${escapeHtml(item.id)}">Add to cart</button>
        </div>
      </article>`).join('');

    content.innerHTML = `
      <div class="product-preview">
        <nav class="preview-breadcrumb" aria-label="Breadcrumb"><a href="/">Home</a><b>›</b><a href="/products?category=${encodeURIComponent(product.category)}">${escapeHtml(categoryLabel(product.category))}</a><b>›</b><strong>${escapeHtml(product.name)}</strong></nav>

        <div class="product-preview-main">
          <div class="product-gallery">
            <div class="gallery-main"><img id="previewMainImage" src="${escapeHtml(images[0] || product.image)}" alt="${escapeHtml(product.name)}" referrerpolicy="no-referrer" data-fallback-src="/assets/product-placeholder.svg"></div>
            <div class="gallery-thumbnails" aria-label="Product images">
              ${images.map((image, imageIndex) => `<button class="gallery-thumb ${imageIndex === 0 ? 'active' : ''}" data-gallery-thumb="${escapeHtml(image)}" type="button" aria-label="View image ${imageIndex + 1}"><img src="${escapeHtml(image)}" alt="${escapeHtml(product.name)} view ${imageIndex + 1}" loading="lazy" referrerpolicy="no-referrer" data-fallback-src="/assets/product-placeholder.svg"></button>`).join('')}
            </div>
          </div>

          <div class="product-modal-copy">
            <div class="preview-badges"><span class="product-badge ${badgeClass(product)}">${escapeHtml(product.badge)}</span>${product.seller?.documentsChecked ? '<span class="verified-badge"><img src="/assets/icons/circle-check.svg" alt=""> Verified seller</span>' : ''}</div>
            <h2 id="productModalTitle">${escapeHtml(product.name)}</h2>
            <div class="preview-title-meta"><a href="/products?brand=${encodeURIComponent(product.brandSlug || product.brand)}">${escapeHtml(product.brand)}</a><span>${product.reviews ? `${Number(product.rating || 0).toFixed(1)} ★ · ${reviewCount(product.reviews)} reviews` : 'New · no verified reviews yet'}</span><span>${reviewCount(product.sold || 0)} sold</span></div>
            <div class="preview-price-row" aria-live="polite"><strong id="previewUnitPrice">${money(product.price, product.currency)}</strong><del id="previewOldPrice" ${product.oldPrice > product.price ? '' : 'hidden'}>${product.oldPrice > product.price ? money(product.oldPrice, product.currency) : ''}</del><span id="previewDiscount" ${discount ? '' : 'hidden'}>${discount ? `Save ${discount}%` : ''}</span></div>
            <div class="cm-price-history" data-price-history data-product-id="${escapeHtml(product.id)}" hidden></div>
            <div class="cm-delivery-box" data-delivery-box data-price="${escapeHtml(String(product.price))}" hidden></div>
            ${product.doorTrial ? '<p class="cm-door-trial"><img src="/assets/icons/rotate-left.svg" alt=""> <span><strong>Try it at the door.</strong> Give back what you do not want to the rider and pay only for what you keep.</span></p>' : ''}
            <div class="preview-value-row">${promoterEarning > 0 ? `<span>Promoter earns <strong>${money(promoterEarning, product.currency)}</strong></span>` : ''}<span>Listed ${escapeHtml(publishedLabel)}</span>${videoMarkup}</div>
            <div class="preview-payment-note"><img src="/assets/icons/credit-card.svg" alt=""><span>${paymentMarkup ? `Payment options: ${escapeHtml(paymentMarkup)}. ` : ''}Taxes and delivery are calculated before confirmation.</span></div>
            <p class="preview-description" id="productModalDescription">${escapeHtml(product.description)}</p>

            <div class="preview-stock-line"><span class="stock-dot"></span><strong id="previewAvailability">${escapeHtml(product.availabilityStatus)}</strong><span id="previewVariantTitle">${escapeHtml(initialVariant?.title || product.subtitle || 'Default option')}</span><span id="previewStockCount">${product.stock} unit${Number(product.stock) === 1 ? '' : 's'} ready to order</span><span class="preview-sku" id="previewSku">SKU: ${escapeHtml(product.sku)}</span></div>

            <div class="preview-choice-grid">
              <div class="preview-option-block">
                <div class="preview-option-heading"><span>Choose option</span></div>
                <div class="preview-option-row">
                  <div class="option-chips">${(product.variants || []).map((variant) => `<button class="${String(variant.id) === String(initialVariant?.id) ? 'active' : ''}" type="button" data-preview-option="${escapeHtml(variant.id)}" aria-pressed="${String(variant.id) === String(initialVariant?.id)}">${escapeHtml(variant.title)}${Number(variant.stock) > 0 ? '' : ' · Out of stock'}</button>`).join('')}</div>
                  <div class="modal-quantity" aria-label="Quantity"><button data-modal-qty-minus type="button" aria-label="Decrease quantity">−</button><strong id="modalQuantity">1</strong><button data-modal-qty-plus type="button" aria-label="Increase quantity">+</button></div>
                </div>
              </div>
            </div>

            <div class="preview-purchase-actions" aria-label="Purchase actions">
              <button class="button button-primary preview-cart-button" data-modal-add-cart="${escapeHtml(product.id)}" type="button"><img src="/assets/icons/cart-plus.svg" alt=""><span data-preview-add-label>Add to Cart</span></button>
              <button class="buy-now-button" data-buy-now="${escapeHtml(product.id)}" type="button">Buy Now</button>
              <a class="preview-whatsapp-button" href="${whatsappUrl}" target="_blank" rel="noopener noreferrer" aria-label="Chat about this product on WhatsApp"><img class="whatsapp-logo" src="/assets/icons/whatsapp.svg" alt=""><strong>WhatsApp</strong></a>
            </div>
            <div class="cm-group-offer" data-group-buy data-product-id="${escapeHtml(product.id)}" hidden></div>
            <div class="cm-parts-offer" data-pay-parts data-product-id="${escapeHtml(product.id)}" hidden></div>
          </div>
        </div>

        <section class="preview-information-grid" aria-label="Shopping information">
          <article><img src="/assets/icons/rotate-left.svg" alt=""><div><strong>Returns</strong><small>${escapeHtml(product.returnPolicy)}</small></div></article>
          <article><img src="/assets/icons/circle-check.svg" alt=""><div><strong>Warranty</strong><small>${escapeHtml(product.warrantyInformation)}</small></div></article>
          <article><img src="/assets/icons/headset.svg" alt=""><div><strong>Delivery</strong><small>${escapeHtml(product.shippingInformation)}</small></div></article>
        </section>

        <section class="preview-panel preview-buying-details" aria-label="Buying details">
          <div class="preview-panel-heading"><span>Buying details</span><h3>Delivery, protection and listing facts</h3></div>
          <div class="preview-buying-cards">
            <article class="preview-buying-card">
              <div class="preview-buying-card-heading"><span>Delivery &amp; payment</span><strong>How you receive and pay</strong></div>
              <dl class="preview-buying-grid">
                <div><dt>Standard delivery</dt><dd>${escapeHtml(standardDeliveryLabel)}</dd></div>
                <div><dt>Express delivery</dt><dd>${escapeHtml(expressDeliveryLabel)}</dd></div>
                <div><dt>Pickup</dt><dd>${escapeHtml(pickupLabel)}</dd></div>
                <div><dt>Returns</dt><dd>${Math.max(0, Number(product.returnWindowDays) || 0) ? `${Math.max(0, Number(product.returnWindowDays) || 0)} days for eligible items` : 'Eligibility shown before purchase'}</dd></div>
                <div><dt>Payment</dt><dd>${escapeHtml(paymentMarkup || 'Shown at checkout')}</dd></div>
              </dl>
            </article>
            <article class="preview-buying-card">
              <div class="preview-buying-card-heading"><span>Listing &amp; seller</span><strong>Product and marketplace facts</strong></div>
              <dl class="preview-buying-grid">
                <div><dt>Product ID</dt><dd>${escapeHtml(product.id)}</dd></div>
                <div><dt>Product media</dt><dd>${escapeHtml(mediaSummary)}</dd></div>
                ${product.seller?.documentsChecked ? `<div><dt>Seller verification</dt><dd>${escapeHtml(sellerVerifiedLabel)}</dd></div>` : ''}${product.seller?.trust ? `<div><dt>Seller trust</dt><dd>${product.seller.trust.score === null || product.seller.trust.score === undefined ? 'New seller' : `${escapeHtml(product.seller.trust.score)} of 100 · ${escapeHtml(product.seller.trust.label || '')}`}</dd></div>` : ''}
                ${Number(product.qualityScore) > 0 ? `<div><dt>Listing completeness</dt><dd>${Math.round(Number(product.qualityScore))}%</dd></div>` : ''}
                ${product.policyVersion ? `<div><dt>Marketplace policy</dt><dd>${escapeHtml(product.policyVersion)}</dd></div>` : ''}
              </dl>
            </article>
          </div>
        </section>

        <div class="product-preview-extra">
          <section class="preview-panel preview-overview-panel">
            <div class="preview-panel-heading"><span>Overview</span><h3>Why shoppers choose it</h3></div>
            <ul>
              <li><img src="/assets/icons/check.svg" alt=""> Published after catalogue moderation</li>
              <li><img src="/assets/icons/check.svg" alt=""> Current stock is read from seller inventory</li>
              <li><img src="/assets/icons/check.svg" alt=""> Price and country availability come from the live listing</li>
              <li><img src="/assets/icons/check.svg" alt=""> Product images are approved and served by Classic Mart</li>
            </ul>
            <div class="preview-tag-list">${tagMarkup}</div>
          </section>
          <section class="preview-panel">
            <div class="preview-panel-heading"><span>Details</span><h3>Specifications</h3></div>
            <dl class="spec-list"><div><dt>Brand</dt><dd>${escapeHtml(product.brand)}</dd></div><div><dt>SKU</dt><dd>${escapeHtml(product.sku)}</dd></div>${product.barcode ? `<div><dt>Barcode</dt><dd>${escapeHtml(product.barcode)}</dd></div>` : ''}<div><dt>Category</dt><dd>${escapeHtml(categoryLabel(product.category))}</dd></div><div><dt>Dimensions</dt><dd>${escapeHtml(dimensions)}</dd></div><div><dt>Weight</dt><dd>${escapeHtml(product.weight)}</dd></div><div><dt>Minimum order</dt><dd>${product.minimumOrderQuantity} unit</dd></div><div><dt>Published</dt><dd>${escapeHtml(publishedLabel)}</dd></div>${attributeMarkup}</dl>
          </section>
          <section class="preview-panel seller-panel">
            <div class="seller-logo">${escapeHtml(product.seller.name.charAt(0).toUpperCase())}</div><div><span>Sold by</span><h3>${escapeHtml(product.seller.name)}</h3><p>${escapeHtml(product.seller.description)}</p><div><b>${escapeHtml(product.seller.country)}</b><b>${product.stock} available</b><b>Verified seller</b></div>${window.ClassicMartCommunity?.sellerTrust(product.seller.trust) || ''}<div class="seller-panel-links">${product.seller.slug ? `<a href="/sellers/${encodeURIComponent(product.seller.slug)}">Seller profile</a><a href="/products?seller=${encodeURIComponent(product.seller.slug)}">Seller products</a>` : ''}</div></div>
          </section>
        </div>

        <section class="preview-panel preview-variant-panel"><div class="preview-panel-heading"><span>Options</span><h3>Available variants</h3></div><div class="preview-variant-details">${variantDetailMarkup || '<p class="empty-preview-copy">One standard option is available.</p>'}</div></section>

        <section class="preview-reviews" id="previewReviews">
          <div class="preview-section-title"><div><span>Ratings &amp; reviews</span><h3>Feedback from verified buyers</h3></div><button class="review-write-button" type="button" data-focus-review-form>Write a review</button></div>
          <div class="preview-ai-summary" id="previewAiSummary"><small>Classic AI review summary uses verified-purchase reviews only. Summary unavailable until enough review data and an approved AI provider are available.</small></div><div class="preview-ratings-layout">
            <aside class="rating-overview-card">
              <div class="rating-score"><strong>${product.rating.toFixed(1)}</strong><span>${starMarkup(product.rating)}</span><small>Based on ${reviewCount(product.reviews)} ratings</small></div>
              <div class="rating-breakdown">${ratingRows}</div>
              <div class="rating-highlights">${product.reviews ? `<span><b>${product.rating.toFixed(1)}</b> average</span><span><b>${reviewCount(product.reviews)}</b> reviews</span>` : '<span><b>New</b> No verified reviews yet</span>'}</div>
            </aside>
            ${product.mediaReviews ? `<button class="outline-button cm-media-filter" type="button" data-media-reviews="${escapeHtml(product.id)}">With photos and videos (${product.mediaReviews})</button>` : ``}
            <div class="preview-review-list">${reviewMarkup}</div>${product.reviewPage?.hasMore ? `<button class="outline-button" type="button" data-load-more-reviews>Load more reviews</button>` : ``}
          </div>

          <form class="preview-review-form" id="previewReviewForm" data-product-name="${escapeHtml(product.name)}">
            <div class="review-form-heading"><div><span>Share your experience</span><h3>Write a product review</h3></div><small>Only verified purchases are published publicly.</small></div>
            <div class="review-star-input" role="radiogroup" aria-label="Your rating">
              ${[1, 2, 3, 4, 5].map((star) => `<button type="button" data-review-star="${star}" aria-label="${star} star${star > 1 ? 's' : ''}">★</button>`).join('')}
              <input type="hidden" id="previewReviewRating" name="rating" value="0">
            </div>
            <div class="review-form-grid"><label>Review title<input name="title" type="text" required maxlength="160" placeholder="Summarise your experience"></label></div>
            <label>Your review<textarea name="review" rows="4" required placeholder="What did you like? How was the quality, value and delivery?"></textarea></label>
            <label class="review-media-field">Add photos or a short video <small>Up to 4 photos and 1 video of up to 60 seconds. Shown with your review.</small><input name="media" type="file" multiple accept="image/jpeg,image/png,image/webp,image/avif,video/mp4,video/quicktime,video/webm"></label>
            <div class="review-form-actions"><button class="button button-primary" type="submit">Submit review</button></div>
          </form>
        </section>

        <section class="preview-panel preview-community-panel" aria-labelledby="previewQuestionsTitle" data-community-product="${escapeHtml(product.id)}">
          <div class="preview-panel-heading"><span>Questions &amp; alerts</span><h3 id="previewQuestionsTitle">Ask people who bought it</h3></div>
          <div class="preview-question-list">${product.questions.length ? product.questions.map(feedbackQuestionMarkup).join('') : '<p class="empty-preview-copy">No answers yet. Ask, and people who bought it will be asked to help.</p>'}</div>${product.questionPage?.hasMore ? `<button class="outline-button" type="button" data-load-more-questions>Load more questions</button>` : ``}
          <form id="previewQuestionForm" class="preview-review-form"><label>Your question<textarea name="question" rows="2" minlength="5" maxlength="500" required placeholder="Ask about size, compatibility, warranty or another product detail"></textarea></label><button class="button" type="submit">Submit question</button></form>
          <div class="review-form-actions preview-alert-actions">${Number(product.stock||0)<=0?'<button class="button" type="button" data-product-alert="restock">Notify me when restocked</button>':''}<button class="button" type="button" data-product-alert="price_drop">Watch price drops</button></div>
        </section>

        <section class="preview-related-products" aria-labelledby="previewRelatedTitle">
          <div class="preview-related-heading">
            <div><span>Recommended for you</span><h3 id="previewRelatedTitle">Other products you may like</h3></div>
            <a href="/products?category=${encodeURIComponent(product.category)}">View all</a>
          </div>
          <div class="preview-related-grid" id="previewRelatedGrid">${relatedMarkup}</div>
        </section>
      </div>`;

    configureToolbar(product);
    updatePurchaseSummary();
  }

  async function recordRecent(productId) {
    if (!state.csrfToken) return;
    fetch(`/api/v1/storefront/recent/${encodeURIComponent(productId)}`, {
      method: 'POST', credentials: 'same-origin',
      headers: { Accept: 'application/json', 'x-csrf-token': state.csrfToken },
    }).catch(() => {});
  }

  async function loadAiEnhancements(product) {
    Promise.allSettled([
      fetch(`/api/v1/ai/products/${encodeURIComponent(product.id)}/similar`, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then((response) => response.ok ? response.json() : null),
      fetch(`/api/v1/ai/products/${encodeURIComponent(product.id)}/review-summary`, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then((response) => response.ok ? response.json() : null),
    ]).then(([similarResult, reviewResult]) => {
      if (state.productId !== product.id) return;
      const similar = similarResult.status === 'fulfilled' ? (similarResult.value?.products || []) : [];
      const grid = qs('#previewRelatedGrid', modal);
      if (grid && similar.length) {
        grid.innerHTML = similar.slice(0, 5).map((item) => `
          <article class="preview-related-card" data-product-preview="${escapeHtml(item.id)}">
            <div class="preview-related-image">${imageWithFallback(item.image, item.name)}</div>
            <div class="preview-related-copy"><h4><button aria-label="Open ${escapeHtml(item.name)} preview" class="product-preview-button" data-product-preview="${escapeHtml(item.id)}" type="button">${escapeHtml(item.name)}</button></h4><div class="preview-related-commerce"><strong>${money(item.price, item.currency)}</strong><span>${Number(item.reviews || 0) ? `${Number(item.rating || 0).toFixed(1)} ★ (${reviewCount(item.reviews)})` : 'New'}</span></div><button type="button" data-preview-related-add="${escapeHtml(item.id)}">Add to cart</button></div>
          </article>`).join('');
      }
      const summary = reviewResult.status === 'fulfilled' ? reviewResult.value?.summary : null;
      const summaryBox = qs('#previewAiSummary', modal);
      if (summaryBox && summary?.reviewCount > 0) {
        summaryBox.innerHTML = `<strong>Classic AI review summary</strong><p>${escapeHtml(summary.summary || '')}</p><small>Based on ${Number(summary.reviewCount) || 0} verified-purchase reviews. AI-generated summary; check individual reviews for context.</small>`;
      }
    }).catch(() => {});
  }

  async function openProduct(productId, name) {
    const operation = ++state.operation;
    const returnFocus = !modal.hidden && !modal.inert ? state.lastFocused : document.activeElement;
    const id = String(productId || '');
    if (!id) return;
    try {
      state.productId = '';
      state.variantId = '';
      window.ClassicMartSharing.closeFallback();
      for (const button of [qs('#productModalShare'), qs('#productModalWishlist')]) if (button) button.disabled = true;
      window.ClassicMartProductPreviewData.showPending(content, name || productById(id)?.name, { productId: id, image: productById(id)?.image, category: productById(id)?.categoryName });
      openModal(returnFocus);
      // Request only the selected product before fetching optional personal
      // catalogue state. A guest no longer downloads the entire catalogue.
      const detailTask = window.ClassicMartProductPreviewData.load(id);
      const catalogueTask = (document.body.dataset.storefrontAuthenticated === 'true' || document.querySelector('meta[name="csrf-token"]')?.content || window.ClassicMartCatalogueReady)
        ? ensureCatalogue().catch(() => null) : Promise.resolve(null);
      const detail = await detailTask;
      if (operation !== state.operation) return;
      const product = normalizeProduct(detail);
      const index = state.products.findIndex((item) => item.id === product.id);
      if (index >= 0) state.products[index] = product;
      else state.products.unshift(product);
      renderProduct(product);
      content.scrollTop = 0;
      window.ClassicMartProductPreviewData.focusReady(modal);
      const wishlist = qs('#productModalWishlist');
      if (wishlist && !state.loaded && (document.body.dataset.storefrontAuthenticated === 'true' || document.querySelector('meta[name="csrf-token"]')?.content)) wishlist.disabled = true;
      loadAiEnhancements(product);
      // The catalogue can finish later; never overwrite the verified detail
      // with an earlier price or stock snapshot.
      void catalogueTask.then(() => {
        if (operation !== state.operation) return;
        const current = state.products.findIndex((item) => item.id === product.id);
        if (current >= 0) state.products[current] = product;
        else state.products.unshift(product);
        configureToolbar(product);
        recordRecent(product.id);
      });
    } catch (error) {
      if (operation !== state.operation) return;
      closeModal();
      showToast(error.message || 'Product preview could not be opened.', { type: 'error' });
    }
  }

  async function addSelectedToCart({ buyNow = false } = {}) {
    const product = selectedProduct();
    if (!product || product.stock < 1) return;
    if (!window.ClassicMartCart) {
      showToast('Cart is still loading. Please try again.');
      return;
    }
    const button = buyNow ? qs('[data-buy-now]', modal) : qs('[data-modal-add-cart]', modal);
    const previous = button?.innerHTML || '';
    if (button) {
      button.disabled = true;
      button.textContent = buyNow ? 'Preparing checkout…' : 'Added ✓';
    }
    try {
      await window.ClassicMartCart.add(product, state.quantity, buyNow ? {} : { source: button });
      if (buyNow) window.location.assign('/cart');
      else {
        showToast(`${state.quantity} × ${product.name} added to cart`);
        updatePurchaseSummary();
      }
    } catch (error) {
      showToast(error.message || 'Product could not be added.', { type: 'error' });
    } finally {
      if (button && document.body.contains(button)) button.innerHTML = previous;
      updatePurchaseSummary();
    }
  }

  async function addRelated(productId, button) {
    const product = productById(productId);
    if (!product || !window.ClassicMartCart) return;
    const previous = button.innerHTML;
    button.disabled = true;
    button.textContent = 'Added ✓';
    try {
      await window.ClassicMartCart.add(product, 1, { source: button });
      showToast(`${product.name} added to cart`);
    } catch (error) {
      showToast(error.message || 'Product could not be added.', { type: 'error' });
      button.innerHTML = previous;
    } finally {
      setTimeout(() => {
        if (!document.body.contains(button)) return;
        button.disabled = product.stock < 1;
        button.innerHTML = previous;
      }, 900);
    }
  }

  async function toggleWishlist(productId, source = null) {
    const id = String(productId || '');
    const included = state.wishlist.includes(id);
    const token = state.csrfToken || window.ClassicMartCart?.getCsrfToken?.() || '';
    if (!token) {
      window.location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
      return;
    }
    const response = await fetch(`/api/v1/storefront/wishlist/${encodeURIComponent(id)}`, {
      method: included ? 'DELETE' : 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'x-csrf-token': token },
    });
    if (response.status === 401) {
      window.location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
      return;
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      showToast(payload.error?.message || 'Wishlist could not be updated.');
      return;
    }
    if (!included && source) window.ClassicMartCart?.flyToWishlist?.(source);
    if (document.body.dataset.storefrontAuthenticated !== 'true') markGuestLists();
    state.wishlist = payload.wishlist || [];
    document.querySelectorAll('[data-wishlist-count]').forEach((badge) => { badge.textContent = String(state.wishlist.length); });
    configureToolbar(productById(id));
    showToast(included ? 'Product removed from wishlist' : 'Product saved to wishlist');
  }

  async function loadMoreReviews(button) {
    const product=selectedProduct();if(!product?.reviewPage?.hasMore||!product.reviewPage.next)return;button.disabled=true;
    try{const response=await fetch(`/api/v1/reviews/product/${encodeURIComponent(product.id)}?limit=20&after=${encodeURIComponent(product.reviewPage.next)}`,{credentials:'same-origin',headers:{Accept:'application/json'}});const payload=await response.json().catch(()=>({}));if(!response.ok)throw new Error(payload.error?.message||'Reviews could not be loaded.');const seen=new Set(product.reviewItems.map(row=>String(row.publicId||'')));for(const row of payload.reviews||[]){if(!seen.has(String(row.publicId||''))){product.reviewItems.push(row);seen.add(String(row.publicId||''));}}product.reviewPage=payload.page||{hasMore:false,next:''};const list=qs('.preview-review-list',modal);if(list){list.querySelector('.empty-preview-copy')?.remove();for(const row of payload.reviews||[])if(!list.querySelector(`[data-review-id="${CSS.escape(String(row.publicId||''))}"]`))list.insertAdjacentHTML('beforeend',feedbackReviewMarkup(row));}if(!product.reviewPage.hasMore)button.remove();else button.disabled=false;}catch(error){button.disabled=false;showToast(error.message||'Reviews could not be loaded.');}
  }

  async function loadMoreQuestions(button) {
    const product=selectedProduct();if(!product?.questionPage?.hasMore||!product.questionPage.next)return;button.disabled=true;
    try{const response=await fetch(`/api/v1/storefront/products/${encodeURIComponent(product.id)}/questions?limit=20&after=${encodeURIComponent(product.questionPage.next)}`,{credentials:'same-origin',headers:{Accept:'application/json'}});const payload=await response.json().catch(()=>({}));if(!response.ok)throw new Error(payload.error?.message||'Questions could not be loaded.');const seen=new Set(product.questions.map(row=>String(row.publicId||'')));for(const row of payload.questions||[]){if(!seen.has(String(row.publicId||''))){product.questions.push(row);seen.add(String(row.publicId||''));}}product.questionPage=payload.page||{hasMore:false,next:''};const list=qs('.preview-question-list',modal);if(list){list.querySelector('.empty-preview-copy')?.remove();for(const row of payload.questions||[])if(!list.querySelector(`[data-question-id="${CSS.escape(String(row.publicId||''))}"]`))list.insertAdjacentHTML('beforeend',feedbackQuestionMarkup(row));}if(!product.questionPage.hasMore)button.remove();else button.disabled=false;}catch(error){button.disabled=false;showToast(error.message||'Questions could not be loaded.');}
  }

  async function submitReview(form) {
    const product = selectedProduct();
    const rating = Number(qs('#previewReviewRating', form)?.value || 0);
    if (!rating) {
      showToast('Please choose a star rating');
      qs('[data-review-star]', form)?.focus();
      return;
    }
    if (!state.csrfToken) {
      window.location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
      return;
    }
    const formData = new FormData(form);
    const response = await fetch('/api/v1/reviews', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json', Accept: 'application/json', 'x-csrf-token': state.csrfToken },
      body: JSON.stringify({ productId: product.id, rating, title: formData.get('title'), body: formData.get('review') }),
    });
    const payload = await response.json().catch(() => ({}));
    if (response.status === 401) {
      window.location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
      return;
    }
    if (!response.ok) {
      showToast(payload.error?.message || 'Review could not be submitted.');
      return;
    }
    // Photos and a short video go with the review.
    const files = form.querySelector('input[name="media"]')?.files;
    if (files?.length && payload.review?.publicId && window.ClassicMartCommunity) {
      showToast('Adding your photos and video…');
      await window.ClassicMartCommunity.uploadReviewFiles(payload.review.publicId, files, state.csrfToken);
    }
    showToast(payload.review?.status === 'published' ? 'Thank you. Your review is live.' : 'Thank you. Your review will show after a quick check.');
    await openProduct(product.id);
  }

  async function submitQuestion(form) {
    const product = selectedProduct();
    if (!state.csrfToken) {
      window.location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
      return;
    }
    const question = String(new FormData(form).get('question') || '').trim();
    const response = await fetch(`/api/v1/storefront/products/${encodeURIComponent(product.id)}/questions`, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json', Accept: 'application/json', 'x-csrf-token': state.csrfToken },
      body: JSON.stringify({ question }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      showToast(payload.error?.message || 'Question could not be submitted.');
      return;
    }
    form.reset();
    showToast('Question sent. The seller and people who bought it will be asked.');
  }

  async function saveAlert(type, opener) {
    const product = selectedProduct();
    // Guests can follow a product by email too; signed-in shoppers keep their account alerts.
    if (window.ClassicMartAlerts) {
      const message = await window.ClassicMartAlerts.follow(product.id, type, { opener, name: product.name });
      if (message) showToast(message);
      return;
    }
    if (!state.csrfToken) {
      window.location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
      return;
    }
    const response = await fetch(`/api/v1/storefront/alerts/${encodeURIComponent(product.id)}`, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json', Accept: 'application/json', 'x-csrf-token': state.csrfToken },
      body: JSON.stringify({ type }),
    });
    const payload = await response.json().catch(() => ({}));
    showToast(response.ok ? 'Product alert saved.' : (payload.error?.message || 'Alert could not be saved.'));
  }

  document.addEventListener('click', async (event) => {
    if (event.defaultPrevented) return;
    const close = event.target.closest('[data-close-product-preview]');
    if (close) {
      event.preventDefault();
      closeModal();
      return;
    }

    const relatedAdd = event.target.closest('[data-preview-related-add]');
    if (relatedAdd) {
      event.preventDefault();
      event.stopPropagation();
      await addRelated(relatedAdd.dataset.previewRelatedAdd, relatedAdd);
      return;
    }

    const addButton = event.target.closest('[data-modal-add-cart]');
    if (addButton) {
      event.preventDefault();
      await addSelectedToCart();
      return;
    }

    const buyButton = event.target.closest('[data-buy-now]');
    if (buyButton) {
      event.preventDefault();
      await addSelectedToCart({ buyNow: true });
      return;
    }

    const quantityMinus = event.target.closest('[data-modal-qty-minus]');
    if (quantityMinus) {
      state.quantity -= 1;
      updatePurchaseSummary();
      return;
    }
    const quantityPlus = event.target.closest('[data-modal-qty-plus]');
    if (quantityPlus) {
      state.quantity += 1;
      updatePurchaseSummary();
      return;
    }

    const option = event.target.closest('[data-preview-option]');
    if (option) {
      state.variantId = option.dataset.previewOption;
      state.quantity = 1;
      qsa('[data-preview-option]', modal).forEach((button) => {
        const active = button === option;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
      });
      updatePurchaseSummary();
      return;
    }

    const thumbnail = event.target.closest('[data-gallery-thumb]');
    if (thumbnail) {
      const main = qs('#previewMainImage', modal);
      if (main) main.src = thumbnail.dataset.galleryThumb;
      qsa('[data-gallery-thumb]', modal).forEach((button) => button.classList.toggle('active', button === thumbnail));
      return;
    }

    const shareButton = event.target.closest('#productModalShare');
    if (shareButton) {
      event.preventDefault();
      await window.ClassicMartSharing.shareProduct(shareButton);
      return;
    }

    const wishlistButton = event.target.closest('#productModalWishlist');
    if (wishlistButton) {
      await toggleWishlist(wishlistButton.dataset.wishlist, wishlistButton);
      return;
    }

    const moreReviews=event.target.closest('[data-load-more-reviews]');if(moreReviews){event.preventDefault();await loadMoreReviews(moreReviews);return;}
    const moreQuestions=event.target.closest('[data-load-more-questions]');if(moreQuestions){event.preventDefault();await loadMoreQuestions(moreQuestions);return;}

    const reviewStar = event.target.closest('[data-review-star]');
    if (reviewStar) {
      const rating = Number(reviewStar.dataset.reviewStar);
      const input = qs('#previewReviewRating', modal);
      if (input) input.value = String(rating);
      qsa('[data-review-star]', modal).forEach((button) => button.classList.toggle('active', Number(button.dataset.reviewStar) <= rating));
      return;
    }

    if (event.target.closest('[data-focus-review-form]')) {
      qs('#previewReviewForm', modal)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      qs('#previewReviewForm input', modal)?.focus();
      return;
    }

    const alert = event.target.closest('[data-product-alert]');
    if (alert) {
      await saveAlert(alert.dataset.productAlert, alert);
      return;
    }

    const related = event.target.closest('[data-product-preview]');
    if (related && modal.contains(related)) {
      event.preventDefault();
      await openProduct(related.dataset.productPreview, related.textContent.trim());
      return;
    }

    const productLink = event.target.closest('a[href^="/products/"]');
    if (productLink && !productLink.hasAttribute('download') && productLink.target !== '_blank'
      && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      const pathname = new URL(productLink.href, location.origin).pathname;
      const match = pathname.match(/^\/products\/([^/]+)$/);
      if (match) {
        event.preventDefault();
        const name = productLink.closest('article')?.querySelector('h3, h4')?.textContent.trim();
        await openProduct(decodeURIComponent(match[1]), name);
      }
    }
  });

  document.addEventListener('submit', async (event) => {
    if (event.target.matches('#previewReviewForm')) {
      event.preventDefault();
      await submitReview(event.target);
    }
    if (event.target.matches('#previewQuestionForm')) {
      event.preventDefault();
      await submitQuestion(event.target);
    }
  });

  backdrop.addEventListener('click', closeModal);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeModal();
    if (event.key !== 'Tab' || modal.hidden || modal.inert) return;
    const controls = qsa('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', modal)
      .filter(control => !control.closest('[hidden], [inert]') && control.getClientRects().length);
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
      event.preventDefault();
      first?.focus();
    }
  });

  document.addEventListener('classicmart:visual-search-results', (event) => {
    const products = (event.detail?.products || []).map(normalizeProduct);
    if (!products.length) return;
    const existing = new Map(state.products.map((product) => [product.id, product]));
    products.forEach((product) => existing.set(product.id, product));
    state.products = [...existing.values()];
  });

  window.ClassicMartProductPreview = { open: openProduct, close: closeModal, current: () => (modal && !modal.hidden ? state.productId : '') };
})();
