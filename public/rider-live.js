(() => {
  'use strict';
  // Rider side of live delivery: while the parcel is with the rider, this
  // page sends the phone's location so the buyer can follow it. It sends at
  // most every 15 seconds (sooner after a real move) and keeps the screen on.
  const box = document.querySelector('[data-rider-live]');
  if (!box) return;
  const shipment = box.dataset.shipment;
  const button = box.querySelector('[data-rider-live-toggle]');
  const status = box.querySelector('[data-rider-live-status]');
  const KEY = `classic-mart:rider-live:${shipment}`;
  const csrf = () => document.querySelector('meta[name="csrf-token"]')?.content || '';
  let watchId = null, lastSent = null, lastAt = 0, sending = false, wakeLock = null;

  const remember = on => { try { on ? localStorage.setItem(KEY, '1') : localStorage.removeItem(KEY); } catch { /* optional */ } };
  const remembered = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
  const say = text => { if (status) status.textContent = text; };
  const distanceM = (a, b) => {
    const rad = value => value * Math.PI / 180;
    const x = rad(b.lng - a.lng) * Math.cos(rad((a.lat + b.lat) / 2)), y = rad(b.lat - a.lat);
    return Math.sqrt(x * x + y * y) * 6_371_000;
  };
  async function post(path, body) {
    const response = await fetch(path, { method: 'POST', credentials: 'same-origin',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrf() }, body: JSON.stringify(body || {}) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) { const error = new Error(payload.error?.message || 'Your location could not be sent.'); error.status = response.status; throw error; }
    return payload;
  }
  async function keepScreenOn() {
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
  }
  async function send(position) {
    const here = { lat: position.coords.latitude, lng: position.coords.longitude };
    const now = Date.now();
    if (sending || (lastSent && now - lastAt < 15_000 && distanceM(lastSent, here) < 60)) return;
    sending = true;
    try {
      await post(`/delivery/jobs/${encodeURIComponent(shipment)}/location`, { ...here, accuracy: Math.round(position.coords.accuracy || 0),
        heading: Number.isFinite(position.coords.heading) ? position.coords.heading : null, speed: Number.isFinite(position.coords.speed) ? position.coords.speed : null });
      lastSent = here; lastAt = now;
      say(`Sharing with the buyer. Last sent ${new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Keep this page open while you ride.`);
    } catch (error) {
      say(error.message);
      if (error.status === 409 || error.status === 403 || error.status === 404) stop({ tellServer: false });
    } finally { sending = false; }
  }
  function render() {
    const on = watchId !== null;
    button.textContent = on ? 'Stop sharing' : 'Share live location';
    button.setAttribute('aria-pressed', String(on));
  }
  function start() {
    if (!navigator.geolocation) { say('This phone cannot share its location.'); return; }
    say('Finding your location…');
    watchId = navigator.geolocation.watchPosition(send, error => {
      say(error.code === 1 ? 'Location is blocked for this site. Allow it in your browser settings to share.' : 'Waiting for a location signal…');
      if (error.code === 1) stop({ tellServer: false });
    }, { enableHighAccuracy: true, maximumAge: 10_000, timeout: 30_000 });
    remember(true);
    keepScreenOn();
    render();
  }
  function stop({ tellServer = true } = {}) {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null; lastSent = null;
    remember(false);
    wakeLock?.release?.().catch(() => {}); wakeLock = null;
    if (tellServer) post(`/delivery/jobs/${encodeURIComponent(shipment)}/location/stop`).then(() => say('Sharing stopped.')).catch(error => say(error.message));
    render();
  }
  button?.addEventListener('click', () => (watchId === null ? start() : stop()));
  // The screen lock is dropped when the page is hidden; take it again on return.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && watchId !== null) keepScreenOn(); });
  // After a form on this page reloads it, sharing carries on by itself.
  if (remembered()) start(); else render();
})();
