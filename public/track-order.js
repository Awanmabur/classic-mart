(() => {
  'use strict';
  const form = document.querySelector('#trackPageForm');
  const input = document.querySelector('#trackPageInput');
  const identityInput = document.querySelector('#trackIdentity');
  const result = document.querySelector('#trackingPageResult');
  const status = form?.querySelector('.form-status');
  const csrfInput = document.querySelector('#trackCsrf');
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[char]);
  let csrfToken = csrfInput?.value || '';
  let currentOrderId = '';

  function money(minor, currency) {
    const zeroDecimal = ['UGX', 'RWF'].includes(currency);
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'UGX', maximumFractionDigits: zeroDecimal ? 0 : 2 }).format(zeroDecimal ? Number(minor || 0) : Number(minor || 0) / 100);
  }
  function paymentAction(order) {
    if (!order.canMutate || !['pending_payment', 'payment_failed'].includes(order.status)) return '';
    return `<button class="text-button tracking-pay-button" data-pay-order="${escapeHtml(order.id)}" type="button">${order.paymentMethod === 'cod' ? 'Confirm COD order' : 'Continue secure payment'}</button>`;
  }
  function cancellationAction(order) {
    if (!order.canMutate || !['pending_payment','payment_failed','confirmed','paid'].includes(order.status)) return '';
    const label = order.status === 'paid' ? 'Cancel & request refund' : 'Cancel order';
    return `<button class="text-button tracking-cancel-button" data-cancel-order="${escapeHtml(order.id)}" type="button">${label}</button>`;
  }
  function stepUpAction(order) {
    if (order.canMutate) return '';
    return `<button class="text-button" data-step-up-order="${escapeHtml(order.id)}" type="button">Verify for payment, cancellation & delivery OTP</button>`;
  }
  function lifecycleSummary(order) {
    const parts = [
      `Payment: ${String(order.paymentState || 'unpaid').replaceAll('_', ' ')}`,
      `Fulfilment: ${String(order.fulfillmentState || 'unfulfilled').replaceAll('_', ' ')}`,
    ];
    if (order.returnState && order.returnState !== 'none') parts.push(`Return: ${String(order.returnState).replaceAll('_', ' ')}`);
    if (order.refundState && order.refundState !== 'none') parts.push(`Refund: ${String(order.refundState).replaceAll('_', ' ')}`);
    if (order.cancellationState && order.cancellationState !== 'none') parts.push(`Cancellation: ${String(order.cancellationState).replaceAll('_', ' ')}`);
    return parts.map(escapeHtml).join(' · ');
  }
  // Shared delivery with neighbours: the day of the shared trip.
  function sharedTrip(order) {
    const day = String(order.sharedDelivery?.runDate || '');
    const [year, month, date] = day.split('-').map(Number);
    if (!year || !month || !date) return '';
    let label = day;
    try { label = new Intl.DateTimeFormat(document.documentElement.lang || 'en', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(Date.UTC(year, month - 1, date))); } catch { /* The plain date is shown. */ }
    return `<p class="tracking-shared-trip"><img alt="" src="/assets/icons/truck-fast.svg"/> <span>Shared delivery with neighbours on ${escapeHtml(label)}</span></p>`;
  }
  // Collection at a neighbourhood shop: where to go, and the buyer's code once the parcel is there.
  function collectionCard(order) {
    const collection = order.collection;
    if (!collection?.agent) return '';
    const shop = collection.agent;
    const where = `<strong>${escapeHtml(shop.name)}</strong><br>${escapeHtml(shop.address)}, ${escapeHtml(shop.city)}${shop.openingHours ? `<br><small>Open ${escapeHtml(shop.openingHours)}</small>` : ''}${shop.phone ? `<br><a class="plain-link" href="tel:${escapeHtml(shop.phone)}">${escapeHtml(shop.phone)}</a>` : ''}`;
    let state;
    if (collection.collectedAt) state = '<p><strong>Collected.</strong> Thank you for shopping with Classic Mart.</p>';
    else if (collection.readyAt && collection.code) state = `<p><strong>Your order is ready to collect.</strong> Show this code at the shop:</p><p class="tracking-collection-code" translate="no">${escapeHtml(collection.code)}</p><p><small>Only give this code to the shop when you have your parcel in your hands.</small></p>`;
    else if (collection.readyAt) state = '<p><strong>Your order is ready to collect.</strong> Verify above to see your collection code.</p>';
    else state = '<p>We will send you a collection code when your parcel reaches the shop.</p>';
    return `<div class="tracking-detail-block tracking-collection"><h3>Collect from a neighbourhood shop</h3><p>${where}</p>${state}</div>`;
  }
  function itemProgress(order) {
    const rows = (order.items || []).map(item => {
      const delivered = Number(item.deliveredQuantity || 0);
      const returned = Number(item.returnedQuantity || 0);
      const refunded = Number(item.refundedQuantity || 0);
      const givenBack = Number(item.doorReturnedQuantity || 0);
      return `<li><strong>${escapeHtml(item.title)}</strong>${item.variant ? ` · ${escapeHtml(item.variant)}` : ''}${item.sku ? ` · ${escapeHtml(item.sku)}` : ''}<br><small>ordered ${escapeHtml(item.quantity)} · delivered ${escapeHtml(delivered)} · returned ${escapeHtml(returned)} · refunded ${escapeHtml(refunded)}${givenBack ? ` · given back at the door ${escapeHtml(givenBack)}` : ''}</small>${item.doorTrial && !givenBack ? '<br><span class="cm-cart-door-trial">Try at the door</span>' : ''}</li>`;
    }).join('');
    return rows ? `<div class="tracking-detail-block"><h3>Item progress</h3><ul>${rows}</ul></div>` : '';
  }
  function sellerShipmentProgress(order) {
    const rows = (order.sellerShipments || []).map(row => `<li><strong>${escapeHtml(row.storeId)}</strong> · ${escapeHtml(String(row.status).replaceAll('_', ' '))}<br><small>${escapeHtml(row.sellerOrderId)} · parcel ${escapeHtml(row.parcelId)} · ${escapeHtml(row.quantity)} item(s)</small></li>`).join('');
    return rows ? `<div class="tracking-detail-block"><h3>Seller shipments</h3><ul>${rows}</ul></div>` : '';
  }
  function financialDocuments(order) {
    const rows = (order.documents || []).map(doc => `<a class="text-button" href="${escapeHtml(doc.href)}">${escapeHtml(String(doc.type).replaceAll('_', ' '))} · ${escapeHtml(doc.number)}</a>`).join('');
    return rows ? `<div class="tracking-detail-block"><h3>Financial documents</h3>${rows}</div>` : `<a class="text-button" href="/orders/${encodeURIComponent(order.id)}/receipt">View receipt</a>`;
  }
  // Keep the order on WhatsApp and reach support there: most shoppers already
  // live in WhatsApp, so the tracking link is one tap away later.
  function whatsappActions(order) {
    const trackUrl = new URL(`/track-order?order=${encodeURIComponent(order.id)}`, location.origin).href;
    const keep = `My Classic Mart order ${order.id}. Track it here: ${trackUrl}`;
    const help = `Hello Classic Mart, I need help with order ${order.id}.`;
    return `<div class="tracking-detail-block tracking-whatsapp"><h3>Updates on WhatsApp</h3><a class="text-button" href="https://wa.me/?text=${encodeURIComponent(keep)}" target="_blank" rel="noopener noreferrer">Save this order to WhatsApp</a><a class="text-button" href="https://wa.me/256781977217?text=${encodeURIComponent(help)}" target="_blank" rel="noopener noreferrer">Ask about it on WhatsApp</a></div>`;
  }
  function verificationCard(orderId, purpose, destination = '') {
    const action = purpose === 'mutate' ? 'sensitive order actions' : 'tracking access';
    if (result) result.innerHTML = `<span class="tracking-icon"><img alt="" src="/assets/icons/box.svg"/></span><div><h2>Verify ${escapeHtml(orderId)}</h2><p>Enter the six-digit code sent to ${escapeHtml(destination || 'the order email address')} for ${escapeHtml(action)}.</p><form data-order-code-form><label>Verification code<input inputmode="numeric" autocomplete="one-time-code" maxlength="6" minlength="6" pattern="[0-9]{6}" data-order-code required></label><input type="hidden" data-order-purpose value="${escapeHtml(purpose)}"><button class="text-button" type="submit">Verify code</button></form></div>`;
  }
  async function requestChallenge(orderId, purpose = 'read') {
    const identity = identityInput?.value?.trim() || '';
    if (!identity) throw new Error('Enter the order email or phone first.');
    const response = await fetch(`/api/v1/orders/${encodeURIComponent(orderId)}/tracking-challenge`, {
      method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ identity, purpose }),
    });
    const payload = await response.json();
    csrfToken = payload.csrfToken || csrfToken;
    if (!response.ok) throw new Error(payload.error?.message || 'Verification code could not be sent.');
    verificationCard(orderId, purpose, payload.challenge?.destination || '');
    if (status) status.textContent = `Verification code sent to ${payload.challenge?.destination || 'the order email address'}.`;
  }
  async function verifyChallenge(orderId, code, purpose) {
    const response = await fetch(`/api/v1/orders/${encodeURIComponent(orderId)}/tracking-verify`, {
      method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ code, purpose }),
    });
    const payload = await response.json();
    csrfToken = payload.csrfToken || csrfToken;
    if (!response.ok) throw new Error(payload.error?.message || 'Verification failed.');
    await load(orderId, { requestChallengeOnUnauthorized: false });
  }
  // Offer phone alerts while the order still has somewhere to go.
  function phoneAlerts(order) {
    const finished = ['delivered', 'cancelled', 'refunded'].includes(String(order.status)) || ['delivered', 'cancelled'].includes(String(order.fulfillmentState || ''));
    return finished ? '' : `<div data-phone-alerts data-order-id="${escapeHtml(order.id)}" hidden></div>`;
  }
  // ---------- Live delivery: the rider, where they are, and the photo at the door ----------
  let liveTimer = null, liveOrder = '';
  const ICONS = {
    rider: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5.5" cy="17.5" r="3"/><circle cx="18.5" cy="17.5" r="3"/><path d="M15 6h2l3 7.5M5.5 17.5 9 10h6l3.5 7.5M12 10 10 6H7"/></svg>',
    phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg>',
  };
  const TRANSPORT = { bicycle: 'Bicycle', motorcycle: 'Motorcycle', car: 'Car', van: 'Van', truck: 'Truck' };
  function liveMap(location, destination) {
    // A simple picture, not a street map: your pin in the middle and the rider
    // in their real direction, closer as they get nearer.
    const home = { x: 160, y: 95 };
    let rider = { x: 60, y: 95 }, line = '';
    if (destination) {
      const rad = value => value * Math.PI / 180;
      const dx = rad(location.lng - destination.lng) * Math.cos(rad(destination.lat)), dy = rad(location.lat - destination.lat);
      const km = Math.sqrt(dx * dx + dy * dy) * 6371;
      const reach = Math.min(80, 18 + 22 * Math.log2(1 + km));
      const angle = Math.atan2(dx, dy);
      rider = { x: home.x + Math.sin(angle) * reach, y: home.y - Math.cos(angle) * reach * 0.9 };
      line = `<path d="M${rider.x.toFixed(1)} ${rider.y.toFixed(1)} L${home.x} ${home.y}" stroke="#16834d" stroke-width="3" stroke-dasharray="6 6" stroke-linecap="round" fill="none"/>`;
    }
    const pin = destination ? `<g transform="translate(${home.x - 12} ${home.y - 30})"><path d="M12 0a10 10 0 0 0-10 10c0 7.5 10 20 10 20s10-12.5 10-20A10 10 0 0 0 12 0z" fill="#ff6500"/><circle cx="12" cy="10" r="4" fill="#fff"/></g>` : '';
    return `<svg class="cm-delivery-map" viewBox="0 0 320 190" role="img" aria-label="Where your rider is now"><defs><pattern id="cmGrid" width="32" height="32" patternUnits="userSpaceOnUse"><path d="M32 0H0V32" fill="none" stroke="#d3e4d9" stroke-width="1"/></pattern></defs><rect width="320" height="190" fill="url(#cmGrid)"/>${line}${pin}<circle class="cm-delivery-pulse" cx="${rider.x.toFixed(1)}" cy="${rider.y.toFixed(1)}" r="16" fill="#16834d"/><circle cx="${rider.x.toFixed(1)}" cy="${rider.y.toFixed(1)}" r="9" fill="#16834d" stroke="#fff" stroke-width="3"/></svg>`;
  }
  function ago(at) {
    const minutes = Math.round((Date.now() - new Date(at).getTime()) / 60_000);
    return minutes < 1 ? 'Updated just now' : minutes === 1 ? 'Updated 1 min ago' : `Updated ${minutes} min ago`;
  }
  function liveCard(delivery) {
    if (delivery.rider && ['picked_up', 'in_transit'].includes(delivery.status)) {
      const rider = delivery.rider;
      const vehicle = [TRANSPORT[rider.transport] || '', rider.vehicle].filter(Boolean).map(part => `<span>${escapeHtml(part)}</span>`).join(' · ');
      const call = /^\+?[0-9 ()-]{6,20}$/.test(rider.phone || '') ? `<a class="cm-delivery-call" href="tel:${escapeHtml(rider.phone.replace(/[^0-9+]/g, ''))}">${ICONS.phone}<span>Call ${escapeHtml(rider.name)}</span></a>` : '';
      const where = delivery.location
        ? `${liveMap(delivery.location, delivery.destination)}${delivery.etaMinutes ? `<div class="cm-delivery-eta"><strong>About ${escapeHtml(delivery.etaMinutes)} min away</strong><span>${escapeHtml(delivery.distanceKm)} km from your pin</span></div>` : ''}<div class="cm-delivery-meta"><span>${ago(delivery.location.at)}</span><a href="https://www.google.com/maps?q=${encodeURIComponent(`${delivery.location.lat},${delivery.location.lng}`)}" target="_blank" rel="noopener noreferrer">Open in Maps</a></div>`
        : '<p>Live location appears here when the rider shares it.</p>';
      return `<h3>Your rider is on the way</h3><div class="cm-delivery-rider"><span class="cm-delivery-rider-icon">${ICONS.rider}</span><div><strong>${escapeHtml(rider.name)}</strong>${vehicle ? `<p>${vehicle}</p>` : ''}</div>${call}</div>${where}`;
    }
    if (delivery.status === 'delivered' && delivery.photo) {
      return `<h3>Delivered</h3><img class="cm-delivery-photo" src="${escapeHtml(delivery.photo.href)}" alt="Photo taken at delivery" loading="lazy"><p>Photo taken at delivery</p>`;
    }
    return '';
  }
  async function refreshLive(orderId) {
    clearTimeout(liveTimer);
    const slot = result?.querySelector('[data-delivery-live]');
    if (!slot || orderId !== liveOrder) return;
    let next = null;
    try {
      const response = await fetch(`/api/v1/orders/${encodeURIComponent(orderId)}/delivery-live`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      const payload = await response.json().catch(() => ({}));
      if (response.ok && orderId === liveOrder) {
        const html = liveCard(payload.delivery || {});
        slot.hidden = !html;
        if (html) slot.innerHTML = html;
        next = payload.delivery?.refreshSeconds || null;
      }
    } catch { next = 60; }
    // Keeps going only while the rider is on the way; pauses in a hidden tab.
    if (next && orderId === liveOrder) liveTimer = setTimeout(() => (document.hidden ? null : refreshLive(orderId)), next * 1000);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && liveOrder) refreshLive(liveOrder); });
  // A gift: the link to send, and whether the receiver has chosen where and when.
  function giftCard(order) {
    const gift = order.gift;
    if (!gift || ['cancelled', 'refunded', 'expired'].includes(String(order.status))) return '';
    const link = gift.link ? new URL(gift.link, location.origin).href : '';
    const say = text => window.ClassicMartLanguage?.translate?.(text) || text;
    const invite = `${say(`${gift.from} sent you a gift on Classic Mart. Choose where and when to receive it:`)} ${link}`;
    const state = gift.status === 'confirmed'
      ? `<p><span>${escapeHtml(gift.firstName)} chose:</span> <strong>${escapeHtml(gift.when)}</strong></p>`
      : `<p>Send this link to ${escapeHtml(gift.firstName)}. They choose where and when, and never see the price.</p>`;
    const share = link ? `<div class="cm-gift-share"><a class="cm-gift-whatsapp" href="https://wa.me/?text=${encodeURIComponent(invite)}" target="_blank" rel="noopener noreferrer">Send on WhatsApp</a><button type="button" class="text-button" data-gift-copy="${escapeHtml(link)}">Copy link</button></div>` : '';
    return `<section class="cm-gift-card" data-gift-card><h3>A gift for ${escapeHtml(gift.firstName)}</h3>${state}${share}</section>`;
  }
  document.addEventListener('click', async event => {
    const copy = event.target.closest?.('[data-gift-copy]');
    if (!copy) return;
    try { await navigator.clipboard.writeText(copy.dataset.giftCopy); copy.textContent = window.ClassicMartLanguage?.translate?.('Link copied') || 'Link copied'; }
    catch { if (status) status.textContent = copy.dataset.giftCopy; }
  });

  function deliveryLive(order) {
    if (!order.shipment || ['cancelled', 'refunded'].includes(String(order.status))) return '';
    return `<section class="cm-delivery-live" data-delivery-live aria-live="polite" hidden></section>`;
  }

  async function load(orderId, { requestChallengeOnUnauthorized = true } = {}) {
    if (!orderId) return;
    currentOrderId = orderId;
    if (status) status.textContent = 'Checking order…';
    try {
      const response = await fetch(`/api/v1/orders/${encodeURIComponent(orderId)}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      const payload = await response.json();
      csrfToken = payload.csrfToken || csrfToken;
      if (!response.ok) {
        if (response.status === 401 && payload.error?.code === 'ORDER_TRACKING_VERIFICATION_REQUIRED' && requestChallengeOnUnauthorized) {
          await requestChallenge(orderId, 'read');
          return;
        }
        throw new Error(payload.error?.message || 'Order could not be found.');
      }
      const order = payload.order;
      const stateLabel = order.displayStatus || String(order.status).replaceAll('_', ' ');
      if (result) result.innerHTML = `<span class="tracking-icon"><img alt="" src="/assets/icons/box.svg"/></span><div><h2>${escapeHtml(order.id)}</h2><p><strong>${escapeHtml(stateLabel)}</strong> · ${escapeHtml(order.items.length)} item(s) · ${escapeHtml(money(order.totals.totalMinor, order.totals.currency))}</p><p><small>${lifecycleSummary(order)}</small></p>${sharedTrip(order)}${collectionCard(order)}${giftCard(order)}${deliveryLive(order)}${phoneAlerts(order)}${paymentAction(order)}${cancellationAction(order)}${stepUpAction(order)}${financialDocuments(order)}${whatsappActions(order)}${order.isGuest ? `<a class="text-button" href="/signup?next=${encodeURIComponent(`/track-order?order=${order.id}`)}">Create account & keep this order</a>` : ''}${order.shipment ? `<p><strong>Root delivery:</strong> ${escapeHtml(String(order.shipment.status).replaceAll('_',' '))}${order.shipment.deliveryCode ? ` · Delivery OTP: <b>${escapeHtml(order.shipment.deliveryCode)}</b>` : ''}</p>` : ''}${sellerShipmentProgress(order)}${itemProgress(order)}<div class="tracking-timeline"><h3>Order timeline</h3>${(order.timeline || []).map(event => `<p><b>${escapeHtml(event.message)}</b><small>${escapeHtml(new Date(event.at).toLocaleString())}</small></p>`).join('')}</div></div>`;
      window.ClassicMartPhoneAlerts?.mountAll?.(result);
      liveOrder = order.id;
      refreshLive(order.id);
      if (status) status.textContent = order.canMutate ? 'Order found. Sensitive actions are verified.' : 'Order found. Tracking access is read-only.';
    } catch (error) {
      if (status) status.textContent = error.message;
      if (result) result.innerHTML = `<span class="tracking-icon"><img alt="" src="/assets/icons/box.svg"/></span><div><h2>Order not available</h2><p>${escapeHtml(error.message)}</p></div>`;
    }
  }
  async function continuePayment(orderId, button) {
    button.disabled = true;
    try {
      const idempotencyKey = (crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`).replace(/[^a-zA-Z0-9-]/g, '');
      const response = await fetch(`/api/v1/orders/${encodeURIComponent(orderId)}/payment-intents`, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify({ idempotencyKey }) });
      const payload = await response.json(); if (!response.ok) throw new Error(payload.error?.message || 'Payment could not be started.');
      if (payload.payment?.checkoutUrl) { location.href = payload.payment.checkoutUrl; return; }
      await load(orderId, { requestChallengeOnUnauthorized: false });
    } catch (error) { if (status) status.textContent = error.message; button.disabled = false; }
  }
  async function cancelTrackedOrder(orderId, button) {
    if (!window.ClassicMartRecordActions?.confirm) {
      if (status) status.textContent = 'Confirmation is unavailable. Reload this page before cancelling the order.';
      return;
    }
    const accepted = await window.ClassicMartRecordActions?.confirm({ title: 'Cancel this order?',
      message: 'Cancel before carrier pickup? Paid online orders will request a provider refund.',
      confirmLabel: 'Continue', opener: button });
    if (!accepted || !button.isConnected || button.disabled) return;
    button.disabled = true;
    try {
      const response = await fetch(`/api/v1/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify({ reason: 'Customer cancelled from order tracking' }) });
      const payload = await response.json(); if (!response.ok) throw new Error(payload.error?.message || 'Order could not be cancelled.');
      await load(orderId, { requestChallengeOnUnauthorized: false });
    } catch (error) { if (status) status.textContent = error.message; button.disabled = false; }
  }

  result?.addEventListener('click', async event => {
    const pay = event.target.closest('[data-pay-order]'); if (pay) return continuePayment(pay.dataset.payOrder, pay);
    const cancel = event.target.closest('[data-cancel-order]'); if (cancel) return cancelTrackedOrder(cancel.dataset.cancelOrder, cancel);
    const step = event.target.closest('[data-step-up-order]');
    if (step) { try { step.disabled = true; await requestChallenge(step.dataset.stepUpOrder, 'mutate'); } catch (error) { if (status) status.textContent = error.message; step.disabled = false; } }
  });
  result?.addEventListener('submit', async event => {
    const codeForm = event.target.closest('[data-order-code-form]'); if (!codeForm) return;
    event.preventDefault();
    const code = codeForm.querySelector('[data-order-code]')?.value?.trim() || '';
    const purpose = codeForm.querySelector('[data-order-purpose]')?.value || 'read';
    const button = codeForm.querySelector('button[type="submit"]'); if (button) button.disabled = true;
    try { await verifyChallenge(currentOrderId, code, purpose); }
    catch (error) { if (status) status.textContent = error.message; if (button) button.disabled = false; }
  });
  form?.addEventListener('submit', event => { event.preventDefault(); load(input.value.trim()); });
  const initial = new URLSearchParams(location.search).get('order') || ''; if (initial) { input.value = initial; load(initial); }
})();
