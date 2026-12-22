(() => {
  'use strict';

  const qs = (selector, root = document) => root.querySelector(selector);
  const qsa = (selector, root = document) => [...root.querySelectorAll(selector)];

  const PRIMARY_CATEGORY_IDS = [
    'electronics', 'fashion', 'home-living', 'beauty', 'sports-fitness',
    'automotive', 'books', 'groceries', 'baby', 'office',
  ];

  function orderedCategories() {
    const byId = new Map(categories.map((category) => [category.id, category]));
    const primary = PRIMARY_CATEGORY_IDS.map((id) => byId.get(id)).filter(Boolean);
    const extras = categories.filter((category) => !PRIMARY_CATEGORY_IDS.includes(category.id));
    return [...primary, ...extras];
  }

  function normalizeProduct(product) {
    return {
      ...product,
      images: product.images?.length ? product.images : [product.image],
      barcode: String(product.barcode || product.variants?.[0]?.barcode || ''),
      videoUrl: String(product.videoUrl || ''),
      attributes: product.attributes && typeof product.attributes === 'object' ? product.attributes : {},
      publishedAt: product.publishedAt || '',
      qualityScore: Math.max(0, Math.min(100, Number(product.qualityScore) || 0)),
      policyVersion: String(product.policyVersion || ''),
      deliveryOptions: product.deliveryOptions && typeof product.deliveryOptions === 'object' ? product.deliveryOptions : {},
      doorTrial: product.doorTrial === true,
      ratingDistribution: product.ratingDistribution && typeof product.ratingDistribution === 'object' ? product.ratingDistribution : { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      availabilityStatus: product.stock > 0 ? "In stock" : "Out of stock",
      warrantyInformation: product.attributes?.warranty || "Seller warranty terms were not provided",
      shippingInformation: Number(product.freeStandardShippingThreshold) > 0 ? `Free standard delivery on eligible orders from ${money(Number(product.freeStandardShippingThreshold), product.currency || displayCurrency)}; final delivery options are shown at checkout.` : "Delivery options and fees are shown at checkout",
      returnPolicy: Number(product.returnWindowDays) > 0 ? `${Number(product.returnWindowDays)}-day return window for eligible items; final eligibility is frozen with the order.` : "Return eligibility is shown before purchase",
      weight: product.variants?.[0]?.weightGrams
        ? `${(product.variants[0].weightGrams / 1000).toFixed(2)} kg`
        : "Not provided",
      minimumOrderQuantity: 1,
      paymentMethods: Array.isArray(product.paymentMethods) ? product.paymentMethods : [],
      reviewItems: Array.isArray(product.reviewItems) ? product.reviewItems : [],
      mediaReviews: Math.max(0, Number(product.mediaReviews) || 0),
      questions: Array.isArray(product.questions) ? product.questions : [],
      reviewPage: product.reviewPage || { count: 0, total: 0, hasMore: false, next: '' },
      questionPage: product.questionPage || { count: 0, total: 0, hasMore: false, next: '' },
      tags: [product.categoryName, product.brand].filter(Boolean),
      badgeTone: product.badge === "Deal" ? "red" : product.badge === "New Arrival" ? "teal" : "orange"
    };
  }

  function readInitialStorefront() {
    const node = document.getElementById('initialStorefrontData');
    if (!node?.textContent) return null;
    try {
      const data = JSON.parse(node.textContent);
      return data && Array.isArray(data.products) && Array.isArray(data.categories) && Array.isArray(data.brands) && data.country?.code ? data : null;
    }
    catch (error) {
      console.error('Classic Mart initial storefront payload is invalid:', error);
      return null;
    }
  }

  const serverCatalogue = readInitialStorefront();
  const initialStorefront = serverCatalogue || {};
  const authenticatedStorefront = document.body.dataset.storefrontAuthenticated === 'true';
  // A guest's wishlist and comparison live in their session; this flag only
  // says there is something to load, so other guests skip the request.
  const guestLists = () => { try { return localStorage.getItem('classic-mart:guest-lists') === '1'; } catch { return false; } };
  const markGuestLists = () => { try { localStorage.setItem('classic-mart:guest-lists', '1'); } catch { /* Storage is optional. */ } };

  let displayLocale = initialStorefront.country?.locale || "en-UG";
  let displayCurrency = initialStorefront.country?.currency || "UGX";
  let categories = Array.isArray(initialStorefront.categories) ? initialStorefront.categories : [];
  let products = (Array.isArray(initialStorefront.products) ? initialStorefront.products : []).map(normalizeProduct);
  let brands = Array.isArray(initialStorefront.brands) ? initialStorefront.brands : [];
  const state = {
    cart: window.ClassicMartCart?.asLegacyCart?.() || {},
    wishlist: [],
    recent: [],
    filteredProducts: products.slice(0, 12),
    csrfToken: authenticatedStorefront ? (qs('meta[name="csrf-token"]')?.content || '') : '',
    heroIndex: 0,
    heroTimer: null,
    lastFocused: null,
    deepLinkOpened: false,
    recentRecorded: new Set(),
    dealCountdownTimer: null,
    filterLastFocused: null,
    filterCloseTimer: null,
    modalCloseTimer: null,
    modalFocusTimer: null,
    previewOperation: 0,
  };
  const previewState = { productId: '', variantId: '', quantity: 1 };
  const reducedMarketingMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const marketingPointerWithin = new WeakSet();

  function marketingMotionAllowed(element) {
    return !document.hidden && !reducedMarketingMotion.matches &&
      !marketingPointerWithin.has(element) && !element.matches(':hover') && !element.contains(document.activeElement);
  }

  function configureCataloguePriceRange() {
    const priceRange = qs('#priceRange');
    if (!priceRange) return;
    const roundedMax = Math.ceil(Math.max(1, ...products.map(product => Number(product.price) || 0)));
    priceRange.min = '0'; priceRange.max = String(roundedMax); priceRange.value = String(roundedMax);
    if (qs('#priceOutput')) qs('#priceOutput').textContent = money(roundedMax);
  }

  function applySavedCatalogueState(payload) {
    state.wishlist = Array.isArray(payload.state?.wishlist) ? payload.state.wishlist : [];
    state.recent = Array.isArray(payload.state?.recent) ? payload.state.recent : [];
    state.csrfToken = payload.csrfToken || '';
    // Personal state must not replace every product/photo node after the SSR
    // catalogue was already rendered. Only its controls and recent row change.
    qsa('[data-wishlist]').forEach(button => {
      const wished = state.wishlist.includes(button.dataset.wishlist);
      button.classList.toggle('active', wished);
      button.setAttribute('aria-pressed', String(wished));
      button.setAttribute('aria-label', `${wished ? 'Remove from' : 'Add to'} wishlist`);
      // The heart is filled once the item is saved.
      const icon = button.querySelector('img');
      if (icon) icon.src = wishlistIcon(wished);
    });
    renderRecentlyViewed();
    document.querySelectorAll('[data-wishlist-count]').forEach(badge => { badge.textContent = String(state.wishlist.length); });
  }

  async function hydrateOnlineCatalog() {
    loadBuyAgain();
    try {
      if (serverCatalogue) {
        // The server has already read and serialized this public catalogue,
        // including a legitimately empty market. Do not download it again.
        if (authenticatedStorefront || guestLists()) {
          const response = await fetch('/api/v1/storefront/state?summary=1', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.error?.message || 'Saved shopping state could not be loaded.');
          applySavedCatalogueState(payload);
        }
        return;
      }
      const response = await fetch("/api/v1/storefront/catalogue", { credentials: "same-origin", headers: { Accept: "application/json" } });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error?.message || "Catalogue request failed");
      categories = Array.isArray(payload.categories) ? payload.categories : [];
      products = (Array.isArray(payload.products) ? payload.products : []).map(normalizeProduct);
      brands = Array.isArray(payload.brands) ? payload.brands : [];
      displayLocale = payload.country?.locale || displayLocale;
      displayCurrency = payload.country?.currency || displayCurrency;
      state.filteredProducts = products.slice(0, 12);
      configureCataloguePriceRange();
      renderCategories();
      renderBrands();
      renderHeaderCategories();
      renderTrending(state.filteredProducts);
      renderDeals();
      renderRecommended();
      renderBestSellers();
      renderBudgetPicks();
      renderFreshFinds();
      applySavedCatalogueState(payload);
      updateCartUI();
    } catch (error) {
      console.error("Classic Mart catalogue could not be loaded:", error);
      showToast(serverCatalogue ? 'Saved shopping state could not be loaded. Refresh to try again.' : 'Products could not be loaded. Refresh to try again.');
    }
  }


  function cartTransferUrl() { return '/cart'; }


  function money(value, currency = displayCurrency) {
    return new Intl.NumberFormat(displayLocale, { style: 'currency', currency }).format(value);
  }

  function deliveryTimeLabel(hours) {
    const value = Math.max(1, Number(hours) || 1);
    if (value < 24) return `${Math.ceil(value)} hour${Math.ceil(value) === 1 ? '' : 's'}`;
    const days = Math.ceil(value / 24);
    return `${days} day${days === 1 ? '' : 's'}`;
  }

  function reviewCount(value) {
    if (value >= 1000) return `${(value / 1000).toFixed(value >= 10000 ? 0 : 1)}K`;
    return String(value);
  }

  function starMarkup(rating) {
    const rounded = Math.round(rating);
    return `${'★'.repeat(rounded)}${'☆'.repeat(5 - rounded)}`;
  }

  function feedbackReviewMarkup(review) {
    return `<article class="preview-review" data-review-id="${escapeHtml(review.publicId || '')}"><div class="review-avatar">V</div><div class="review-content"><div class="review-head"><div><strong>Verified buyer</strong><small>${review.verifiedPurchase ? 'Verified purchase' : 'Published review'}</small></div><span aria-label="${Number(review.rating) || 5} out of 5 stars">${starMarkup(Number(review.rating) || 5)}</span></div><p>${escapeHtml(review.body || review.title || 'Verified purchase review.')}</p>${window.ClassicMartCommunity?.reviewMedia(review) || ''}<div class="review-meta"><span>${review.publishedAt ? new Date(review.publishedAt).toLocaleDateString() : 'Published review'}</span></div></div></article>`;
  }

  function feedbackQuestionMarkup(item) {
    if (window.ClassicMartCommunity) return window.ClassicMartCommunity.question(item);
    return `<article data-question-id="${escapeHtml(item.publicId || '')}"><strong>${escapeHtml(item.question)}</strong><p>${escapeHtml(item.answer?.body || item.answer || '')}</p></article>`;
  }

  function compactRatingMarkup(product) {
    if (!product.reviews) return '<span class="rating-star" aria-hidden="true">★</span><strong>New</strong><span>(0)</span>';
    return `<span class="rating-star" aria-hidden="true">★</span><strong>${Number(product.rating).toFixed(1)}</strong><span>(${reviewCount(product.reviews)})</span>`;
  }

  // Products shown in personal rows (like Buy Again) that are not in the home catalogue.
  const personalProducts = new Map();
  function productById(id) {
    return products.find(product => String(product.id) === String(id)) || personalProducts.get(String(id));
  }

  function variantById(product, variantId) {
    const variants = Array.isArray(product?.variants) ? product.variants : [];
    return variants.find((variant) => String(variant.id) === String(variantId)) ||
      variants.find((variant) => String(variant.id) === String(product?.variantId)) ||
      variants[0] || null;
  }

  function selectedPreviewProduct() {
    const product = productById(previewState.productId);
    if (!product) return null;
    const variant = variantById(product, previewState.variantId);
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

  function updatePreviewPurchaseSummary() {
    const product = selectedPreviewProduct();
    if (!product) return;
    const maxQuantity = Math.max(1, Math.min(20, Number(product.stock) || 1));
    previewState.quantity = Math.max(1, Math.min(maxQuantity, Number(previewState.quantity) || 1));
    const quantity = previewState.quantity;
    const discount = product.oldPrice > product.price
      ? Math.max(0, Math.round((1 - product.price / product.oldPrice) * 100))
      : 0;
    const setText = (selector, value) => { const element = qs(selector); if (element) element.textContent = value; };
    setText('#modalQuantity', String(quantity));
    setText('#previewUnitPrice', money(product.price * quantity, product.currency));
    setText('#previewOldPrice', product.oldPrice > product.price ? money(product.oldPrice * quantity, product.currency) : '');
    setText('#previewDiscount', discount ? `Save ${discount}%` : '');
    setText('#previewAvailability', Number(product.stock) > 0 ? 'In stock' : 'Out of stock');
    setText('#previewVariantTitle', product.subtitle || product.selectedVariant?.title || 'Default option');
    setText('#previewStockCount', `${product.stock} unit${Number(product.stock) === 1 ? '' : 's'} ready to order`);
    setText('#previewSku', `SKU: ${product.sku || 'Not provided'}`);
    const oldPrice = qs('#previewOldPrice');
    if (oldPrice) oldPrice.hidden = !(product.oldPrice > product.price);
    const discountElement = qs('#previewDiscount');
    if (discountElement) discountElement.hidden = !discount;
    const quantityMinus = qs('[data-modal-qty-minus]');
    const quantityPlus = qs('[data-modal-qty-plus]');
    if (quantityMinus) quantityMinus.disabled = quantity <= 1;
    if (quantityPlus) quantityPlus.disabled = product.stock <= quantity || quantity >= 20;
    const unavailable = Number(product.stock) <= 0;
    const addButton = qs('[data-modal-add-cart]');
    const buyButton = qs('[data-buy-now]');
    for (const button of [addButton, buyButton]) {
      if (!button) continue;
      button.disabled = unavailable;
      button.setAttribute('aria-disabled', String(unavailable));
    }
    const addLabel = addButton?.querySelector('[data-preview-add-label]');
    if (addLabel) addLabel.textContent = unavailable ? 'Out of stock' : 'Add to Cart';
    if (buyButton) buyButton.textContent = unavailable ? 'Out of stock' : 'Buy Now';
    const shareUrl = window.ClassicMartSharing.productUrl(product.id);
    const whatsapp = qs('.preview-whatsapp-button');
    if (whatsapp) {
      whatsapp.href = `https://wa.me/?text=${encodeURIComponent(`Hello Classic Mart, I am interested in ${quantity} × ${product.name} (${product.subtitle || 'Default'}) for ${money(product.price * quantity, product.currency)}. ${shareUrl}`)}`;
    }
  }

  function setPreviewVariant(variantId) {
    const product = productById(previewState.productId);
    const variant = variantById(product, variantId);
    if (!product || !variant) return;
    previewState.variantId = variant.id;
    const maximum = Math.max(1, Math.min(20, Number(variant.stock) || 1));
    previewState.quantity = Math.min(previewState.quantity, maximum);
    updatePreviewPurchaseSummary();
  }

  function setPreviewQuantity(quantity) {
    previewState.quantity = Number(quantity) || 1;
    updatePreviewPurchaseSummary();
  }

  function imageWithFallback(image, alt, className = '') {
    return `<img class="${className}" src="${escapeHtml(image || '/assets/product-placeholder.svg')}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async" data-fallback-src="/assets/product-placeholder.svg">`;
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  function badgeClass(product) {
    return `badge-${product.badgeTone || 'orange'}`;
  }

  function promoterAmount(product) {
    const bps = Math.max(0, Math.min(5000, Number(product?.promoterCommissionBps) || 0));
    const price = Math.max(0, Number(product?.price) || 0);
    if (!bps || !price) return '';
    return money(price * bps / 10000, product.currency || displayCurrency);
  }

  function sponsoredBadge(product) {
    const amount = promoterAmount(product);
    if (amount) {
      const disclosure = product.sponsoredDisclosure || 'Promoters may earn the displayed amount on qualifying Classic Mart purchases.';
      return `<span class="promoter-badge" title="${escapeHtml(`${disclosure} Estimated promoter earning: ${amount}.`)}">Prom ${escapeHtml(amount)}</span>`;
    }
    return product.sponsored ? `<span class="promoter-badge" title="${escapeHtml(product.sponsoredDisclosure || 'Sponsored placement')}">Sponsored</span>` : '';
  }

  document.querySelectorAll('[data-wishlist-count]').forEach(badge => { badge.textContent = String(state.wishlist.length); });

  function wishlistIcon(wished) {
    return wished
      ? '/assets/icons/heart.svg'
      : '/assets/icons/heart-regular.svg';
  }

  function categoryLabel(category = '') {
    return categories.find(item => item.id === category)?.name ||
      String(category).replaceAll('-', ' ').replace(/\b\w/g, character => character.toUpperCase());
  }

  function productCard(product) {
    const wished = state.wishlist.includes(product.id);
    return `
      <article class="product-card" data-product-preview="${product.id}" data-product-id="${product.id}" data-category="${product.category}" data-brand="${escapeHtml(product.brand)}" data-price="${product.price}" data-rating="${product.rating}">
        <div class="product-image">
          <span class="product-badge ${badgeClass(product)}">${escapeHtml(product.badge)}</span>
          ${imageWithFallback(product.image, product.name)}
          <span class="category-badge">${escapeHtml(categoryLabel(product.category))}</span>
          ${sponsoredBadge(product)}
          <button class="wishlist-button ${wished ? 'active' : ''}" data-wishlist="${product.id}" type="button" aria-pressed="${wished}" aria-label="${wished ? 'Remove from' : 'Add to'} wishlist">
            <img src="${wishlistIcon(wished)}" alt="">
          </button>
        </div>
        <div class="product-info">
          <h3><a aria-label="Open ${escapeHtml(product.name)} preview" role="button" class="product-preview-button" data-product-preview="${escapeHtml(product.id)}" href="/products/${encodeURIComponent(product.id)}?country=${encodeURIComponent(initialStorefront.country?.code || 'UG')}">${escapeHtml(product.name)}</a></h3>
          <div class="product-meta-row">
            <div class="price"><strong>${money(product.price, product.currency)}</strong></div>
            <div class="rating" aria-label="${product.reviews ? `${product.rating} out of 5 stars` : 'No reviews yet'}">${compactRatingMarkup(product)}</div>
          </div>
          <div class="card-buy-row">
            <button class="add-cart" data-add-cart="${product.id}" type="button">Add to cart</button>
            <button class="add-cart buy-now-card" data-buy-now-card="${product.id}" type="button" aria-label="Buy ${escapeHtml(product.name)} now">Buy now</button>
          </div>
        </div>
      </article>`;
  }

  function compactProductCard(product) {
    const compareAt = Number(product.oldPrice || 0);
    const livePrice = Number(product.price || 0);
    const discount = compareAt > livePrice && compareAt > 0 ? Math.max(1, Math.round((1 - livePrice / compareAt) * 100)) : 0;
    return `
      <article class="compact-product" data-product-preview="${product.id}" data-product-id="${product.id}">
        <div class="compact-image">
          <span class="deal-badge">${discount}% Off</span>
          ${imageWithFallback(product.image, product.name)}
          <span class="category-badge">${escapeHtml(categoryLabel(product.category))}</span>
          ${sponsoredBadge(product)}
        </div>
        <h3><a aria-label="Open ${escapeHtml(product.name)} preview" role="button" class="product-preview-button" data-product-preview="${escapeHtml(product.id)}" href="/products/${encodeURIComponent(product.id)}?country=${encodeURIComponent(initialStorefront.country?.code || 'UG')}">${escapeHtml(product.name)}</a></h3>
        <div class="product-meta-row">
          <div class="price"><strong>${money(product.price, product.currency)}</strong></div>
          <div class="rating" aria-label="${product.reviews ? `${product.rating} out of 5 stars` : 'No reviews yet'}">${compactRatingMarkup(product)}</div>
        </div>
        <div class="sold">Sold: ${product.sold}</div>
        <div class="card-buy-row">
          <button class="compact-add" data-add-cart="${product.id}" type="button">Add to cart</button>
          <button class="compact-add buy-now-card" data-buy-now-card="${product.id}" type="button" aria-label="Buy ${escapeHtml(product.name)} now">Buy now</button>
        </div>
      </article>`;
  }

  function recommendCard(product) {
    return `
      <article class="recommend-card" data-product-preview="${product.id}">
        <div class="recommend-image">${imageWithFallback(product.image, product.name)}<span class="category-badge">${escapeHtml(categoryLabel(product.category))}</span>${sponsoredBadge(product)}</div>
        <div><h3><a aria-label="Open ${escapeHtml(product.name)} preview" role="button" class="product-preview-button" data-product-preview="${escapeHtml(product.id)}" href="/products/${encodeURIComponent(product.id)}?country=${encodeURIComponent(initialStorefront.country?.code || 'UG')}">${escapeHtml(product.name)}</a></h3><div class="product-meta-row"><div class="price"><strong>${money(product.price, product.currency)}</strong></div><div class="rating" aria-label="${product.reviews ? `${product.rating} out of 5 stars` : 'No reviews yet'}">${compactRatingMarkup(product)}</div></div></div>
      </article>`;
  }

  function miniProductCard(product, index) {
    return `
      <article class="mini-product-card ${index >= 3 ? 'mobile-extra-card' : ''}" data-product-preview="${product.id}">
        <div class="mini-product-image">
          ${imageWithFallback(product.image, product.name)}
          <span class="category-badge">${escapeHtml(categoryLabel(product.category))}</span>
          ${sponsoredBadge(product)}
        </div>
        <h3><a aria-label="Open ${escapeHtml(product.name)} preview" role="button" class="product-preview-button" data-product-preview="${escapeHtml(product.id)}" href="/products/${encodeURIComponent(product.id)}?country=${encodeURIComponent(initialStorefront.country?.code || 'UG')}">${escapeHtml(product.name)}</a></h3>
        <div class="mini-card-footer"><strong>${money(product.price, product.currency)}</strong><span>${product.reviews ? `${product.rating.toFixed(1)} ★` : 'New'}</span></div>
      </article>`;
  }

  function renderCategories() {
    const target = qs('#categoryRow');
    if (!target) return;
    const ordered = orderedCategories();
    const visibleCategories = ordered;
    target.innerHTML = visibleCategories.map((category, index) => `
      <button class="category-card ${index >= PRIMARY_CATEGORY_IDS.length ? 'category-extra' : ''}" data-category-jump="${escapeHtml(category.id)}" type="button">
        <span class="category-image">${imageWithFallback(category.image, category.name)}</span>
        <span>${escapeHtml(category.name)}</span>
      </button>`).join('');
    const more = qs('[data-category-more]');
    if (more) {
      const hasExtraCategories = ordered.length > PRIMARY_CATEGORY_IDS.length;
      more.hidden = !hasExtraCategories;
      const label = more.querySelector('[data-category-more-label]');
      if (label) label.textContent = 'More';
    }
  }

  function approvedBrandMark(name) {
    const brand = String(name || '').trim();
    const key = brand.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const known = {
      samsung: ['brand-samsung', 'SAMSUNG'],
      sony: ['brand-sony', 'SONY'],
      nike: ['brand-nike', 'NIKE'],
      adidas: ['brand-adidas', 'adidas'],
      philips: ['brand-philips', 'PHILIPS'],
      levis: ['brand-levis', "LEVI'S"],
      canon: ['brand-canon', 'Canon'],
    };
    if (key === 'apple') return '<img alt="Apple" src="/assets/icons/apple.svg">';
    const mark = known[key];
    if (mark) return `<span class="${mark[0]}">${escapeHtml(mark[1])}</span>`;
    return `<span class="brand-wordmark">${escapeHtml(brand)}</span>`;
  }

  function renderBrands() {
    const target = qs('#brandRow');
    if (!target) return;
    const liveBrands = brands.length
      ? brands.map((brand) => typeof brand === 'string' ? brand : brand.name)
      : [...new Set(products.map((product) => product.brand).filter(Boolean))];
    target.innerHTML = liveBrands.filter(Boolean).map((brand) => `
      <button class="brand-card" data-brand="${escapeHtml(brand)}" type="button">
        ${approvedBrandMark(brand)}
      </button>`).join('');
  }

  function categoryIcon(categoryId) {
    const icons = {
      electronics: 'mobile-screen-button.svg',
      fashion: 'shirt.svg',
      'home-living': 'house.svg',
      beauty: 'wand-magic-sparkles.svg',
      'sports-fitness': 'football.svg',
      automotive: 'car.svg',
      books: 'book.svg',
      groceries: 'basket-shopping.svg',
      baby: 'gift.svg',
      office: 'box.svg',
      'phones-tablets': 'mobile-screen-button.svg',
      computers: 'mobile-screen-button.svg',
      'tv-audio': 'youtube.svg',
      gaming: 'puzzle-piece.svg',
      shoes: 'shirt.svg',
      'bags-accessories': 'gift.svg',
      'jewelry-watches': 'tags.svg',
      'personal-care': 'wand-magic-sparkles.svg',
      'health-wellness': 'circle-check.svg',
      'kitchen-appliances': 'house.svg',
      'furniture-decor': 'house.svg',
      toys: 'puzzle-piece.svg',
      'kids-fashion': 'shirt.svg',
      'school-supplies': 'book.svg',
      'tools-home-improvement': 'box.svg',
      'garden-outdoor': 'house.svg',
      pets: 'paw.svg',
      'travel-luggage': 'gift.svg',
      'gifts-crafts': 'gift.svg',
      'business-industrial': 'box.svg',
    };
    return icons[categoryId] || 'tags.svg';
  }

  function renderHeaderCategories() {
    const target = qs('#searchCategory');
    if (target) {
      const current = target.value;
      target.innerHTML = '<option value="all">All Categories</option>' +
        categories.map(category => `<option value="${escapeHtml(category.id)}">${escapeHtml(category.name)}</option>`).join('');
      target.value = categories.some(category => category.id === current) ? current : 'all';
    }

    const badge = qs('#categoryCountBadge');
    if (badge) badge.textContent = String(categories.length);

    const panel = qs('#categoryPanel[data-dynamic-categories]');
    if (panel && categories.length) {
      const viewAll = panel.querySelector('.view-all')?.outerHTML || '<a class="view-all" href="/categories"><img alt="" aria-hidden="true" src="/assets/icons/table-cells-large.svg"><span>View All Categories</span><img alt="" aria-hidden="true" src="/assets/icons/chevron-right.svg"></a>';
      const primaryCategories = orderedCategories().slice(0, PRIMARY_CATEGORY_IDS.length);
      panel.innerHTML = primaryCategories.map(category => `<button data-category="${escapeHtml(category.id)}" type="button"><img alt="" aria-hidden="true" src="/assets/icons/${categoryIcon(category.id)}"><span>${escapeHtml(category.name)}</span></button>`).join('') + viewAll;
    }

    const filterCategories = qs('#homepageFilterCategories');
    if (filterCategories && categories.length) {
      const selected = new FormData(qs('#filterForm')).get('filterCategory') || 'all';
      filterCategories.innerHTML = '<legend>Category</legend>' +
        [`<label><input name="filterCategory" type="radio" value="all" ${selected === 'all' ? 'checked' : ''}/> All categories</label>`,
          ...categories.map(category => `<label><input name="filterCategory" type="radio" value="${escapeHtml(category.id)}" ${selected === category.id ? 'checked' : ''}/> ${escapeHtml(category.name)}</label>`)]
          .join('');
    }
  }

  function renderTrending(list = products.slice(0, 12)) {
    const target = qs('#trendingGrid');
    if (!target) return;
    target.innerHTML = list.length
      ? list.map(productCard).join('')
      : '<div class="product-search-empty"><strong>No matching products</strong><span>Try another product name, brand, or category.</span></div>';
  }

  function updateDailyDealCountdown() {
    const hours = qs('#dealHours');
    const minutes = qs('#dealMinutes');
    const seconds = qs('#dealSeconds');
    if (!hours || !minutes || !seconds) return;
    const now = new Date();
    const end = new Date(now);
    end.setHours(24, 0, 0, 0);
    const remaining = Math.max(0, end.getTime() - now.getTime());
    const totalSeconds = Math.floor(remaining / 1000);
    hours.textContent = String(Math.floor(totalSeconds / 3600)).padStart(2, '0');
    minutes.textContent = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0');
    seconds.textContent = String(totalSeconds % 60).padStart(2, '0');
  }

  function startDailyDealCountdown() {
    updateDailyDealCountdown();
    if (state.dealCountdownTimer) clearInterval(state.dealCountdownTimer);
    state.dealCountdownTimer = setInterval(updateDailyDealCountdown, 1000);
  }

  function renderDeals() {
    const target = qs('#dealGrid');
    if (!target) return;
    const dealProducts = products
      .filter((product) => Number(product.oldPrice || 0) > Number(product.price || 0))
      .sort((a, b) => ((Number(b.oldPrice) - Number(b.price)) / Number(b.oldPrice)) - ((Number(a.oldPrice) - Number(a.price)) / Number(a.oldPrice)))
      .slice(0, 12);
    target.innerHTML = dealProducts.length
      ? dealProducts.map(compactProductCard).join('')
      : '<div class="product-search-empty"><strong>No live deals right now</strong><span>New discounted products will appear here automatically.</span></div>';
  }

  function renderRecommended() {
    const target = qs('#recommendGrid');
    if (!target) return;
    const recommended = products.slice().sort((a, b) => b.rating - a.rating || b.reviews - a.reviews).slice(0, 12);
    target.innerHTML = recommended.map(recommendCard).join('');
  }


  function renderBestSellers() {
    const target = qs('#bestSellerGrid');
    if (!target) return;
    const bestSellers = products.slice().sort((a, b) => b.sold - a.sold || b.reviews - a.reviews).slice(0, 12);
    target.innerHTML = bestSellers.map(productCard).join('');
  }

  function renderBudgetPicks() {
    const target = qs('#budgetGrid');
    if (!target) return;
    const budgetProducts = products.filter(product => Number(product.stock || 0) > 0).slice().sort((a, b) => a.price - b.price || b.rating - a.rating);
    target.innerHTML = budgetProducts.slice(0, 12).map(productCard).join('');
  }

  function renderFreshFinds() {
    const target = qs('#freshFindsGrid');
    if (!target) return;
    const freshProducts = products.slice().sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt)).slice(0, 6);
    target.innerHTML = freshProducts.map(miniProductCard).join('');
  }

  function renderRecentlyViewed() {
    const section = qs('#recentlyViewedSection');
    const target = qs('#recentGrid');
    if (!section || !target) return;
    const recentProducts = state.recent
      .map(id => productById(id))
      .filter(Boolean)
      .slice(0, 12);
    section.hidden = recentProducts.length === 0;
    target.innerHTML = recentProducts.map(productCard).join('');
  }

  function showToast(message, options) {
    window.ClassicMartFlash.show(message, options);
  }

  async function loadBuyAgain() {
    const section = qs('#buyAgainSection');
    const target = qs('#buyAgainGrid');
    if (!section || !target || !authenticatedStorefront) return;
    try {
      const response = await fetch('/api/v1/account/buy-again?limit=12', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (!response.ok) return;
      const payload = await response.json();
      const cards = [];
      for (const item of Array.isArray(payload.items) ? payload.items : []) {
        if (!item?.product?.id || cards.some(card => card.id === item.product.id)) continue;
        const product = normalizeProduct(item.product);
        personalProducts.set(String(product.id), product);
        cards.push(product);
      }
      section.hidden = cards.length === 0;
      target.innerHTML = cards.map(productCard).join('');
    } catch {
      // Buy Again is a shortcut; the rest of the page works without it.
    }
  }

  async function buyLastOrderAgain(button) {
    button.disabled = true;
    try {
      let token = state.csrfToken;
      if (!token) token = (await fetch('/api/v1/cart', { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(response => response.json())).csrfToken;
      const response = await fetch('/api/v1/account/buy-again/last-order', {
        method: 'POST', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': token || '' },
        body: '{}',
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error?.message || 'Your last order could not be added.');
      showToast(payload.message || 'Added to your cart.', { type: payload.count ? 'success' : 'error' });
      if (payload.count) window.setTimeout(() => window.location.assign('/cart'), 900);
    } catch (error) {
      showToast(error.message || 'Your last order could not be added.', { type: 'error' });
    } finally {
      button.disabled = false;
    }
  }

  async function addToCart(id, quantity = 1, variantId = '', source = null) {
    const baseProduct = productById(id);
    if (!baseProduct || !window.ClassicMartCart) return null;
    const selectedVariant = variantById(baseProduct, variantId);
    const product = selectedVariant ? {
      ...baseProduct,
      variantId: selectedVariant.id,
      subtitle: selectedVariant.title || baseProduct.subtitle,
      price: Number(selectedVariant.price ?? baseProduct.price) || 0,
      oldPrice: Number(selectedVariant.oldPrice ?? selectedVariant.price ?? baseProduct.oldPrice ?? baseProduct.price) || 0,
      currency: selectedVariant.currency || baseProduct.currency,
      stock: Math.max(0, Number(selectedVariant.stock ?? baseProduct.stock) || 0),
      sku: selectedVariant.sku || baseProduct.sku,
    } : baseProduct;
    const requestedQuantity = Math.max(1, Math.min(99, Number(quantity) || 1));
    if (Number(product.stock) <= 0) {
      showToast('This option is out of stock.');
      return null;
    }
    if (requestedQuantity > Number(product.stock)) {
      showToast(`Only ${product.stock} item(s) are available.`);
      return null;
    }
    try {
      const savedItems = await window.ClassicMartCart.add(product, requestedQuantity, { source });
      state.cart = window.ClassicMartCart.asLegacyCart();
      updateCartUI();
      showToast(`${requestedQuantity} × ${product.name}${selectedVariant?.title && selectedVariant.title !== 'Default' ? ` (${selectedVariant.title})` : ''} added to your cart`);
      return savedItems;
    } catch (error) {
      showToast(error.message || 'Item could not be added to your cart.', { type: 'error' });
      return null;
    }
  }

  async function updateCartQuantity(id, nextQuantity) {
    if (!window.ClassicMartCart) return;
    try {
      await window.ClassicMartCart.setQuantity(id, nextQuantity);
      state.cart = window.ClassicMartCart.asLegacyCart();
      updateCartUI();
    } catch (error) { showToast(error.message || 'Cart could not be updated.', { type: 'error' }); }
  }

  async function removeFromCart(id) {
    const product = productById(id);
    if (!window.ClassicMartCart) return;
    try {
      await window.ClassicMartCart.remove(id);
      state.cart = window.ClassicMartCart.asLegacyCart();
      updateCartUI();
      showToast(product ? `${product.name} removed` : 'Item removed');
    } catch (error) { showToast(error.message || 'Item could not be removed.', { type: 'error' }); }
  }

  function cartEntries() {
    return Object.entries(state.cart)
      .map(([id, quantity]) => ({ product: productById(id), quantity: Number(quantity) }))
      .filter(entry => entry.product && entry.quantity > 0);
  }

  function updateCartUI() {
    const totalItems = window.ClassicMartCart
      ? window.ClassicMartCart.count()
      : cartEntries().reduce((sum, entry) => sum + entry.quantity, 0);
    const cartCount = qs('#cartCount');
    if (cartCount) cartCount.textContent = totalItems;
    window.ClassicMartCart?.decorateLinks();
  }

  window.addEventListener('classicmart:cartchange', () => {
    state.cart = window.ClassicMartCart?.asLegacyCart() || {};
    updateCartUI();
  });

  function closeCart() {
    const drawer = qs('#cartDrawer');
    const backdrop = qs('#drawerBackdrop');
    if (!drawer) return;
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
    backdrop?.classList.remove('show');
    if (backdrop) setTimeout(() => { backdrop.hidden = true; }, 250);
    document.body.classList.remove('no-scroll');
  }

  async function toggleWishlist(id, source = null) {
    const token = state.csrfToken || window.ClassicMartCart?.getCsrfToken?.() || '';
    if (!token) {
      location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
      return;
    }
    const productId = String(id);
    const product = productById(productId);
    const index = state.wishlist.indexOf(productId);
    const response = await fetch(`/api/v1/storefront/wishlist/${encodeURIComponent(productId)}`, {
      method: index >= 0 ? 'DELETE' : 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'x-csrf-token': token
      }
    });
    if (response.status === 401) {
      location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
      return;
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      showToast(payload.error?.message || 'Wishlist could not be updated.');
      return;
    }
    if (index < 0 && source) window.ClassicMartCart?.flyToWishlist?.(source);
    if (!authenticatedStorefront) markGuestLists();
    state.wishlist = payload.wishlist || [];
    showToast(index >= 0 ? `${product?.name || 'Product'} removed from wishlist` : `${product?.name || 'Product'} saved to wishlist`);
    document.querySelectorAll('[data-wishlist-count]').forEach(badge => { badge.textContent = String(state.wishlist.length); });
    renderTrending(state.filteredProducts);
    renderBestSellers();
    renderBudgetPicks();
  }

  async function openProductModal(id, initialProduct) {
    const operation = ++state.previewOperation;
    const returnFocus = qs('#productModal.open') ? state.lastFocused : document.activeElement;
    let product = productById(id);
    if (!product) return;
    // Show the existing preview immediately, with no previous purchase controls
    // while current price, stock and publication are being checked.
    previewState.productId = '';
    previewState.variantId = '';
    if (initialProduct) {
      product = normalizeProduct(initialProduct);
    } else {
      const currentModal = qs('#productModal');
      window.ClassicMartProductPreviewData.showPending(qs('#productModalContent'), product.name, { productId: id, image: product.image, category: product.categoryName });
      for (const button of [qs('#productModalShare'), qs('#productModalWishlist')]) if (button) button.disabled = true;
      window.ClassicMartSharing.closeFallback();
      openModal('productModal', returnFocus);
      try {
        const detail = await window.ClassicMartProductPreviewData.load(id);
        if (operation !== state.previewOperation) return;
        product = normalizeProduct(detail);
      } catch (error) {
        if (operation !== state.previewOperation) return;
        if (currentModal && !currentModal.hidden && !currentModal.inert) closeAllModals();
        showToast(error.message || 'Product preview could not be opened.', { type: 'error' });
        return;
      }
    }
    if (operation !== state.previewOperation) return;
    const productIndex = products.findIndex(item => String(item.id) === String(product.id));
    if (productIndex >= 0) products[productIndex] = product;
    const wished = state.wishlist.includes(product.id);
    const initialVariant = variantById(product, product.variantId);
    previewState.productId = product.id;
    previewState.variantId = initialVariant?.id || '';
    previewState.quantity = 1;
    const lowData = document.documentElement.dataset.lowData === 'true' || navigator.connection?.saveData === true;
    const images = (product.images || [product.image]).slice(0, lowData ? 1 : 5);
    const discount = Math.max(0, Math.round((1 - product.price / product.oldPrice) * 100));
    const reviewItems = (product.reviewItems || []).slice(0, 4);
    if (state.csrfToken && !state.recentRecorded?.has(product.id)) {
      state.recentRecorded ||= new Set();
      state.recentRecorded.add(product.id);
      state.recent = [product.id, ...state.recent.filter(id => id !== product.id)].slice(0, 50);
      renderRecentlyViewed();
      fetch(`/api/v1/storefront/recent/${encodeURIComponent(product.id)}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json', 'x-csrf-token': state.csrfToken }
      }).catch(() => {});
    }
    const dimensions = product.dimensions
      ? `${product.dimensions.width || '—'} × ${product.dimensions.height || '—'} × ${product.dimensions.depth || '—'} cm`
      : 'See packaging details';
    const shareUrl = window.ClassicMartSharing.productUrl(product.id);
    const whatsappText = `Hello Classic Mart, I am interested in ${product.name} (${money(product.price, product.currency)}). ${shareUrl}`;
    const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(whatsappText)}`;
    const topShare = qs('#productModalShare');
    const topWishlist = qs('#productModalWishlist');
    if (topShare) {
      topShare.disabled = false;
      topShare.dataset.shareProduct = product.id;
      topShare.dataset.shareTitle = product.name;
    }
    window.ClassicMartSharing.closeFallback();
    if (topWishlist) {
      topWishlist.disabled = false;
      topWishlist.dataset.wishlist = product.id;
      topWishlist.classList.toggle('active', wished);
      topWishlist.setAttribute('aria-pressed', String(wished));
      const icon = topWishlist.querySelector('img');
      if (icon) icon.src = wishlistIcon(wished);
    }

    const reviewMarkup = reviewItems.length ? reviewItems.map(feedbackReviewMarkup).join('') : '<p class="empty-preview-copy">Customer feedback will appear here after verified purchases.</p>';

    const ratingTotal = Math.max(0, Number(product.reviews) || 0);
    const ratingRows = [5, 4, 3, 2, 1].map((stars) => {
      const count = Math.max(0, Number(product.ratingDistribution?.[stars] ?? product.ratingDistribution?.[String(stars)]) || 0);
      const value = ratingTotal ? Math.round((count / ratingTotal) * 100) : 0;
      return `<div class="rating-breakdown-row"><span>${stars} ★</span><i><b style="width:${value}%"></b></i><small>${count}</small></div>`;
    }).join('');

    const tagMarkup = (product.tags || [product.category, 'quality checked', 'buyer protected']).slice(0, 4)
      .map(tag => `<span>${escapeHtml(String(tag).replaceAll('-', ' '))}</span>`).join('');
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


    const relatedProducts = products
      .filter(item => item.id !== product.id)
      .sort((a, b) => {
        const categoryDifference = Number(b.category === product.category) - Number(a.category === product.category);
        if (categoryDifference) return categoryDifference;
        const brandDifference = Number(b.brand === product.brand) - Number(a.brand === product.brand);
        if (brandDifference) return brandDifference;
        return b.rating - a.rating || b.sold - a.sold;
      })
      .slice(0, 5);

    const relatedMarkup = relatedProducts.map(item => `
      <article class="preview-related-card" data-product-preview="${item.id}">
        <div class="preview-related-image">${imageWithFallback(item.image, item.name)}</div>
        <div class="preview-related-copy">
          <h4><button aria-label="Open ${escapeHtml(item.name)} preview" class="product-preview-button" data-product-preview="${escapeHtml(item.id)}" type="button">${escapeHtml(item.name)}</button></h4>
          <div class="preview-related-commerce"><strong>${money(item.price, item.currency)}</strong><span>${item.reviews ? `${item.rating.toFixed(1)} ★ (${reviewCount(item.reviews)})` : 'New'}</span></div>
          <button type="button" data-add-cart="${item.id}">Add to cart</button>
        </div>
      </article>`).join('');

    qs('#productModalContent').innerHTML = `
      <div class="product-preview">
        <nav class="preview-breadcrumb" aria-label="Breadcrumb"><a href="/">Home</a><b>›</b><a href="/products?category=${encodeURIComponent(product.category)}">${escapeHtml(categoryLabel(product.category))}</a><b>›</b><strong>${escapeHtml(product.name)}</strong></nav>

        <div class="product-preview-main">
          <div class="product-gallery">
            <div class="gallery-main"><img id="previewMainImage" src="${images[0]}" alt="${escapeHtml(product.name)}" referrerpolicy="no-referrer"></div>
            <div class="gallery-thumbnails" aria-label="Product images">
              ${images.map((image, imageIndex) => `<button class="gallery-thumb ${imageIndex === 0 ? 'active' : ''}" data-gallery-thumb="${image}" type="button" aria-label="View image ${imageIndex + 1}"><img src="${image}" alt="${escapeHtml(product.name)} view ${imageIndex + 1}" loading="lazy" referrerpolicy="no-referrer"></button>`).join('')}
            </div>
          </div>

          <div class="product-modal-copy">
            <div class="preview-badges"><span class="product-badge ${badgeClass(product)}">${escapeHtml(product.badge)}</span><span class="verified-badge"><img src="/assets/icons/circle-check.svg" alt=""> Verified listing</span></div>
            <h2 id="productModalTitle">${escapeHtml(product.name)}</h2>
            <div class="preview-title-meta"><a href="/products?brand=${encodeURIComponent(product.brandSlug || product.brand)}">${escapeHtml(product.brand)}</a><span>${product.reviews ? `${Number(product.rating || 0).toFixed(1)} ★ · ${reviewCount(product.reviews)} reviews` : 'New · no verified reviews yet'}</span><span>${reviewCount(product.sold || 0)} sold</span></div>

            <div class="preview-price-row"><strong id="previewUnitPrice">${money(product.price, product.currency)}</strong><del id="previewOldPrice" ${product.oldPrice > product.price ? '' : 'hidden'}>${product.oldPrice > product.price ? money(product.oldPrice, product.currency) : ''}</del><span id="previewDiscount" ${discount ? '' : 'hidden'}>${discount ? `Save ${discount}%` : ''}</span></div>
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
              <button class="button button-primary preview-cart-button" data-modal-add-cart="${product.id}" type="button"><img src="/assets/icons/cart-plus.svg" alt=""><span data-preview-add-label>Add to Cart</span></button>
              <button class="buy-now-button" data-buy-now="${product.id}" type="button">Buy Now</button>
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
                <div><dt>Seller verification</dt><dd>${escapeHtml(sellerVerifiedLabel)}</dd></div>${product.seller?.trust ? `<div><dt>Seller trust</dt><dd>${product.seller.trust.score === null || product.seller.trust.score === undefined ? 'New seller' : `${escapeHtml(product.seller.trust.score)} of 100 · ${escapeHtml(product.seller.trust.label || '')}`}</dd></div>` : ''}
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
            <div class="seller-logo">${escapeHtml(product.seller.name.charAt(0).toUpperCase())}</div><div><span>Sold by</span><h3>${escapeHtml(product.seller.name)}</h3><p>${escapeHtml(product.seller.description || 'Verified Classic Mart marketplace seller.')}</p><div><b>${escapeHtml(product.seller.country)}</b><b>${product.stock} available</b><b>Verified seller</b></div>${window.ClassicMartCommunity?.sellerTrust(product.seller.trust) || ''}<div class="seller-panel-links"><a href="/sellers/${encodeURIComponent(product.seller.slug)}">Seller profile</a><a href="/products?seller=${encodeURIComponent(product.seller.slug)}">Seller products</a></div></div>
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
              ${[1,2,3,4,5].map(star => `<button type="button" data-review-star="${star}" aria-label="${star} star${star > 1 ? 's' : ''}">★</button>`).join('')}
              <input type="hidden" id="previewReviewRating" name="rating" value="0">
            </div>
            <div class="review-form-grid"><label>Review title<input name="title" type="text" required maxlength="160" placeholder="Summarise your experience"></label></div>
            <label>Your review<textarea name="review" rows="4" required placeholder="What did you like? How was the quality, value and delivery?"></textarea></label>
            <label class="review-media-field">Add photos or a short video <small>Up to 4 photos and 1 video of up to 60 seconds. Shown after the review is checked.</small><input name="media" type="file" multiple accept="image/jpeg,image/png,image/webp,image/avif,video/mp4,video/quicktime,video/webm"></label>
            <div class="review-form-actions"><button class="button button-primary" type="submit">Submit review</button></div>
          </form>
        </section>

        <section class="preview-panel preview-community-panel" aria-labelledby="previewQuestionsTitle" data-community-product="${escapeHtml(product.id)}">
          <div class="preview-panel-heading"><span>Questions &amp; alerts</span><h3 id="previewQuestionsTitle">Ask people who bought it</h3></div>
          <div class="preview-question-list">${(product.questions || []).length ? product.questions.map(feedbackQuestionMarkup).join('') : '<p class="empty-preview-copy">No answers yet. Ask, and people who bought it will be asked to help.</p>'}</div>${product.questionPage?.hasMore ? `<button class="outline-button" type="button" data-load-more-questions>Load more questions</button>` : ``}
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
    qs('#productModalContent').scrollTop = 0;
    Promise.allSettled([
      fetch(`/api/v1/ai/products/${encodeURIComponent(product.id)}/similar`, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(async response => response.ok ? response.json() : null),
      fetch(`/api/v1/ai/products/${encodeURIComponent(product.id)}/review-summary`, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(async response => response.ok ? response.json() : null)
    ]).then(([similarResult, reviewResult]) => {
      if (operation !== state.previewOperation) return;
      const similar = similarResult.status === 'fulfilled' ? (similarResult.value?.products || []) : [];
      const grid = qs('#previewRelatedGrid');
      if (grid && similar.length) grid.innerHTML = similar.slice(0, 5).map(item => `
        <article class="preview-related-card" data-product-preview="${escapeHtml(item.id)}">
          <div class="preview-related-image">${imageWithFallback(item.image, item.name)}</div>
          <div class="preview-related-copy"><h4><button aria-label="Open ${escapeHtml(item.name)} preview" class="product-preview-button" data-product-preview="${escapeHtml(item.id)}" type="button">${escapeHtml(item.name)}</button></h4><div class="preview-related-commerce"><strong>${money(item.price, item.currency)}</strong><span>${Number(item.reviews || 0) ? `${Number(item.rating || 0).toFixed(1)} ★ (${reviewCount(item.reviews)})` : 'New'}</span></div><button type="button" data-add-cart="${escapeHtml(item.id)}">Add to cart</button></div>
        </article>`).join('');
      const summary = reviewResult.status === 'fulfilled' ? reviewResult.value?.summary : null;
      const summaryBox = qs('#previewAiSummary');
      if (summaryBox && summary?.reviewCount > 0) summaryBox.innerHTML = `<strong>Classic AI review summary</strong><p>${escapeHtml(summary.summary || '')}</p><small>Based on ${Number(summary.reviewCount) || 0} verified-purchase reviews. AI-generated summary; check individual reviews for context.</small>`;
    }).catch(() => {});

    qs('[data-load-more-reviews]')?.addEventListener('click', async event => {
      const button=event.currentTarget;if(!product.reviewPage?.hasMore||!product.reviewPage.next)return;button.disabled=true;
      try{const response=await fetch(`/api/v1/reviews/product/${encodeURIComponent(product.id)}?limit=20&after=${encodeURIComponent(product.reviewPage.next)}`,{credentials:'same-origin',headers:{Accept:'application/json'}});const payload=await response.json().catch(()=>({}));if(!response.ok)throw new Error(payload.error?.message||'Reviews could not be loaded.');const list=qs('.preview-review-list');const seen=new Set((product.reviewItems||[]).map(row=>String(row.publicId||'')));for(const row of payload.reviews||[]){if(!seen.has(String(row.publicId||''))){product.reviewItems.push(row);seen.add(String(row.publicId||''));if(list)list.insertAdjacentHTML('beforeend',feedbackReviewMarkup(row));}}product.reviewPage=payload.page||{hasMore:false,next:''};if(!product.reviewPage.hasMore)button.remove();else button.disabled=false;}catch(error){button.disabled=false;showToast(error.message||'Reviews could not be loaded.');}
    });
    qs('[data-load-more-questions]')?.addEventListener('click', async event => {
      const button=event.currentTarget;if(!product.questionPage?.hasMore||!product.questionPage.next)return;button.disabled=true;
      try{const response=await fetch(`/api/v1/storefront/products/${encodeURIComponent(product.id)}/questions?limit=20&after=${encodeURIComponent(product.questionPage.next)}`,{credentials:'same-origin',headers:{Accept:'application/json'}});const payload=await response.json().catch(()=>({}));if(!response.ok)throw new Error(payload.error?.message||'Questions could not be loaded.');const list=qs('.preview-question-list');const seen=new Set((product.questions||[]).map(row=>String(row.publicId||'')));for(const row of payload.questions||[]){if(!seen.has(String(row.publicId||''))){product.questions.push(row);seen.add(String(row.publicId||''));if(list)list.insertAdjacentHTML('beforeend',feedbackQuestionMarkup(row));}}product.questionPage=payload.page||{hasMore:false,next:''};if(!product.questionPage.hasMore)button.remove();else button.disabled=false;}catch(error){button.disabled=false;showToast(error.message||'Questions could not be loaded.');}
    });

    qs('#previewReviewForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      const rating = Number(qs('#previewReviewRating')?.value || 0);
      if (!rating) {
        showToast('Please choose a star rating');
        qs('[data-review-star]')?.focus();
        return;
      }
      if (!state.csrfToken) {
        location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
        return;
      }
      const form = new FormData(event.currentTarget);
      const reviewFiles = event.currentTarget.querySelector('input[name="media"]')?.files;
      const response = await fetch('/api/v1/reviews', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', Accept: 'application/json', 'x-csrf-token': state.csrfToken },
        body: JSON.stringify({ productId: product.id, rating, title: form.get('title'), body: form.get('review') })
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 401) { location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`; return; }
      if (!response.ok) { showToast(payload.error?.message || 'Review could not be submitted.'); return; }
      // Photos and a short video go with the review, checked before publishing.
      const files = event.currentTarget?.querySelector?.('input[name="media"]')?.files || reviewFiles;
      if (files?.length && payload.review?.publicId && window.ClassicMartCommunity) {
        showToast('Adding your photos and video…');
        await window.ClassicMartCommunity.uploadReviewFiles(payload.review.publicId, files, state.csrfToken);
      }
      showToast('Review submitted for moderation.');
      await openProductModal(product.id);
    });
    qs('#previewQuestionForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      if (!state.csrfToken) { location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`; return; }
      const question = String(new FormData(event.currentTarget).get('question') || '').trim();
      const response = await fetch(`/api/v1/storefront/products/${encodeURIComponent(product.id)}/questions`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', Accept: 'application/json', 'x-csrf-token': state.csrfToken },
        body: JSON.stringify({ question })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) { showToast(payload.error?.message || 'Question could not be submitted.'); return; }
      event.currentTarget.reset();
      showToast('Question sent. The seller and people who bought it will be asked.');
    });
    qsa('[data-product-alert]', qs('#productModalContent')).forEach(button => button.addEventListener('click', async () => {
      // Guests can follow a product by email too; signed-in shoppers keep their account alerts.
      if (window.ClassicMartAlerts) { const message = await window.ClassicMartAlerts.follow(product.id, button.dataset.productAlert, { opener: button, name: product.name }); if (message) showToast(message); return; }
      if (!state.csrfToken) { location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`; return; }
      const response = await fetch(`/api/v1/storefront/alerts/${encodeURIComponent(product.id)}`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', Accept: 'application/json', 'x-csrf-token': state.csrfToken },
        body: JSON.stringify({ type: button.dataset.productAlert })
      });
      const payload = await response.json().catch(() => ({}));
      showToast(response.ok ? 'Product alert saved.' : (payload.error?.message || 'Alert could not be saved.'));
    }));
    updatePreviewPurchaseSummary();
    if (initialProduct) openModal('productModal', returnFocus);
    window.ClassicMartProductPreviewData.focusReady(qs('#productModal'));
  }

  function openModal(id, returnFocus = document.activeElement) {
    const productPreview = id === 'productModal';
    if (!productPreview) state.previewOperation += 1;
    closeCart();
    closeFilter();
    const modal = qs(`#${id}`);
    const backdrop = qs('#modalBackdrop');
    if (!modal || !backdrop) return;
    clearTimeout(state.modalCloseTimer);
    clearTimeout(state.modalFocusTimer);
    state.lastFocused = returnFocus;
    qsa('.modal:not([hidden])').forEach(item => {
      if (item === modal) return;
      item.classList.remove('open');
      item.hidden = true;
      item.inert = true;
    });
    modal.hidden = false;
    modal.inert = false;
    backdrop.hidden = false;
    if (productPreview) {
      backdrop.classList.add('show');
      modal.classList.add('open');
    }
    window.ClassicMartDialogIsolation.activate(modal, [backdrop]);
    document.body.classList.add('no-scroll');
    if (productPreview) return;
    requestAnimationFrame(() => {
      if (modal.inert) return;
      backdrop.classList.add('show');
      modal.classList.add('open');
    });
    state.modalFocusTimer = setTimeout(() => {
      if (!modal.hidden && !modal.inert) modal.querySelector('input, select, textarea, button')?.focus({ preventScroll: true });
    }, 100);
  }

  function closeAllModals() {
    state.previewOperation += 1;
    const backdrop = qs('#modalBackdrop');
    const openModal = qs('.modal:not([hidden]):not([inert])');
    if (!openModal) return;
    openModal.classList.remove('open');
    openModal.inert = true;
    clearTimeout(state.modalFocusTimer);
    backdrop.classList.remove('show');
    const hide = () => {
      openModal.hidden = true;
      backdrop.hidden = true;
    };
    if (openModal.id === 'productModal') hide();
    else state.modalCloseTimer = setTimeout(hide, 220);
    document.body.classList.remove('no-scroll');
    window.ClassicMartSharing.closeFallback();
    window.ClassicMartDialogIsolation.release(openModal);
    state.lastFocused?.focus?.({ preventScroll: true });
  }

  function openFilter() {
    closeCart();
    closeAllModals();
    const drawer = qs('#filterDrawer');
    const backdrop = qs('#drawerBackdrop');
    if (!drawer || !backdrop || drawer.classList.contains('open')) return;
    state.filterLastFocused = document.activeElement;
    clearTimeout(state.filterCloseTimer);
    drawer.hidden = false;
    drawer.inert = false;
    qs('#filterButton')?.setAttribute('aria-expanded', 'true');
    backdrop.hidden = false;
    window.ClassicMartDialogIsolation.activate(drawer, [backdrop]);
    requestAnimationFrame(() => {
      if (drawer.inert) return;
      drawer.classList.add('open');
      backdrop.classList.add('show');
      qs('#closeFilter')?.focus();
    });
    document.body.classList.add('no-scroll');
  }

  function closeFilter() {
    const drawer = qs('#filterDrawer');
    if (!drawer || drawer.hidden || drawer.inert) return;
    const backdrop = qs('#drawerBackdrop');
    drawer.classList.remove('open');
    drawer.inert = true;
    qs('#filterButton')?.setAttribute('aria-expanded', 'false');
    backdrop.classList.remove('show');
    state.filterCloseTimer = setTimeout(() => {
      drawer.hidden = true;
      if (!qs('.cart-drawer.open')) backdrop.hidden = true;
    }, 250);
    document.body.classList.remove('no-scroll');
    window.ClassicMartDialogIsolation.release(drawer);
    state.filterLastFocused?.focus?.();
  }

  function trapDialogFocus(event, dialog) {
    if (event.key !== 'Tab' || !dialog || dialog.hidden || dialog.inert) return;
    const controls = qsa('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', dialog)
      .filter(control => !control.closest('[hidden], [inert]') && control.getClientRects().length);
    const first = controls[0];
    const last = controls.at(-1);
    if (!first) {
      event.preventDefault();
      dialog.focus();
    } else if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  }

  function scrollToSelector(selector) {
    qs(selector)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function matchingProducts(query, category = 'all') {
    const normalized = query.trim().toLowerCase();
    return products.filter(product => {
      const categoryMatches = category === 'all' || product.category === category;
      if (!categoryMatches) return false;
      if (!normalized) return true;
      const searchableText = [
        product.name,
        product.subtitle,
        product.category,
        categoryLabel(product.category),
        product.brand,
        product.description,
        ...(product.tags || [])
      ].join(' ').toLowerCase();
      return searchableText.includes(normalized);
    });
  }

  function applyLiveSearch() {
    const input = qs('#searchInput');
    const category = qs('#searchCategory')?.value || 'all';
    if (!input) return [];
    const value = input.value.trim();
    const matches = matchingProducts(value, category);
    const visibleProducts = value || category !== 'all' ? matches : products.slice(0, 12);
    state.filteredProducts = visibleProducts;
    renderTrending(visibleProducts);
    return matches;
  }

  function updateSearchSuggestions() {
    const input = qs('#searchInput');
    const panel = qs('#searchSuggestions');
    const category = qs('#searchCategory')?.value || 'all';
    if (!input || !panel) return;

    const value = input.value.trim();
    const matches = matchingProducts(value, category);
    const visibleProducts = value || category !== 'all' ? matches : products.slice(0, 12);
    state.filteredProducts = visibleProducts;
    renderTrending(visibleProducts);

    if (!value) {
      closeSearchSuggestions();
      panel.innerHTML = '<div aria-label="Search suggestions" id="searchSuggestionsList" role="listbox"></div>';
      return;
    }

    const visibleMatches = matches.slice(0, 6);
    panel.innerHTML = `
      <div class="search-results-summary">
        <span id="searchSuggestionSummary"><strong>${matches.length}</strong> result${matches.length === 1 ? '' : 's'} for “${escapeHtml(value)}”</span>
        <button data-search-all type="button">View filtered products</button>
      </div>
      <div aria-label="Search suggestions" id="searchSuggestionsList" role="listbox">
      ${visibleMatches.map((product, index) => `
        <button aria-selected="false" class="search-result-option" data-suggestion="${escapeHtml(product.id)}" id="searchSuggestion-${index}" tabindex="-1" type="button" role="option">
          ${imageWithFallback(product.image, product.name)}
          <span><strong>${escapeHtml(product.name)}</strong><small>${escapeHtml(product.subtitle)} · ${escapeHtml(product.brand)}</small></span>
          <b>${money(product.price, product.currency)}</b>
        </button>`).join('')}</div>
      ${visibleMatches.length ? '' : '<div class="no-suggestions">No products match your search and selected category.</div>'}`;
    panel.hidden = false;
    panel.classList.add('show');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-describedby', 'searchSuggestionSummary');
    input.removeAttribute('aria-activedescendant');
  }

  function closeSearchSuggestions() {
    const panel = qs('#searchSuggestions');
    panel?.classList.remove('show');
    if (panel) panel.hidden = true;
    const input = qs('#searchInput');
    input?.setAttribute('aria-expanded', 'false');
    input?.removeAttribute('aria-activedescendant');
    input?.removeAttribute('aria-describedby');
    qsa('#searchSuggestionsList [role="option"]').forEach(option => option.setAttribute('aria-selected', 'false'));
  }

  function moveSearchSuggestion(direction) {
    const input = qs('#searchInput');
    const options = qsa('#searchSuggestionsList [role="option"]');
    if (!input || !options.length) return;
    const current = options.findIndex(option => option.id === input.getAttribute('aria-activedescendant'));
    const next = direction === 'first' ? 0 : direction === 'last' ? options.length - 1 :
      current < 0 ? (direction > 0 ? 0 : options.length - 1) : (current + direction + options.length) % options.length;
    options.forEach((option, index) => option.setAttribute('aria-selected', String(index === next)));
    input.setAttribute('aria-activedescendant', options[next].id);
    options[next].scrollIntoView({ block: 'nearest' });
  }

  function goToHero(index) {
    const slides = qsa('.hero-slide');
    if (!slides.length) return;
    state.heroIndex = (index + slides.length) % slides.length;
    const focusMovesWithSlide = slides.some((slide, slideIndex) => slideIndex !== state.heroIndex && slide.contains(document.activeElement));
    slides.forEach((slide, slideIndex) => {
      const active = slideIndex === state.heroIndex;
      slide.inert = !active;
      slide.setAttribute('aria-hidden', String(!active));
      slide.classList.toggle('is-active', active);
    });
    qs('#heroTrack').style.transform = `translateX(-${state.heroIndex * 100}%)`;
    qsa('#heroDots button').forEach((button, buttonIndex) => {
      const active = buttonIndex === state.heroIndex;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    if (focusMovesWithSlide) slides[state.heroIndex].querySelector('button, a[href]')?.focus();
  }

  function stopHero() {
    window.clearInterval(state.heroTimer);
    state.heroTimer = null;
  }

  function startHero() {
    stopHero();
    const hero = qs('#heroSlider');
    if (!hero || qsa('.hero-slide').length < 2 || !marketingMotionAllowed(hero)) return;
    state.heroTimer = window.setInterval(() => {
      if (!marketingMotionAllowed(hero)) return stopHero();
      goToHero(state.heroIndex + 1);
    }, 5600);
  }

  function openContent(title, html) {
    qs('#contentModalBody').innerHTML = `<h2 id="contentModalTitle">${escapeHtml(title)}</h2>${html}`;
    openModal('contentModal');
  }

  function installMobileSectionControls() {
    qsa('.mobile-more-wrap').forEach((wrapper) => wrapper.remove());
  }

  // Product titles retain button-style previews with a real URL fallback.
  // Anchor role=button must support Space as well as Enter for keyboard users.
  document.addEventListener('keydown', event => {
    if (event.key !== ' ' || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const title = event.target instanceof Element ? event.target.closest('a.product-preview-button[role="button"]') : null;
    if (!title) return;
    event.preventDefault();
    title.click();
  });

  async function handleDocumentClick(event) {
    const cartLink = event.target.closest('a[href="/cart"], a[href^="/cart"]');
    if (cartLink) {
      event.preventDefault();
      window.location.href = cartTransferUrl();
      return;
    }

    const directoryPage = event.target.closest('[data-directory-page]');
    if (directoryPage) {
      window.location.href = directoryPage.dataset.directoryPage;
      return;
    }

    const promoter = event.target.closest('[data-promoter]');
    if (promoter) {
      window.location.href = `/promoters?q=${encodeURIComponent(promoter.dataset.promoter)}`;
      return;
    }

    const sectionNext = event.target.closest('[data-scroll-next]');
    if (sectionNext) {
      const target = qs(`#${sectionNext.dataset.scrollNext}`);
      if (!target) return;
      const firstItem = target.firstElementChild;
      const styles = getComputedStyle(target);
      const gap = parseFloat(styles.columnGap || styles.gap || 0) || 0;
      const step = firstItem ? firstItem.getBoundingClientRect().width + gap : Math.max(260, target.clientWidth * .8);
      const maxScroll = Math.max(0, target.scrollWidth - target.clientWidth);
      if (maxScroll > 4) {
        const nextLeft = target.scrollLeft + Math.max(step, target.clientWidth * .72);
        target.scrollTo({ left: nextLeft >= maxScroll - 4 ? 0 : nextLeft, behavior: 'smooth' });
      } else if (firstItem && target.children.length > 1) {
        target.appendChild(firstItem);
        target.animate([{ opacity: .76, transform: 'translateX(8px)' }, { opacity: 1, transform: 'translateX(0)' }], { duration: 220, easing: 'ease-out' });
      }
      return;
    }

    const galleryThumb = event.target.closest('[data-gallery-thumb]');
    if (galleryThumb) {
      const mainImage = qs('#previewMainImage');
      if (mainImage) mainImage.src = galleryThumb.dataset.galleryThumb;
      qsa('.gallery-thumb').forEach(button => button.classList.toggle('active', button === galleryThumb));
      return;
    }

    if (event.target.closest('[data-modal-qty-minus]')) {
      setPreviewQuantity(previewState.quantity - 1);
      return;
    }

    if (event.target.closest('[data-modal-qty-plus]')) {
      setPreviewQuantity(previewState.quantity + 1);
      return;
    }

    const previewReviewLink = event.target.closest('[data-scroll-preview-reviews]');
    if (previewReviewLink) {
      qs('#previewReviews')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    const previewOption = event.target.closest('[data-preview-option]');
    if (previewOption) {
      qsa('[data-preview-option]', previewOption.closest('.option-chips')).forEach(button => {
        const active = button === previewOption;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
      });
      setPreviewVariant(previewOption.dataset.previewOption);
      return;
    }

    const reviewStar = event.target.closest('[data-review-star]');
    if (reviewStar) {
      const value = Number(reviewStar.dataset.reviewStar);
      const input = qs('#previewReviewRating');
      if (input) input.value = String(value);
      qsa('[data-review-star]').forEach(button => {
        const selected = Number(button.dataset.reviewStar) <= value;
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-checked', String(Number(button.dataset.reviewStar) === value));
      });
      return;
    }

    if (event.target.closest('[data-focus-review-form]')) {
      qs('#previewReviewForm')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setTimeout(() => qs('#previewReviewForm input')?.focus(), 450);
      return;
    }

    const shareButton = event.target.closest('[data-share-product]');
    if (shareButton) {
      event.preventDefault();
      event.stopPropagation();
      await window.ClassicMartSharing.shareProduct(shareButton);
      return;
    }

    const buyNow = event.target.closest('[data-buy-now]');
    if (buyNow) {
      if (buyNow.disabled) return;
      buyNow.disabled = true;
      const previousLabel = buyNow.textContent;
      buyNow.textContent = 'Adding…';
      const added = await addToCart(buyNow.dataset.buyNow, previewState.quantity, previewState.variantId);
      if (added) {
        window.location.assign(cartTransferUrl());
        return;
      }
      buyNow.disabled = false;
      buyNow.textContent = previousLabel;
      updatePreviewPurchaseSummary();
      return;
    }

    const quickBuy = event.target.closest('[data-buy-now-card]');
    if (quickBuy) {
      // One tap from any product card: add one item and go straight to checkout.
      if (quickBuy.disabled) return;
      quickBuy.disabled = true;
      const previousLabel = quickBuy.textContent;
      quickBuy.textContent = 'Opening checkout…';
      const added = await addToCart(quickBuy.dataset.buyNowCard, 1, '', quickBuy);
      if (added) { window.location.assign('/checkout'); return; }
      quickBuy.disabled = false;
      quickBuy.textContent = previousLabel;
      return;
    }

    const buyAgainButton = event.target.closest('[data-buy-again-last]');
    if (buyAgainButton) { buyLastOrderAgain(buyAgainButton); return; }
    const addButton = event.target.closest('[data-add-cart]');
    if (addButton) {
      if (addButton.disabled) return;
      const hadFocus = document.activeElement === addButton;
      addButton.disabled = true;
      const previousLabel = addButton.textContent;
      // The item flies to the cart at once; the label confirms it straight away
      // and returns to its old text if the server turns the add down.
      addButton.textContent = 'Added ✓';
      const added = await addToCart(addButton.dataset.addCart, 1, '', addButton);
      if (!added) addButton.textContent = previousLabel;
      setTimeout(() => {
        if (!document.body.contains(addButton)) return;
        addButton.disabled = false;
        addButton.textContent = previousLabel;
        if (hadFocus && document.activeElement === document.body) addButton.focus();
      }, added ? 1000 : 0);
      return;
    }

    const modalAdd = event.target.closest('[data-modal-add-cart]');
    if (modalAdd) {
      if (modalAdd.disabled) return;
      modalAdd.disabled = true;
      const label = modalAdd.querySelector('[data-preview-add-label]');
      if (label) label.textContent = 'Added ✓';
      const added = await addToCart(modalAdd.dataset.modalAddCart, previewState.quantity, previewState.variantId, modalAdd);
      modalAdd.disabled = false;
      if (added && label) {
        label.textContent = 'Added ✓';
        setTimeout(() => { if (document.body.contains(modalAdd)) updatePreviewPurchaseSummary(); }, 900);
      } else updatePreviewPurchaseSummary();
      return;
    }

    const wishlist = event.target.closest('[data-wishlist]');
    if (wishlist) {
      await toggleWishlist(wishlist.dataset.wishlist, wishlist);
      if (qs('#productModal.open')) openProductModal(wishlist.dataset.wishlist);
      return;
    }

    const productPreview = event.target.closest('[data-product-preview]');
    if (productPreview) {
      const link = event.target.closest('a[href]');
      // Preserve native open-in-new-tab behaviour for crawlable product links.
      if (link && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)) return;
      if (link) event.preventDefault();
      openProductModal(productPreview.dataset.productPreview);
      return;
    }

    const quickView = event.target.closest('[data-quick-view]');
    if (quickView) {
      openProductModal(quickView.dataset.quickView);
      return;
    }

    const categoryMore = event.target.closest('[data-category-more]');
    if (categoryMore) {
      const target = qs('#categoryRow');
      if (target) {
        const firstExtra = target.children[PRIMARY_CATEGORY_IDS.length];
        const nextLeft = firstExtra ? Math.max(0, firstExtra.offsetLeft - target.offsetLeft) : target.scrollWidth;
        target.scrollTo({ left: nextLeft, behavior: 'smooth' });
      }
      return;
    }

    const heroViewAllCategories = event.target.closest('.hero-category-menu .view-all');
    if (heroViewAllCategories) {
      event.preventDefault();
      window.location.href = '/categories';
      return;
    }

    const categoryJump = event.target.closest('[data-category-jump]');
    if (categoryJump) {
      window.location.href = `/products?category=${encodeURIComponent(categoryJump.dataset.categoryJump)}`;
      return;
    }

    const categoryButton = event.target.closest('[data-category]');
    if (categoryButton) {
      window.location.href = `/products?category=${encodeURIComponent(categoryButton.dataset.category)}`;
      return;
    }

    const scrollButton = event.target.closest('[data-scroll]');
    if (scrollButton) {
      scrollToSelector(scrollButton.dataset.scroll);
      return;
    }

    const modalTrigger = event.target.closest('[data-open]');
    if (modalTrigger) {
      const target = modalTrigger.dataset.open;
      if (target === 'brandModal') {
        window.location.href = '/products?view=brands';
      } else if (target === 'aboutModal') {
        openContent('About Classic Mart', '<p>Classic Mart is a server-authoritative multi-vendor marketplace. Products, stock, carts, orders, payments and trust workflows are validated by the backend.</p><h3>Buyer-first experience</h3><p>The design focuses on clear product discovery, mobile responsiveness, accessibility and transparent buyer protection.</p>');
      } else if (target === 'policyModal') {
        openContent('Classic Mart Policies', '<h3>Privacy</h3><p>Trusted account, cart and order data is stored on the server. Browser storage is limited to non-sensitive presentation preferences.</p><h3>Payments</h3><p>Online payment details are entered on the hosted provider checkout and verified by the server before an order is marked paid.</p><h3>Returns</h3><p>Eligible purchases can use the Buyer Protection return, dispute and refund workflows.</p>');
      } else {
        openModal(target);
      }
      return;
    }

    const brand = event.target.closest('[data-brand]');
    if (brand) {
      window.location.href = `/products?brand=${encodeURIComponent(brand.dataset.brand)}`;
      return;
    }

    const viewProducts = event.target.closest('[data-view-products]');
    if (viewProducts) {
      const type = viewProducts.dataset.viewProducts || 'all';
      window.location.href = `/products?view=${encodeURIComponent(type)}`;
      return;
    }

    const freshFindsToggle = event.target.closest('[data-toggle-fresh-finds]');
    if (freshFindsToggle) {
      window.location.href = '/products?view=fresh';
      return;
    }

    if (event.target.closest('[data-show-all-categories]')) {
      window.location.href = '/categories';
      return;
    }

    if (event.target.closest('[data-search-all]')) {
      const query = qs('#searchInput')?.value.trim() || '';
      const category = qs('#searchCategory')?.value || 'all';
      const params = new URLSearchParams();
      if (query) params.set('q', query);
      if (category !== 'all') params.set('category', category);
      window.location.href = `/search${params.toString() ? `?${params}` : ''}`;
      return;
    }

    const suggestion = event.target.closest('[data-suggestion]');
    if (suggestion) {
      closeSearchSuggestions();
      openProductModal(suggestion.dataset.suggestion);
      return;
    }

    const minus = event.target.closest('[data-cart-minus]');
    if (minus) {
      const id = minus.dataset.cartMinus;
      updateCartQuantity(id, Number(state.cart[id]) - 1);
      return;
    }

    const plus = event.target.closest('[data-cart-plus]');
    if (plus) {
      const id = plus.dataset.cartPlus;
      updateCartQuantity(id, Number(state.cart[id]) + 1);
      return;
    }

    const remove = event.target.closest('[data-cart-remove]');
    if (remove) {
      removeFromCart(remove.dataset.cartRemove);
      return;
    }

    if (event.target.closest('[data-close-modal]')) closeAllModals();
  }

  function roundPromoPhotographs() {
    const photos = qsa('.promo-stack .promo-card > img');
    if (!photos.length) return;
    const pending = new Set();
    let frame = 0;
    const refresh = () => {
      frame = 0;
      const updates = [...pending].map(image => {
        if (!image.isConnected || !image.naturalWidth || !image.naturalHeight) return [image, ''];
        const style = getComputedStyle(image);
        if (style.objectFit !== 'contain' || style.objectPosition !== '50% 50%') return [image, ''];
        const width = Number.parseFloat(style.width), height = Number.parseFloat(style.height);
        if (!(width > 0 && height > 0)) return [image, ''];
        const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
        const photoWidth = image.naturalWidth * scale, photoHeight = image.naturalHeight * scale;
        const x = Math.max(0, (width - photoWidth) / 2), y = Math.max(0, (height - photoHeight) / 2);
        const radius = Math.min(Number.parseFloat(style.borderTopLeftRadius) || 0, photoWidth / 2, photoHeight / 2);
        return [image, `inset(${y.toFixed(3)}px ${x.toFixed(3)}px round ${radius.toFixed(3)}px)`];
      });
      pending.clear();
      // Round the photograph inside its letterbox; preserve the original box,
      // positioning and contain fit. Read all geometry before writing clips.
      for (const [image, clip] of updates) {
        if (clip) {
          if (image.style.getPropertyValue('--promo-photo-clip') !== clip) image.style.setProperty('--promo-photo-clip', clip);
        } else image.style.removeProperty('--promo-photo-clip');
      }
    };
    const queue = image => { pending.add(image); if (!frame) frame = requestAnimationFrame(refresh); };
    const observer = typeof ResizeObserver === 'function'
      ? new ResizeObserver(entries => entries.forEach(entry => queue(entry.target))) : null;
    const observe = () => photos.forEach(image => { observer?.observe(image); queue(image); });
    photos.forEach(image => {
      image.addEventListener('load', () => queue(image));
      image.addEventListener('error', () => queue(image));
    });
    observe();
    if (!observer) window.addEventListener('resize', observe, { passive: true });
    window.addEventListener('pagehide', () => { observer?.disconnect(); cancelAnimationFrame(frame); frame = 0; pending.clear(); });
    window.addEventListener('pageshow', event => { if (event.persisted) observe(); });
  }

  function startPromoAnimations() {
    const cards = qsa('.promo-card');
    const motions = ['slide-left', 'slide-right', 'slide-up', 'slide-down', 'zoom-in', 'zoom-out', 'fade'];
    const motionClasses = motions.map(motion => `promo-motion-${motion}`);
    const controllers = [{ refresh: startHero, stop: stopHero }];

    const watchInteraction = (element, refresh) => {
      // Pointer entry is delivered before :hover necessarily reflects it,
      // especially for mouse input on touch-capable browsers. Remember the
      // actual interaction so a timer cannot restart during that gap.
      element.addEventListener('pointerenter', () => {
        marketingPointerWithin.add(element);
        refresh();
      });
      const leave = () => {
        marketingPointerWithin.delete(element);
        refresh();
      };
      element.addEventListener('pointerleave', leave);
      element.addEventListener('pointercancel', leave);
      element.addEventListener('focusin', refresh);
      element.addEventListener('focusout', event => {
        if (!element.contains(event.relatedTarget)) refresh();
      });
    };
    const hero = qs('#heroSlider');
    if (hero) watchInteraction(hero, startHero);

    cards.forEach((card, index) => {
      let timer = null;
      const stop = () => {
        window.clearTimeout(timer);
        timer = null;
        card.classList.remove(...motionClasses);
      };
      const run = () => {
        timer = null;
        if (!marketingMotionAllowed(card)) return stop();
        card.classList.remove(...motionClasses);
        void card.offsetWidth;
        const motion = motions[Math.floor(Math.random() * motions.length)];
        card.classList.add(`promo-motion-${motion}`);
        timer = window.setTimeout(run, 3000 + Math.random() * 3200 + index * 320);
      };
      const refresh = () => {
        if (!marketingMotionAllowed(card)) return stop();
        if (timer === null) timer = window.setTimeout(run, 1200 + index * 850 + Math.random() * 900);
      };
      card.addEventListener('animationend', event => {
        if (event.target === card) card.classList.remove(...motionClasses);
      });
      watchInteraction(card, refresh);
      controllers.push({ refresh, stop });
    });

    const clearPointerInteraction = () => {
      for (const element of [hero, ...cards]) if (element) marketingPointerWithin.delete(element);
    };
    const refreshAll = () => controllers.forEach(controller => controller.refresh());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearPointerInteraction();
      refreshAll();
    });
    reducedMarketingMotion.addEventListener('change', refreshAll);
    window.addEventListener('pageshow', refreshAll);
    window.addEventListener('pagehide', () => {
      clearPointerInteraction();
      controllers.forEach(controller => controller.stop());
    });
    refreshAll();
  }

  function ensureMobileBottomNav() {
    if (qs('.mobile-bottom-nav')) return;
    const nav = document.createElement('nav');
    nav.className = 'mobile-bottom-nav';
    nav.setAttribute('aria-label', 'Mobile navigation');
    const current = window.location.pathname;
    const items = [
      ['/', 'house.svg', 'Home', ''],
      ['/categories', 'table-cells-large.svg', 'Categories', ''],
      ['/signup?role=seller', 'plus.svg', 'Sell', 'mobile-bottom-nav__sell'],
      ['/wishlist', 'heart-regular.svg', 'Wishlist', ''],
      ['/account/profile', 'user.svg', 'Profile', ''],
    ];
    nav.innerHTML = items.map(([href, icon, label, extraClass]) => {
      const active = !extraClass && (href === '/' ? current === '/' : current === href || current.startsWith(`${href}/`));
      const classes = [active ? 'active' : '', extraClass].filter(Boolean).join(' ');
      return `<a href="${href}" class="${classes}" ${active ? 'aria-current="page"' : ''}${extraClass ? ' aria-label="Sell on Classic Mart"' : ''}><img alt="" aria-hidden="true" src="/assets/icons/${icon}"><span>${label}</span></a>`;
    }).join('');
    document.body.appendChild(nav);

    let revealTimer = 0;
    const reveal = () => nav.classList.remove('is-scrolling');
    window.addEventListener('scroll', () => {
      if (window.innerWidth > 760) return;
      nav.classList.add('is-scrolling');
      window.clearTimeout(revealTimer);
      revealTimer = window.setTimeout(reveal, 420);
    }, { passive: true });
    window.addEventListener('resize', () => {
      if (window.innerWidth > 760) reveal();
    }, { passive: true });
  }

  function bindEvents() {
    document.addEventListener('click', handleDocumentClick);

    qs('#menuToggle')?.addEventListener('click', event => {
      event.stopPropagation();
      const panel = qs('#categoryPanel');
      const open = panel.classList.toggle('open');
      event.currentTarget.setAttribute('aria-expanded', String(open));
    });

    document.addEventListener('click', event => {
      const panel = qs('#categoryPanel');
      const toggle = qs('#menuToggle');
      if (panel?.classList.contains('open') && !panel.contains(event.target) && !toggle.contains(event.target)) {
        panel.classList.remove('open');
        toggle.setAttribute('aria-expanded', 'false');
      }
      if (!event.target.closest('.search-bar')) {
        closeSearchSuggestions();
      }
    });

    const searchInput = qs('#searchInput');
    const searchPanel = qs('#searchSuggestions');

    searchInput?.setAttribute('role', 'combobox');
    searchInput?.setAttribute('aria-autocomplete', 'list');
    searchInput?.setAttribute('aria-controls', 'searchSuggestionsList');
    searchInput?.setAttribute('aria-expanded', 'false');

    const refreshSearch = updateSearchSuggestions;

    searchInput?.addEventListener('input', refreshSearch);
    searchInput?.addEventListener('search', refreshSearch);
    searchInput?.addEventListener('focus', () => {
      if (searchInput.value.trim()) refreshSearch();
    });
    searchInput?.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        if (searchPanel && !searchPanel.hidden) {
          event.preventDefault();
          event.stopPropagation();
          closeSearchSuggestions();
        }
        return;
      }
      if (event.key === 'Tab') {
        closeSearchSuggestions();
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (searchInput.value.trim() && searchPanel?.hidden) refreshSearch();
        if (!qsa('#searchSuggestionsList [role="option"]').length || searchPanel?.hidden) return;
        event.preventDefault();
        moveSearchSuggestion(event.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (!searchPanel || searchPanel.hidden) return;
      const selected = document.getElementById(searchInput.getAttribute('aria-activedescendant'));
      if ((event.key === 'Home' || event.key === 'End') && selected) {
        event.preventDefault();
        moveSearchSuggestion(event.key === 'Home' ? 'first' : 'last');
      } else if (event.key === 'Enter' && selected) {
        event.preventDefault();
        closeSearchSuggestions();
        openProductModal(selected.dataset.suggestion);
      }
    });
    qs('#searchCategory')?.addEventListener('change', () => {
      applyLiveSearch();
      if (qs('#searchInput')?.value.trim()) updateSearchSuggestions();
    });
    qs('#searchForm')?.addEventListener('submit', event => {
      event.preventDefault();
      const query = qs('#searchInput')?.value.trim() || '';
      const category = qs('#searchCategory')?.value || 'all';
      const params = new URLSearchParams();
      if (query) params.set('q', query);
      if (category !== 'all') params.set('category', category);
      window.location.href = `/search${params.toString() ? `?${params}` : ''}`;
    });
    qs('#searchForm')?.addEventListener('focusout', event => {
      if (!event.currentTarget.contains(event.relatedTarget)) closeSearchSuggestions();
    });

    qsa('.slider-arrow').forEach(button => {
      button.addEventListener('click', () => {
        const target = qs(`#${button.dataset.target}`);
        if (!target) return;
        target.scrollBy({ left: (button.classList.contains('next') ? 1 : -1) * Math.max(320, target.clientWidth * .75), behavior: 'smooth' });
      });
    });

    qs('#heroPrev')?.addEventListener('click', () => { goToHero(state.heroIndex - 1); startHero(); });
    qs('#heroNext')?.addEventListener('click', () => { goToHero(state.heroIndex + 1); startHero(); });
    qsa('#heroDots button').forEach(button => button.addEventListener('click', () => { goToHero(Number(button.dataset.slide)); startHero(); }));

    let touchStart = 0;
    qs('#heroSlider')?.addEventListener('touchstart', event => { touchStart = event.touches[0].clientX; }, { passive: true });
    qs('#heroSlider')?.addEventListener('touchend', event => {
      const delta = event.changedTouches[0].clientX - touchStart;
      if (Math.abs(delta) > 45) {
        goToHero(state.heroIndex + (delta < 0 ? 1 : -1));
        startHero();
      }
    }, { passive: true });

    qs('#drawerBackdrop')?.addEventListener('click', () => { closeCart(); closeFilter(); });

    qs('#filterButton')?.addEventListener('click', openFilter);
    qs('#closeFilter')?.addEventListener('click', closeFilter);
    qs('#priceRange')?.addEventListener('input', event => { qs('#priceOutput').textContent = money(Number(event.target.value)); });
    qs('#filterForm')?.addEventListener('submit', event => {
      event.preventDefault();
      const category = new FormData(event.currentTarget).get('filterCategory');
      const maxPrice = Number(qs('#priceRange').value);
      const sort = qs('#sortSelect').value;
      let list = products.filter(product => (category === 'all' || product.category === category) && product.price <= maxPrice);
      if (sort === 'price-asc') list.sort((a, b) => a.price - b.price);
      if (sort === 'price-desc') list.sort((a, b) => b.price - a.price);
      if (sort === 'rating') list.sort((a, b) => b.rating - a.rating);
      state.filteredProducts = list;
      renderTrending(list);
      closeFilter();
      showToast(`${list.length} products match your filters`);
    });
    qs('#resetFilters')?.addEventListener('click', () => {
      qs('#filterForm').reset();
      const range = qs('#priceRange');
      if (range) { range.value = range.max; qs('#priceOutput').textContent = money(Number(range.max)); }
      state.filteredProducts = products.slice();
      renderTrending(state.filteredProducts);
    });

    qs('#modalBackdrop')?.addEventListener('click', closeAllModals);

    qs('#locationForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      const city = qs('#locationInput')?.value.trim();
      const status = qs('#locationStatus');
      if (!city) return;
      try {
        if (status) status.textContent = 'Checking delivery coverage…';
        const tokenResponse = await fetch('/api/v1/delivery-location', { headers: { Accept: 'application/json' } });
        const tokenPayload = await tokenResponse.json();
        if (!tokenResponse.ok) throw new Error(tokenPayload.error?.message || tokenPayload.message || 'Could not start location update.');
        const response = await fetch('/api/v1/delivery-location', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-csrf-token': tokenPayload.csrfToken },
          body: JSON.stringify({ city }),
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error?.message || payload.message || 'Delivery location could not be saved.');
        const label = `${payload.city}, ${payload.country.name}`;
        qs('#deliveryLocation').textContent = label;
        if (status) status.textContent = `Saved: ${label}`;
        showToast(`Delivery location updated to ${label}`);
        setTimeout(closeAllModals, 450);
      } catch (error) {
        if (status) status.textContent = error.message;
        showToast(error.message, { type: 'error' });
      }
    });

    qs('#checkoutForm')?.addEventListener('submit', event => {
      event.preventDefault();
      location.href = '/cart';
    });


    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        closeAllModals();
        closeCart();
        closeFilter();
        qs('#categoryPanel')?.classList.remove('open');
        return;
      }

      trapDialogFocus(event, qs('#filterDrawer:not([hidden]):not([inert]), .modal:not([hidden]):not([inert])'));
    });

    const backToTop = qs('#backToTop');
    window.addEventListener('scroll', () => backToTop.classList.toggle('show', window.scrollY > 650), { passive: true });
    backToTop?.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

    qsa('a[href^="#"]').forEach(link => link.addEventListener('click', () => qs('#searchForm')?.classList.remove('mobile-open')));
  }

  document.addEventListener('classicmart:visual-search-results', (event) => {
    const matches = (Array.isArray(event.detail?.products) ? event.detail.products : []).map(normalizeProduct);
    state.filteredProducts = matches;
    renderTrending(matches);
    const heading = qs('#trending')?.closest('section')?.querySelector('.section-heading h2, h2');
    if (heading) heading.textContent = 'Visual search results';
    qs('#trending')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  function observeSections() {
    if (!('IntersectionObserver' in window)) return;
    const navLinks = qsa('.primary-nav a[href^="#"]');
    const sections = navLinks.map(link => qs(link.getAttribute('href'))).filter(Boolean);
    const observer = new IntersectionObserver(entries => {
      const visible = entries.filter(entry => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (!visible) return;
      navLinks.forEach(link => link.classList.toggle('active', link.getAttribute('href') === `#${visible.target.id}`));
    }, { rootMargin: '-20% 0px -65% 0px', threshold: [0, .2, .6] });
    sections.forEach(section => observer.observe(section));
  }

  function openProductFromUrl() {
    if (state.deepLinkOpened) return;
    const queryId = new URLSearchParams(window.location.search).get('product');
    const pathMatch = window.location.pathname.match(/^\/products\/([^/]+)$/);
    const routeId = pathMatch ? decodeURIComponent(pathMatch[1]) : '';
    const id = queryId || routeId;
    if (!id || !productById(id)) return;
    const snapshot = initialStorefront.initialProduct;
    const initialProduct = id === routeId && snapshot?.id === id && snapshot.currency === initialStorefront.country?.currency
      ? snapshot : undefined;
    state.deepLinkOpened = true;
    openProductModal(id, initialProduct);
  }

  function openRequestedContent() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('location') === '1') {
      openModal('locationModal');
      params.delete('location');
      const query = params.toString();
      history.replaceState({}, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash || ''}`);
    }
  }

  async function init() {
    configureCataloguePriceRange();
    renderCategories();
    renderHeaderCategories();
    renderTrending(products.slice(0, 12));
    renderDeals();
    startDailyDealCountdown();
    renderRecommended();
    renderBestSellers();
    renderBudgetPicks();
    renderFreshFinds();
    state.filteredProducts = products.slice(0, 12);
    updateCartUI();
    installMobileSectionControls();
    ensureMobileBottomNav();
    bindEvents();
    observeSections();
    goToHero(0);
    roundPromoPhotographs();
    startPromoAnimations();
    await hydrateOnlineCatalog();
    openProductFromUrl();
    openRequestedContent();
  }

  init();
})();

/* Keep every section navigation arrow vertically aligned with the centre
   of the row it controls. This also corrects the shorter Top Brands row. */
(() => {
  const alignSectionArrows = () => {
    document.querySelectorAll('.section-next-button[data-scroll-next]').forEach((button) => {
      const targetId = button.getAttribute('data-scroll-next');
      const target = targetId ? document.getElementById(targetId) : null;
      const section = button.closest('.store-section, .daily-deals');
      if (!target || !section) return;

      const sectionRect = section.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const targetCenter = targetRect.top - sectionRect.top + (targetRect.height / 2);

      if (Number.isFinite(targetCenter) && targetCenter > 0) {
        button.style.setProperty('top', `${targetCenter}px`, 'important');
      }
    });
  };

  let resizeFrame = 0;
  const queueAlignment = () => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(alignSectionArrows);
  };

  window.addEventListener('load', () => {
    queueAlignment();
    setTimeout(queueAlignment, 150);
    setTimeout(queueAlignment, 600);
  });
  window.addEventListener('resize', queueAlignment, { passive: true });

  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(queueAlignment);
    document.querySelectorAll('.horizontal-scroll, .mini-product-grid').forEach((row) => observer.observe(row));
  }

  if ('MutationObserver' in window) {
    const observer = new MutationObserver(queueAlignment);
    document.querySelectorAll('.horizontal-scroll, .mini-product-grid').forEach((row) => {
      observer.observe(row, { childList: true, subtree: false });
    });
  }

  queueAlignment();
})();
