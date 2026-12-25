(() => {
  'use strict';
  // A gift's receiver chooses where and when. No account and no prices.
  const form = document.querySelector('#giftForm');
  if (!form) return;
  const status = form.querySelector('[data-gift-status]');
  const locationStatus = form.querySelector('[data-gift-location]');
  const csrfToken = document.querySelector('#giftCsrf')?.value || '';
  let pin = null;

  form.querySelector('[data-gift-locate]')?.addEventListener('click', event => {
    const button = event.currentTarget;
    if (!navigator.geolocation) { if (locationStatus) locationStatus.textContent = 'This browser cannot share a location. Type a landmark instead.'; return; }
    if (locationStatus) locationStatus.textContent = 'Finding you…';
    button.disabled = true;
    navigator.geolocation.getCurrentPosition(position => {
      button.disabled = false;
      const round = value => Math.round(value * 100000) / 100000;
      pin = { lat: round(position.coords.latitude), lng: round(position.coords.longitude), accuracy: Math.max(1, Math.round(position.coords.accuracy || 0)) };
      if (locationStatus) locationStatus.textContent = `Location pinned (within about ${pin.accuracy} m). The rider gets a map link.`;
    }, error => {
      button.disabled = false;
      if (locationStatus) locationStatus.textContent = error?.code === 1 ? 'Location permission was declined. Type a landmark instead.' : 'Your location could not be found. Type a landmark instead.';
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const value = name => form.elements.namedItem(name)?.value.trim() || '';
    if (!value('address') && value('landmark').length < 2) {
      if (status) status.textContent = 'Add the address or the nearest landmark.';
      form.elements.namedItem('address')?.focus();
      return;
    }
    const day = form.elements.namedItem('day');
    if (!day?.value || !day.checkValidity()) { day?.reportValidity(); day?.focus(); return; }
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    if (status) status.textContent = '';
    try {
      const response = await fetch(`/api/v1/gifts/${encodeURIComponent(form.dataset.token)}`, {
        method: 'POST', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ address: value('address'), landmark: value('landmark'), day: value('day'), window: value('window') || 'any',
          otherPhone: value('otherPhone'), riderNote: value('riderNote'), optionRequest: value('optionRequest'), ...(pin ? { pin } : {}) }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error?.message || 'That did not work. Try again.');
      location.reload();
    } catch (error) {
      button.disabled = false;
      if (status) status.textContent = error.message;
    }
  });
})();
