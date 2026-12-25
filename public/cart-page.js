(() => {
  'use strict';

  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];

  let displayLocale = document.body.dataset.marketLocale || 'en-UG';

  function money(value) {
    return new Intl.NumberFormat(displayLocale, { style: 'currency', currency: displayCurrency }).format(Number(value) || 0);
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#039;', '"': '&quot;' })[character]);
  }


  const robustItems = window.ClassicMartCart?.getItems() || [];
  let cart = robustItems.reduce((result, item) => {
    const id = String(item.id ?? item.product?.id ?? '');
    const quantity = Number(item.quantity ?? item.qty) || 0;
    if (id && quantity > 0) result[id] = quantity;
    return result;
  }, {});
  let snapshots = robustItems.reduce((result, item) => {
    const id = String(item.id ?? item.product?.id ?? '');
    if (id) result[id] = item.product || item;
    return result;
  }, {});

  let highestStep = 1;
  let checkoutReview = null;
  let orderIdempotencyKey = '';
  let displayCurrency = document.body.dataset.marketCurrency || 'UGX';
  let catalog = [];
  let csrfToken = '';
  let savedAddresses = [];
  let profileLoaded = false;
  let checkoutStart = null;

  function productById(id) {
    const productId = String(id);
    return snapshots[productId] || catalog.find(product => String(product.id) === productId) || {
      id: productId,
      name: 'Unavailable product',
      subtitle: 'Marketplace item',
      category: 'product',
      brand: 'Classic Mart',
      image: 'assets/product-placeholder.svg',
      price: 0,
      rating: 0,
      stock: 0,
      shippingInformation: 'Delivery information unavailable'
    };
  }

  function entries() {
    return Object.entries(cart)
      .map(([lineId, quantity]) => ({ lineId, product: productById(lineId), quantity: Number(quantity) }))
      .filter(entry => entry.quantity > 0);
  }

  function persistProduct(product) { snapshots[product.id] = product; }

  function showToast(message, options) {
    window.ClassicMartFlash.show(message, options);
  }

  function imageMarkup(product, prioritize = false) {
    return `<img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.name)}" loading="${prioritize ? 'eager' : 'lazy'}" ${prioritize ? 'fetchpriority="high"' : ''} referrerpolicy="no-referrer" data-fallback-src="/assets/product-placeholder.svg">`;
  }

  function selectedDelivery() {
    return document.querySelector('input[name="delivery"]:checked')?.value || 'standard';
  }

  function sharedChosen() {
    return selectedDelivery() === 'standard' && Boolean(document.querySelector('#checkoutShared')?.checked) && !document.querySelector('#checkoutSharedField')?.hidden;
  }

  function selectedPayment() {
    return document.querySelector('input[name="payment"]:checked')?.value || 'mobile';
  }

  function calculateTotals() {
    const list = entries();
    const subtotal = list.reduce((sum, item) => sum + (Number(item.product.price) || 0) * item.quantity, 0);
    if (checkoutReview?.totals) {
      const factor = ['UGX', 'RWF'].includes(checkoutReview.totals.currency || displayCurrency) ? 1 : 100;
      return { subtotal: checkoutReview.totals.subtotalMinor / factor, shipping: checkoutReview.totals.shippingMinor / factor, discount: (checkoutReview.totals.discountMinor || 0) / factor, tax: (checkoutReview.totals.taxMinor || 0) / factor, total: checkoutReview.totals.totalMinor / factor };
    }
    const serverTotals = window.ClassicMartCart?.getServerTotals?.();
    if (serverTotals) {
      const factor = ['UGX', 'RWF'].includes(serverTotals.currency || displayCurrency) ? 1 : 100;
      return { subtotal: serverTotals.subtotalMinor / factor, shipping: 0, discount: (serverTotals.discountMinor || 0) / factor, tax: 0, total: serverTotals.totalMinor / factor };
    }
    return { subtotal, shipping: 0, discount: 0, tax: 0, total: subtotal };
  }

  function updateTotalElements() {
    const totals = calculateTotals();
    $$('[data-total-subtotal]').forEach(element => { element.textContent = money(totals.subtotal); });
    $$('[data-total-shipping]').forEach(element => { element.textContent = totals.shipping ? money(totals.shipping) : 'Free'; });
    $$('[data-total-discount]').forEach(element => { element.textContent = `−${money(totals.discount)}`; });
    $$('[data-total-tax]').forEach(element => { element.textContent = money(totals.tax); });
    $$('.tax-summary-row').forEach(row => { row.hidden = !totals.tax; });
    $$('[data-total-final]').forEach(element => { element.textContent = money(totals.total); });
    $$('.discount-summary-row').forEach(row => { row.hidden = !totals.discount; });
  }

  function renderCartItems() {
    const list = entries();
    const totalItems = list.reduce((sum, item) => sum + item.quantity, 0);
    const countText = `${totalItems} item${totalItems === 1 ? '' : 's'} in your cart`;
    if ($('#cartPageCount')) $('#cartPageCount').textContent = countText;
    if ($('#checkoutItemCount')) $('#checkoutItemCount').textContent = `${totalItems} item${totalItems === 1 ? '' : 's'}`;
    if ($('#clearCartButton')) $('#clearCartButton').hidden = !list.length;
    if ($('#cartEmptyPage')) $('#cartEmptyPage').hidden = Boolean(list.length);

    const itemsContainer = $('#cartPageItems');
    if (!itemsContainer) return;
    itemsContainer.innerHTML = list.map(({ lineId, product, quantity }, index) => `
      <article class="cart-page-item" data-cart-id="${escapeHtml(lineId)}">
        <button class="cart-delete-button" data-remove-item="${escapeHtml(lineId)}" type="button" aria-label="Remove ${escapeHtml(product.name)} from cart"><img src="/assets/icons/trash-can.svg" alt=""></button>
        <a class="cart-page-image" href="/products/${encodeURIComponent(product.id)}">${imageMarkup(product, index === 0)}</a>
        <div class="cart-item-copy">
          <div class="cart-item-meta"><span>${escapeHtml(product.category || 'product')}</span><b>${escapeHtml(product.brand || 'Classic Mart')}</b></div>
          <a href="/products/${encodeURIComponent(product.id)}"><h3>${escapeHtml(product.name)}</h3></a>
          <p>${escapeHtml(product.shippingInformation || 'Ready for marketplace delivery')}</p>
          ${product.doorTrial ? '<span class="cm-cart-door-trial">Try at the door</span>' : ''}
          <div class="cart-item-bottom">
            <div class="cart-quantity" aria-label="Quantity for ${escapeHtml(product.name)}"><button data-cart-minus="${escapeHtml(lineId)}" type="button" aria-label="Decrease quantity">−</button><strong>${quantity}</strong><button data-cart-plus="${escapeHtml(lineId)}" type="button" aria-label="Increase quantity">+</button></div>
            <button class="cart-item-action" data-save-later="${escapeHtml(lineId)}" data-product-id="${escapeHtml(product.id)}" type="button">Save for later</button>
          </div>
        </div>
        <div class="cart-item-price"><strong>${money(product.price * quantity)}</strong><small>${money(product.price)} each</small></div>
      </article>`).join('');

    const disabled = !list.length;
    $('#goToCheckout').disabled = disabled;
    $('#goToCheckout').classList.toggle('disabled', disabled);
    updateTotalElements();
    renderCheckoutMiniItems();
  }

  function renderCheckoutMiniItems() {
    const list = entries();
    $('#checkoutMiniItems').innerHTML = list.map(({ product, quantity }) => `
      <article class="checkout-mini-item">
        <span>${imageMarkup(product)}<b>${quantity}</b></span>
        <div><strong>${escapeHtml(product.name)}</strong><small>${escapeHtml(product.brand || 'Classic Mart')}</small></div>
        <em>${money(product.price * quantity)}</em>
      </article>`).join('');
  }

  function renderConfirmItems() {
    const list = entries();
    $('#confirmItems').innerHTML = list.map(({ product, quantity }) => `
      <article class="confirm-item">
        <span>${imageMarkup(product)}<b>${quantity}</b></span>
        <div><strong>${escapeHtml(product.name)}</strong><small>${escapeHtml(product.brand)} · ${money(product.price)} each</small></div>
        <em>${money(product.price * quantity)}</em>
      </article>`).join('');
  }

  function requireCartService(method) {
    const service = window.ClassicMartCart;
    if (!service || typeof service[method] !== 'function') throw new Error('The secure cart service is unavailable. Refresh the page and try again.');
    return service;
  }

  async function updateQuantity(id, difference) {
    try {
      const next = Math.max(0, Math.min(99, (Number(cart[id]) || 0) + difference));
      await requireCartService('setQuantity').setQuantity(id, next);
      refreshCartFromStore();
    } catch (error) { showToast(error.message, { type: 'error' }); }
  }

  async function removeItem(id, announce = true) {
    const product = productById(id);
    try {
      await requireCartService('remove').remove(id);
      refreshCartFromStore();
      if (announce) showToast(`${product.name} removed from your cart`);
    } catch (error) { showToast(error.message, { type: 'error' }); }
  }

  async function addItem(id) {
    const product = productById(id);
    persistProduct(product);
    try {
      await requireCartService('add').add(product, 1);
      refreshCartFromStore();
      renderRecommendations();
      showToast(`${product.name} added to your cart`);
    } catch (error) { showToast(error.message, { type: 'error' }); }
  }

  function renderRecommendations() {
    const section = $('#cartRecommendations');
    const grid = $('#cartRecommendedGrid');
    if (!section || !grid) return;

    const existingIds = new Set([
      ...entries().map(({ product }) => String(product?.id || '')),
      ...(window.ClassicMartCart?.getItems?.() || []).map(item => String(item.productId || item.product?.id || '')),
    ]);
    const mergedCatalog = catalog.filter((product, index, items) =>
      product && product.id && items.findIndex(item => String(item.id) === String(product.id)) === index
    );
    const list = mergedCatalog
      .filter(product => !existingIds.has(String(product.id)) && Number(product.stock || 0) > 0)
      .sort((a, b) => Number(b.rating || 0) - Number(a.rating || 0))
      .slice(0, 4);

    section.hidden = !list.length;
    // The same product card as the home page: photo, name, price, rating,
    // and Add to cart beside Buy now.
    grid.innerHTML = list.map(product => `
      <article class="product-card cart-recommend-product" data-product-id="${escapeHtml(product.id)}">
        <a class="product-image" href="/products/${encodeURIComponent(product.id)}" aria-label="${escapeHtml(product.name)}">${imageMarkup(product)}<span class="category-badge">${escapeHtml(product.categoryName || product.category || 'Marketplace pick')}</span></a>
        <div class="product-info">
          <h3><a href="/products/${encodeURIComponent(product.id)}">${escapeHtml(product.name)}</a></h3>
          <div class="product-meta-row">
            <div class="price"><strong>${money(product.price)}</strong></div>
            <div class="rating"><span class="rating-star" aria-hidden="true">★</span><strong>${Number(product.reviews || 0) ? Number(product.rating || 0).toFixed(1) : 'New'}</strong><span>(${Number(product.reviews || 0)})</span></div>
          </div>
          <div class="card-buy-row">
            <button class="add-cart" data-recommend-add="${escapeHtml(product.id)}" type="button" aria-label="Add ${escapeHtml(product.name)} to cart">Add to cart</button>
            <button class="add-cart buy-now-card" data-recommend-buy="${escapeHtml(product.id)}" type="button" aria-label="Buy ${escapeHtml(product.name)} now">Buy now</button>
          </div>
        </div>
      </article>`).join('');
  }

  function checkoutData() {
    const form = $('#checkoutDetailsForm');
    const data = new FormData(form);
    return {
      name: String(data.get('name') || '').trim(),
      email: String(data.get('email') || '').trim(),
      phone: String(data.get('phone') || '').trim(),
      address: String(data.get('address') || '').trim(),
      city: String(data.get('city') || '').trim(),
      country: String(data.get('country') || '').trim(),
      note: String(data.get('note') || '').trim(),
      landmark: String(data.get('landmark') || '').trim(),
      delivery: selectedDelivery(),
      payment: selectedPayment(),
      pickupPointId: $('#checkoutPickupPoint')?.value || '',
      gift: giftOn() ? { from: $('#checkoutGiftFrom')?.value.trim() || '', message: $('#checkoutGiftMessage')?.value.trim() || '' } : null,
    };
  }

  function validateCheckout() {
    const form = $('#checkoutDetailsForm');
    // Many delivery places have no street name: a landmark is enough.
    const address = $('#checkoutAddress');
    const landmark = $('#checkoutLandmark')?.value.trim() || '';
    if (address && !address.value.trim() && landmark.length >= 2) address.value = `Near ${landmark}`.slice(0, 240);
    const requiredBase = giftOn() ? ['#checkoutGiftFrom', '#checkoutName', '#checkoutEmail', '#checkoutPhone', '#checkoutCity', '#checkoutCountry']
      : ['#checkoutName', '#checkoutEmail', '#checkoutPhone', '#checkoutAddress', '#checkoutCity', '#checkoutCountry'];
    const firstInvalid = requiredBase.map(selector => $(selector)).find(input => input && !input.checkValidity());
    if (firstInvalid) {
      firstInvalid.reportValidity();
      firstInvalid.focus();
      return false;
    }
    return form.checkValidity();
  }

  function paymentSummary(data) {
    if (data.payment === 'card') return `<span class="confirm-detail-icon"><img src="/assets/icons/credit-card.svg" alt=""></span><div><strong>Card</strong><p>Payment pending · hosted payment follows order creation</p></div>`;
    if (data.payment === 'mobile') return `<span class="confirm-detail-icon"><img src="/assets/icons/mobile-screen-button.svg" alt=""></span><div><strong>Mobile money</strong><p>Payment pending · provider approval is required</p></div>`;
    if (data.payment === 'wallet') return `<span class="confirm-detail-icon"><img src="/assets/icons/credit-card.svg" alt=""></span><div><strong>Classic Wallet</strong><p>Wallet balance is debited securely after order creation</p></div>`;
    return `<span class="confirm-detail-icon"><img src="/assets/icons/basket-shopping.svg" alt=""></span><div><strong>Cash on delivery</strong><p>Payment remains pending until delivery reconciliation.</p></div>`;
  }

  function buildConfirmation() {
    const data = checkoutData();
    const quotedHours = Number(checkoutReview?.delivery?.slaHours || 0);
    const estimate = quotedHours > 0 ? ` · Estimated within ${quotedHours} hours` : '';
    const shared = checkoutReview?.delivery?.sharedDelivery;
    const deliveryLabels = {
      standard: shared ? `Shared delivery with neighbours · ${sharedDay(shared.runDate)}` : 'Standard delivery' + estimate,
      express: 'Express delivery' + estimate,
      pickup: checkoutReview?.delivery?.pickupPoint?.agent ? `Collect at ${checkoutReview.delivery.pickupPoint.name} · We will send your collection code` : 'Store pickup · Collection notice will be sent'
    };
    renderConfirmItems();
    if (data.gift) {
      $('#confirmDelivery').innerHTML = `
      <span class="confirm-detail-icon"><img src="/assets/icons/location-dot.svg" alt=""></span>
      <div><strong><span>A gift for ${escapeHtml(data.name)}</span></strong><p><span>${escapeHtml(data.city)}, ${escapeHtml(data.country)}</span> · <span>They choose the address and the time.</span></p><small>${escapeHtml(data.phone)} · <span>Your receipt goes to ${escapeHtml(data.email)}</span></small><b>${escapeHtml(deliveryLabels[data.delivery])}</b>${data.gift.message ? `<em>${escapeHtml(data.gift.message)}</em>` : ''}</div>`;
      $('#confirmPayment').innerHTML = paymentSummary(data);
      updateTotalElements();
      return;
    }
    $('#confirmDelivery').innerHTML = `
      <span class="confirm-detail-icon"><img src="/assets/icons/location-dot.svg" alt=""></span>
      <div><strong>${escapeHtml(data.name)}</strong><p>${escapeHtml(data.address)}, ${escapeHtml(data.city)}, ${escapeHtml(data.country)}</p><small>${escapeHtml(data.phone)} · ${escapeHtml(data.email)}</small><b>${escapeHtml(deliveryLabels[data.delivery])}</b>${data.note ? `<em>Note: ${escapeHtml(data.note)}</em>` : ''}</div>`;
    $('#confirmPayment').innerHTML = paymentSummary(data);
    updateTotalElements();
  }

  function setStep(step) {
    const nextStep = Math.max(1, Math.min(3, Number(step)));
    if (nextStep > highestStep) highestStep = nextStep;

    $$('[data-checkout-screen]').forEach(screen => {
      const active = Number(screen.dataset.checkoutScreen) === nextStep;
      screen.hidden = !active;
      screen.classList.toggle('active', active);
    });

    $$('.checkout-step').forEach((button, index) => {
      const stepNumber = index + 1;
      button.classList.toggle('active', stepNumber === nextStep);
      button.classList.toggle('complete', stepNumber < nextStep);
      button.disabled = stepNumber > highestStep;
      if (stepNumber === nextStep) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    });

    $$('.checkout-step-line').forEach((line, index) => line.classList.toggle('complete', index + 1 < nextStep));
    $('#cartRecommendations').hidden = nextStep !== 1 || !catalog.length;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function refreshCartFromStore() {
    const latest = window.ClassicMartCart?.getItems?.() || [];
    cart = latest.reduce((result, item) => {
      const id = String(item.id ?? item.product?.id ?? '');
      const quantity = Number(item.quantity) || 0;
      if (id && quantity > 0) result[id] = quantity;
      return result;
    }, {});
    latest.forEach(item => {
      const id = String(item.id ?? item.product?.id ?? '');
      if (id) snapshots[id] = item.product || item;
    });
    renderCartItems();
    // Never suggest something that is already in the cart.
    renderRecommendations();
  }

  window.addEventListener('pageshow', refreshCartFromStore);
  window.addEventListener('classicmart:cartchange', event => {
    if (!event.detail?.items) return;
    refreshCartFromStore();
  });

  // Guests may opt in to keeping their contact details on this device only.
  // Nothing is stored unless they tick the box, and unticking erases it.
  const rememberKey = 'classic-mart:guest-checkout:v1';
  const rememberedFields = [['Name', 'name'], ['Email', 'email'], ['Phone', 'phone'], ['Address', 'address'], ['City', 'city'], ['Landmark', 'landmark'], ['Note', 'note']];
  let guestCheckout = false;
  function readRemembered() {
    try { const value = JSON.parse(localStorage.getItem(rememberKey) || 'null'); return value && typeof value === 'object' ? value : null; } catch { return null; }
  }
  function prefillCheckout() {
    // The town chosen on a product ("Deliver to") starts the checkout city.
    try {
      const city = $('#checkoutCity');
      const chosen = localStorage.getItem('classic-mart:delivery-city:v1');
      if (city && !city.value && chosen) city.value = chosen.slice(0, 120);
    } catch { /* Storage is optional. */ }
    const saved = readRemembered();
    if (!saved) return;
    for (const [field, key] of rememberedFields) {
      const input = $('#checkout' + field);
      if (input && !input.value && typeof saved[key] === 'string') input.value = saved[key].slice(0, 500);
    }
    const remember = $('#checkoutRemember');
    if (remember) remember.checked = true;
  }
  function rememberCheckout(data) {
    try {
      // A gift's name and phone are the receiver's, not this shopper's.
      if (!guestCheckout || data.gift) return;
      if (!$('#checkoutRemember')?.checked) { localStorage.removeItem(rememberKey); return; }
      localStorage.setItem(rememberKey, JSON.stringify(Object.fromEntries(rememberedFields.map(([, key]) => [key, String(data[key] || '')]))));
    } catch { /* Storage is optional. */ }
  }

  // The landmark and an optional map pin travel in the delivery note, which
  // riders and sellers already see on the order.
  let pinnedLocation = null;
  function deliveryNote(data) {
    const parts = [];
    if (data.landmark) parts.push(`Landmark: ${data.landmark}`);
    if (pinnedLocation) parts.push(`Map pin: https://maps.google.com/?q=${pinnedLocation.lat},${pinnedLocation.lng} (±${pinnedLocation.accuracy} m)`);
    const prefix = parts.join(' · ');
    if (!prefix) return data.note;
    return (data.note ? `${prefix} · ${data.note}` : prefix).slice(0, 500);
  }
  function contactData(data = checkoutData()) {
    if (data.gift) return { fullName: data.name, email: data.email, phone: data.phone, address: GIFT_ADDRESS, city: data.city, country: data.country, note: '' };
    return { fullName: data.name, email: data.email, phone: data.phone, address: data.address, city: data.city, country: data.country, note: deliveryNote(data) };
  }

  $('#checkoutLocate')?.addEventListener('click', () => {
    const status = $('#checkoutLocationStatus');
    const button = $('#checkoutLocate');
    if (pinnedLocation) {
      pinnedLocation = null;
      button.querySelector('span').textContent = 'Share my location';
      if (status) status.textContent = 'Location removed.';
      return;
    }
    if (!navigator.geolocation) { if (status) status.textContent = 'This browser cannot share a location. Type a landmark instead.'; return; }
    if (status) status.textContent = 'Finding you…';
    button.disabled = true;
    navigator.geolocation.getCurrentPosition(position => {
      button.disabled = false;
      const round = value => Math.round(value * 100000) / 100000;
      pinnedLocation = { lat: round(position.coords.latitude), lng: round(position.coords.longitude), accuracy: Math.max(1, Math.round(position.coords.accuracy || 0)) };
      button.querySelector('span').textContent = 'Remove location';
      if (status) status.textContent = `Location pinned (within about ${pinnedLocation.accuracy} m). The rider gets a map link.`;
    }, error => {
      button.disabled = false;
      if (status) status.textContent = error?.code === 1 ? 'Location permission was declined. Type a landmark instead.' : 'Your location could not be found. Type a landmark instead.';
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  });

  // A cart someone asked this shopper to pay for: deliver to that person.
  const prefillKey = 'classic-mart:checkout-prefill:v1';
  function sharedPrefill() {
    try {
      const value = JSON.parse(sessionStorage.getItem(prefillKey) || 'null');
      return value && value.source === 'shared-cart' && Date.now() - Number(value.at || 0) < 6 * 60 * 60_000 ? value : null;
    } catch { return null; }
  }
  function applySharedPrefill() {
    const prefill = sharedPrefill();
    const note = $('#checkoutSharedNote');
    if (!prefill) { if (note) note.hidden = true; return; }
    const to = prefill.deliverTo || {};
    // The shopper's own cart from a WhatsApp or SMS chat: their number is filled in.
    if (prefill.channel === 'whatsapp' || prefill.channel === 'sms') {
      const phone = $('#checkoutPhone');
      if (phone && to.phone && !phone.value) phone.value = String(to.phone).slice(0, 32);
      const updates = $('#checkoutWhatsapp');
      if (updates && prefill.channel === 'whatsapp') updates.checked = true;
      if (note) {
        const skipped = (prefill.skipped || []).length;
        note.textContent = `Your cart from ${prefill.channel === 'sms' ? 'SMS' : 'WhatsApp'} is ready. Add where to deliver, then pay.${skipped ? ` ${skipped} item${skipped === 1 ? ' is' : 's are'} no longer available.` : ''}`;
        note.hidden = false;
      }
      return;
    }
    // Paying for someone else's cart already sends it to them.
    const giftField = $('#checkoutGiftField');
    if (giftField) giftField.hidden = true;
    for (const [field, key] of [['Name', 'fullName'], ['Phone', 'phone'], ['Address', 'address'], ['City', 'city'], ['Note', 'note']]) {
      const input = $('#checkout' + field);
      if (input && to[key]) input.value = String(to[key]).slice(0, 500);
    }
    if (note) {
      const who = prefill.requesterName || 'your friend';
      const skipped = (prefill.skipped || []).length;
      note.textContent = `You are paying for ${who}'s cart.${to.fullName ? ` It will be delivered to ${to.fullName}.` : ' Enter the delivery details they gave you.'} Use your own email so the receipt comes to you.${skipped ? ` ${skipped} item(s) could not be added because they sold out.` : ''}`;
      note.hidden = false;
    }
  }

  function addressSource() {
    if (giftOn()) return {};
    const address = savedAddresses.find(row => row.id === $('#checkoutSavedAddress')?.value);
    return address ? { addressPublicId: address.id, addressVersion: address.version } : {};
  }

  // "Send this as a gift": the name and phone become the receiver's, who
  // chooses the address and time later from a private link. A gift is paid
  // before it leaves, and is delivered, so cash on delivery and pickup go.
  const GIFT_ADDRESS = 'The receiver will confirm the address';
  const giftLabels = [['#checkoutName', 'Full name', "Receiver's full name"], ['#checkoutPhone', 'Phone number', "Receiver's phone number"],
    ['#checkoutEmail', 'Email address', 'Your email (for the receipt)'], ['#checkoutCity', 'City / town', "Receiver's city / town"]];
  const giftKept = {};
  function giftOn() { return Boolean($('#checkoutGift')?.checked); }
  function applyGiftMode(on) {
    $('#checkoutGiftFields').hidden = !on;
    $('#checkoutGiftFrom').required = on;
    for (const [selector, plain, gift] of giftLabels) {
      const label = $(selector)?.previousElementSibling;
      if (label) label.textContent = on ? gift : plain;
    }
    // The shopper's own name and phone are kept aside while they enter the receiver's.
    for (const field of ['Name', 'Phone']) {
      const input = $('#checkout' + field);
      if (!input) continue;
      if (on) { giftKept[field] = input.value; input.value = ''; }
      else if (!input.value && giftKept[field]) input.value = giftKept[field];
    }
    const hide = [$('#checkoutAddress')?.closest('label'), $('.checkout-landmark-row'), $('#checkoutNote')?.closest('label'), $('#savedAddressField'), $('#checkoutRememberField')];
    hide.forEach(element => { if (!element) return; if (on) { element.dataset.giftHidden = element.hidden ? 'was' : 'yes'; element.hidden = true; } else if (element.dataset.giftHidden) { element.hidden = element.dataset.giftHidden === 'was'; delete element.dataset.giftHidden; } });
    $('#checkoutAddress').required = !on;
    for (const [name, blocked, fallback] of [['payment', 'cod', 'mobile'], ['delivery', 'pickup', 'standard']]) {
      const option = $(`input[name="${name}"][value="${blocked}"]`);
      const choice = option?.closest('label');
      if (choice) choice.hidden = on;
      if (on && option?.checked) { const replacement = $(`input[name="${name}"][value="${fallback}"]`); if (replacement) { replacement.checked = true; replacement.dispatchEvent(new Event('change', { bubbles: true })); } }
    }
    if (on && $('#pickupPointFields')) $('#pickupPointFields').hidden = true;
    checkoutReview = null;
    updateChoiceStyles();
    renderSharedOffer();
    if (on) $('#checkoutGiftFrom')?.focus();
  }
  $('#checkoutGift')?.addEventListener('change', event => applyGiftMode(event.target.checked));

  function fillSavedAddress(address) {
    if (!address) return;
    for (const [field, key] of [['Name', 'fullName'], ['Phone', 'phone'], ['Address', 'address'], ['City', 'city'], ['Note', 'note']]) {
      const input = $('#checkout' + field);
      if (input) input.value = address[key] || '';
    }
  }

  async function loadCheckoutProfile() {
    if (profileLoaded) return;
    const response = await fetch('/checkout/profile', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message || 'Your checkout details could not be loaded.');
    savedAddresses = data.addresses || [];
    guestCheckout = Boolean(data.guest);
    if ($('#checkoutGuestNote')) $('#checkoutGuestNote').hidden = !guestCheckout;
    if ($('#checkoutRememberField')) $('#checkoutRememberField').hidden = !guestCheckout;
    if (guestCheckout && !sharedPrefill()) prefillCheckout();
    applySharedPrefill();
    for (const [field, key] of [['Name', 'fullName'], ['Email', 'email'], ['Phone', 'phone']]) {
      const input = $('#checkout' + field);
      if (input && !input.value) input.value = data.contact?.[key] || '';
    }
    const select = $('#checkoutSavedAddress');
    select.innerHTML = '<option value="">Enter a new address</option>' + savedAddresses.map(row => `<option value="${escapeHtml(row.id)}">${escapeHtml(row.label)} — ${escapeHtml(row.city)}</option>`).join('');
    $('#savedAddressField').hidden = !savedAddresses.length;
    const address = savedAddresses.find(row => row.isDefault);
    if (address && !sharedPrefill()) { select.value = address.id; fillSavedAddress(address); }
    const rewards = data.rewards || [];
    $('#checkoutReward').innerHTML = '<option value="">Save rewards for later</option>' + rewards.map(row => `<option value="${escapeHtml(row.publicId)}">${escapeHtml(row.label)}</option>`).join('');
    $('#checkoutRewardField').hidden = !rewards.length;
    profileLoaded = true;
  }

  // Share the ride with neighbours: offered under standard delivery when the
  // shopper's area runs a shared trip that costs less than usual delivery.
  let sharedOffer = null;
  let paymentsOff = {};
  function sharedDay(ymd) {
    const [year, month, date] = String(ymd || '').split('-').map(Number);
    if (!year || !month || !date) return '';
    try { return new Intl.DateTimeFormat(displayLocale, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(Date.UTC(year, month - 1, date))); }
    catch { return ymd; }
  }
  function renderSharedOffer() {
    const field = $('#checkoutSharedField');
    if (!field) return;
    const factor = ['UGX', 'RWF'].includes(displayCurrency) ? 1 : 100;
    const serverTotals = window.ClassicMartCart?.getServerTotals?.();
    const subtotalMinor = serverTotals ? serverTotals.subtotalMinor - (serverTotals.discountMinor || 0) : calculateTotals().subtotal * factor;
    const freeFrom = Number(sharedOffer?.freeFromMinor || 0);
    const show = Boolean(sharedOffer) && selectedDelivery() === 'standard' && !giftOn() && !(freeFrom > 0 && subtotalMinor >= freeFrom);
    field.hidden = !show;
    const box = $('#checkoutShared');
    if (!show) { if (box?.checked) { box.checked = false; checkoutReview = null; } return; }
    $('#checkoutSharedText').textContent = `Pay ${money(sharedOffer.feeMinor / factor)} instead of ${money(sharedOffer.standardFeeMinor / factor)}. It comes on ${sharedDay(sharedOffer.runDate)}.`;
    $('#checkoutSharedNeighbours').textContent = sharedOffer.neighbours > 0 ? `${sharedOffer.neighbours} neighbours are already on that trip` : '';
  }

  async function loadCheckoutOptions() {
    const city = $('#checkoutCity')?.value?.trim() || '';
    try {
      const response = await fetch(`/api/v1/checkout/options?city=${encodeURIComponent(city)}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || 'Checkout options unavailable.');
      const select = $('#checkoutPickupPoint');
      if (select) {
        const current = select.value;
        select.innerHTML = '<option value="">Choose a pickup point</option>' + (data.pickupPoints || []).map(point => `<option value="${escapeHtml(point.id)}"${point.agent ? ' data-agent="1"' : ''}>${point.agent ? 'Neighbourhood shop: ' : ''}${escapeHtml(point.name)} — ${escapeHtml(point.city)}</option>`).join('');
        if ([...select.options].some(option => option.value === current)) select.value = current;
      }
      sharedOffer = data.sharedDelivery ? { ...data.sharedDelivery, freeFromMinor: Number(data.freeStandardShippingThresholdMinor || 0) } : null;
      renderSharedOffer();
      paymentsOff = Object.fromEntries(Object.entries(data.payments || {}).filter(([, on]) => on === false));
      $$('input[name="payment"]').forEach(input => { input.disabled = data.payments?.[input.value] === false; });
      updateChoiceStyles();
      // Mobile money is the default. Where a way to pay is switched off, the
      // next one that works is chosen instead.
      const chosen = $('input[name="payment"]:checked');
      if (!chosen || chosen.disabled) {
        const next = ['mobile', 'card', 'cod', 'wallet'].map(value => $(`input[name="payment"][value="${value}"]`))
          .find(input => input && !input.disabled && !input.closest('label')?.hidden);
        if (next) { next.checked = true; checkoutReview = null; updateChoiceStyles(); }
      }
    } catch (error) { showToast(error.message || 'Checkout options could not be loaded.', { type: 'error' }); }
  }

  function startCheckout(refreshCart = false) {
    if (checkoutStart) return checkoutStart;
    checkoutStart = prepareCheckout(refreshCart)
      .catch(error => showToast(error.message || 'Checkout could not start.', { type: 'error' }))
      .finally(() => { checkoutStart = null; });
    return checkoutStart;
  }

  async function prepareCheckout(refreshCart) {
    const service = requireCartService('refresh');
    const cartReady = service.ready.then(() => refreshCart ? service.refresh() : undefined);
    // A default saved address supplies the city for delivery options. Both
    // reads can run while the cart store loads its projection and CSRF token.
    const results = await Promise.allSettled([cartReady, loadCheckoutProfile().then(loadCheckoutOptions)]);
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;

    refreshCartFromStore();
    const cartToken = service.getCsrfToken();
    if (entries().length && cartToken) {
      csrfToken = cartToken;
      setStep(2);
    } else if (refreshCart) {
      throw new Error('Your server cart is empty. Refresh and add the item again.');
    }
  }

  function updateChoiceStyles() {
    const pickupFields = $('#pickupPointFields');
    if (pickupFields) pickupFields.hidden = selectedDelivery() !== 'pickup';
    // A neighbourhood shop holds parcels, not cash: pay first, collect with a code.
    const shopChosen = selectedDelivery() === 'pickup' && $('#checkoutPickupPoint')?.selectedOptions?.[0]?.dataset.agent === '1';
    const cod = $('input[name="payment"][value="cod"]');
    if (cod) {
      cod.disabled = shopChosen || paymentsOff.cod === false;
      if (cod.disabled && cod.checked) { const mobile = $('input[name="payment"][value="mobile"]'); if (mobile && !mobile.disabled) { mobile.checked = true; checkoutReview = null; } }
    }
    const pickupHelp = $('#pickupPointHelp');
    if (pickupHelp) {
      pickupHelp.dataset.usual ||= pickupHelp.textContent;
      pickupHelp.textContent = shopChosen ? 'A shop near you keeps your parcel. Pay now with mobile money or card, then collect it with the code we send you.' : pickupHelp.dataset.usual;
    }
    $$('.checkout-choice').forEach(choice => choice.classList.toggle('active', choice.querySelector('input')?.checked));
    $$('.payment-tab').forEach(tab => tab.classList.toggle('active', tab.querySelector('input')?.checked));
    const payment = selectedPayment();
    $$('[data-payment-panel]').forEach(panel => { panel.hidden = panel.dataset.paymentPanel !== payment; });
    updateTotalElements();
  }

  async function loadCatalog() {
    try {
      // The shared header and cart recommendations use the same public read.
      // Cart quantities and checkout authority still come from their own APIs.
      if (!window.ClassicMartSharedCataloguePromise) {
        window.ClassicMartSharedCataloguePromise = fetch('/api/v1/storefront/catalogue', {
          credentials: 'same-origin', headers: { Accept: 'application/json' }
        }).then(async response => {
          if (!response.ok) throw new Error('Could not load catalog');
          return response.json();
        });
      }
      const data = await window.ClassicMartSharedCataloguePromise;
      catalog = data.products || [];
      csrfToken = data.csrfToken || window.ClassicMartCart?.getCsrfToken?.() || csrfToken;
      if (data.country?.currency) displayCurrency = data.country.currency;
      else if (catalog[0]?.currency) displayCurrency = catalog[0].currency;
      if (data.country?.locale) displayLocale = data.country.locale;
      catalog.forEach(product => {
        if (cart[product.id] && !snapshots[product.id] && !snapshots[String(product.id)]) persistProduct(product);
      });
    } catch (error) {
      console.error('Cart catalogue could not be loaded.', error);
      catalog = Object.values(snapshots).filter(Boolean);
    }
    renderCartItems();
    renderRecommendations();
  }

  document.addEventListener('click', async event => {
    const minus = event.target.closest('[data-cart-minus]');
    if (minus) return updateQuantity(minus.dataset.cartMinus, -1);
    const plus = event.target.closest('[data-cart-plus]');
    if (plus) return updateQuantity(plus.dataset.cartPlus, 1);
    const remove = event.target.closest('[data-remove-item]');
    if (remove) return removeItem(remove.dataset.removeItem);
    const save = event.target.closest('[data-save-later]');
    if (save) {
      const id = save.dataset.saveLater;
      save.disabled = true;
      try {
        if (window.ClassicMartCart?.ready) await window.ClassicMartCart.ready;
        const response = await fetch('/api/v1/customer/cart/move-to-wishlist', {
          method: 'POST', credentials: 'same-origin',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': window.ClassicMartCart?.getCsrfToken?.() || csrfToken },
          body: JSON.stringify({ variantId: id, cartVersion: window.ClassicMartCart?.getVersion?.() }),
        });
        if (response.status === 401) { location.href = '/login?next=' + encodeURIComponent('/cart'); return; }
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error?.message || 'Item could not be saved.');
        await window.ClassicMartCart.refresh();
        refreshCartFromStore();
        checkoutReview = null;
        showToast('Item saved to your wishlist');
      } catch (error) { showToast(error.message, { type: 'error' }); }
      finally { save.disabled = false; }
      return;
    }
    const add = event.target.closest('[data-recommend-add]');
    if (add) return addItem(add.dataset.recommendAdd);
    const buy = event.target.closest('[data-recommend-buy]');
    if (buy) { buy.disabled = true; await addItem(buy.dataset.recommendBuy); location.assign('/checkout'); return; }

    const previous = event.target.closest('[data-checkout-prev]');
    if (previous) return setStep(previous.dataset.checkoutPrev);

    const jump = event.target.closest('[data-step-jump]');
    if (jump && !jump.disabled) return setStep(jump.dataset.stepJump);
  });

  $('#clearCartButton')?.addEventListener('click', async () => {
    if (!Object.keys(cart).length) return;
    try {
      await requireCartService('clear').clear();
      refreshCartFromStore();
      showToast('Your cart has been cleared');
    } catch (error) { showToast(error.message, { type: 'error' }); }
  });

  $('#couponForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (window.ClassicMartCart?.ready) await window.ClassicMartCart.ready;
    csrfToken = window.ClassicMartCart?.getCsrfToken?.() || csrfToken;
    const code = $('#couponInput').value.trim();
    const status = $('#couponStatus');
    if (!code) { status.textContent = 'Enter a promoter or campaign code first.'; return; }
    try {
      let response = await fetch('/api/v1/cart/promotions', {
        method: 'POST', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ code })
      });
      let payload = await response.json().catch(() => ({}));
      if (response.ok) {
        await window.ClassicMartCart?.refresh?.();
        refreshCartFromStore();
        const promos = window.ClassicMartCart?.getPromotions?.() || [];
        status.textContent = promos.length ? `Seller promotion applied: ${promos.map(row => row.name).join(', ')}.` : 'Seller promotion applied.';
        return;
      }
      if (response.status !== 404) throw new Error(payload.error?.message || 'Code could not be applied.');
      response = await fetch('/api/v1/promoters/coupons/redeem', {
        method: 'POST', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ code })
      });
      payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error?.message || 'Code could not be applied.');
      status.textContent = 'Promoter attribution applied. The server will show any separately eligible seller discount.';
    } catch (error) { status.textContent = error.message; }
  });

  $('#goToCheckout')?.addEventListener('click', () => {
    if (!entries().length) {
      showToast('Add at least one item before checkout');
      return;
    }
    if (location.pathname !== '/checkout') { location.assign('/checkout'); return; }
    startCheckout(true);
  });

  $('#checkoutDetailsForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!entries().length) return setStep(1);
    if (!validateCheckout()) return;
    const data = checkoutData();
    try {
      const response = await fetch('/api/v1/checkout/review', {
        method: 'POST', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ deliveryMethod: data.delivery, paymentMethod: data.payment, city: data.city, pickupPointId: data.pickupPointId,
          sharedDelivery: sharedChosen(), contact: contactData(data), rewardPublicId: $('#checkoutReward')?.value || '', ...addressSource(), ...(data.gift ? { gift: data.gift } : {}) })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error?.message || 'Checkout review failed.');
      checkoutReview = payload;
      displayCurrency = payload.totals?.currency || displayCurrency;
      orderIdempotencyKey = (crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`).replace(/[^a-zA-Z0-9-]/g, '');
      buildConfirmation();
      const factor = ['UGX', 'RWF'].includes(displayCurrency) ? 1 : 100;
      if (payload.totals) {
        $$('[data-total-subtotal]').forEach(element => { element.textContent = money(payload.totals.subtotalMinor / factor); });
        $$('[data-total-shipping]').forEach(element => { element.textContent = payload.totals.shippingMinor ? money(payload.totals.shippingMinor / factor) : 'Free'; });
        $$('[data-total-discount]').forEach(element => { element.textContent = `−${money((payload.totals.discountMinor || 0) / factor)}`; });
        $$('[data-total-final]').forEach(element => { element.textContent = money(payload.totals.totalMinor / factor); });
        $$('.discount-summary-row').forEach(row => { row.hidden = !(payload.totals.discountMinor || 0); });
      }
      setStep(3);
    } catch (error) { showToast(error.message || 'Checkout review failed.', { type: 'error' }); }
  });

  document.addEventListener('change', event => {
    if (event.target.matches('input[name="delivery"], input[name="payment"]')) { checkoutReview = null; updateChoiceStyles(); renderSharedOffer(); }
    if (event.target.matches('#checkoutShared')) checkoutReview = null;
    if (event.target.matches('#checkoutCity')) loadCheckoutOptions();
    if (event.target.matches('#checkoutSavedAddress')) {
      fillSavedAddress(savedAddresses.find(row => row.id === event.target.value));
      checkoutReview = null;
      loadCheckoutOptions();
    }
    if (event.target.matches('#checkoutReward, #checkoutPickupPoint')) checkoutReview = null;
    if (event.target.matches('#checkoutPickupPoint')) updateChoiceStyles();
  });
  $('#checkoutDetailsForm')?.addEventListener('input', event => {
    checkoutReview = null;
    if (event.target.matches('#checkoutName, #checkoutPhone, #checkoutAddress, #checkoutCity, #checkoutNote')) $('#checkoutSavedAddress').value = '';
  });


  $('#placeOrderButton')?.addEventListener('click', async () => {
    const error = $('#confirmError');
    error.textContent = '';
    if (!$('#confirmTerms')?.checked) { error.textContent = 'Confirm the order details and marketplace terms first.'; return; }
    if (!checkoutReview?.checkoutId) { error.textContent = 'Checkout review expired. Return to Checkout and review again.'; return; }
    const data = checkoutData();
    const button = $('#placeOrderButton');
    button.disabled = true;
    try {
      const response = await fetch('/api/v1/orders', {
        method: 'POST', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({
          checkoutId: checkoutReview.checkoutId,
          idempotencyKey: orderIdempotencyKey,
          deliveryMethod: data.delivery,
          paymentMethod: data.payment,
          sharedDelivery: sharedChosen(),
          whatsappUpdates: Boolean($('#checkoutWhatsapp')?.checked) && !giftOn(),
          city: data.city,
          pickupPointId: data.pickupPointId,
          contact: contactData(data),
          rewardPublicId: $('#checkoutReward')?.value || '',
          ...addressSource(),
          ...(data.gift ? { gift: data.gift } : {})
        })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error?.message || 'Order could not be created.');
      if (!sharedPrefill()) rememberCheckout(data);
      try { sessionStorage.removeItem(prefillKey); } catch { /* Storage is optional. */ }
      // The order transaction consumes only its reviewed cart. A second DELETE
      // here could erase products added in another tab after that commit.
      await window.ClassicMartCart?.refresh?.().catch(() => {});
      const paymentKey = (crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`).replace(/[^a-zA-Z0-9-]/g, '');
      const paymentResponse = await fetch(`/api/v1/orders/${encodeURIComponent(payload.order.id)}/payment-intents`, {
        method: 'POST', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ idempotencyKey: paymentKey })
      });
      const paymentPayload = await paymentResponse.json().catch(() => ({}));
      if (!paymentResponse.ok) {
        location.href = `/track-order?order=${encodeURIComponent(payload.order.id)}&payment=retry`;
        return;
      }
      if (paymentPayload.payment?.checkoutUrl) {
        location.href = paymentPayload.payment.checkoutUrl;
        return;
      }
      location.href = `/track-order?order=${encodeURIComponent(payload.order.id)}`;
    } catch (orderError) {
      error.textContent = orderError.message || 'Order could not be created.';
      button.disabled = false;
    }
  });

  // "Ask someone to pay": turn this cart into a link for WhatsApp or SMS.
  $('#cartShareDeliver')?.addEventListener('change', event => {
    const fields = $('#cartShareDeliverFields');
    if (!fields) return;
    fields.hidden = !event.target.checked;
    const saved = readRemembered() || {};
    for (const [id, key] of [['#cartSharePhone', 'phone'], ['#cartShareCity', 'city'], ['#cartShareAddress', 'address']]) {
      const input = $(id);
      if (input && !input.value && typeof saved[key] === 'string') input.value = saved[key].slice(0, 240);
    }
    if (!$('#cartShareName').value && typeof saved.name === 'string') $('#cartShareName').value = saved.name.slice(0, 60);
  });
  $('#cartShareForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const status = $('#cartShareStatus');
    const button = $('#cartShareButton');
    if (!entries().length) { status.textContent = 'Add something to your cart first.'; return; }
    const name = $('#cartShareName').value.trim();
    const deliver = $('#cartShareDeliver').checked;
    const body = {
      requesterName: name,
      message: $('#cartShareMessage').value.trim(),
      deliverTo: deliver ? { fullName: name, phone: $('#cartSharePhone').value.trim(), city: $('#cartShareCity').value.trim(), address: $('#cartShareAddress').value.trim(), note: '' } : null,
    };
    button.disabled = true;
    status.textContent = 'Creating your link…';
    try {
      const response = await fetch('/api/v1/cart/share', {
        method: 'POST', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': window.ClassicMartCart?.getCsrfToken?.() || csrfToken },
        body: JSON.stringify(body),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error?.message || 'The link could not be created.');
      const url = new URL(payload.shared.path, location.origin).href;
      const text = `${name ? `${name} here. ` : ''}${body.message ? `${body.message} ` : ''}Could you pay for my Classic Mart cart? ${url}`;
      $('#cartShareLink').value = url;
      $('#cartShareWhatsapp').href = `https://wa.me/?text=${encodeURIComponent(text)}`;
      const native = $('#cartShareNative');
      if (native) {
        native.hidden = !navigator.share;
        native.onclick = () => navigator.share({ title: 'Please pay for my cart', text, url }).catch(() => {});
      }
      $('#cartShareResult').hidden = false;
      status.textContent = 'Link ready. Send it to the person who will pay.';
    } catch (error) {
      status.textContent = error.message;
    } finally { button.disabled = false; }
  });
  $('#cartShareCopy')?.addEventListener('click', async () => {
    const input = $('#cartShareLink');
    try { await navigator.clipboard.writeText(input.value); $('#cartShareStatus').textContent = 'Link copied.'; }
    catch { input.select(); $('#cartShareStatus').textContent = 'Select the link and copy it.'; }
  });

  $('#checkoutRemember')?.addEventListener('change', event => {
    if (!event.target.checked) { try { localStorage.removeItem(rememberKey); } catch { /* Storage is optional. */ } }
  });

  // A paid-off pay-in-parts plan arrives with ?pay=wallet: the wallet is chosen for them.
  let paidOffPlan = false;
  try { paidOffPlan = new URLSearchParams(window.location?.search || '').get('pay') === 'wallet'; } catch { paidOffPlan = false; }
  if (paidOffPlan) {
    const wallet = document.querySelector('input[name="payment"][value="wallet"]');
    if (wallet && !wallet.disabled) wallet.checked = true;
  }

  try {
    updateChoiceStyles();
    renderCartItems();
    renderRecommendations();
  } catch (error) {
    console.error('Classic Mart cart render recovery:', error);
    const count = $('#cartPageCount');
    if (count) count.textContent = '0 items in your cart';
    const empty = $('#cartEmptyPage');
    if (empty) empty.hidden = false;
  }
  loadCatalog().catch(error => console.warn('Cart catalogue recovery:', error));
  if (document.body.dataset.checkoutEntry === 'true') startCheckout();
})();
