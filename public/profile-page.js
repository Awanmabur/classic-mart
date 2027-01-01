(() => {
  'use strict';

  const byId = (id) => document.getElementById(id);
  const sellerMatch = location.pathname.match(/^\/sellers\/([^/]+)$/);
  const promoterMatch = location.pathname.match(/^\/promoters\/([^/]+)$/);
  const profileType = promoterMatch ? 'promoter' : 'seller';
  const profileId = decodeURIComponent((promoterMatch || sellerMatch)?.[1] || new URLSearchParams(location.search).get(profileType === 'seller' ? 'slug' : 'id') || '');
  let profile;
  let csrfToken = '';

  function showStatus(message) { window.ClassicMartFlash.show(message); }

  // The server renders the whole profile. Only the visitor's own follow state is added here.
  function renderFollow() {
    const follow = byId('followProfile');
    follow.setAttribute('aria-pressed', String(Boolean(profile.followed)));
    follow.querySelector('span').textContent = profile.followed ? 'Following' : 'Follow';
    follow.querySelector('img').src = `/assets/icons/${profile.followed ? 'heart.svg' : 'heart-regular.svg'}`;
  }

  function endpoint(suffix = '') {
    if (profileType === 'seller') return suffix === 'follow' ? `/api/v1/storefront/follow/${encodeURIComponent(profile.slug)}` : `/api/v1/storefront/sellers/${encodeURIComponent(profile.slug)}${suffix === 'contact' ? '/contact' : ''}`;
    return `/api/v1/storefront/promoters/${encodeURIComponent(profile.id)}${suffix === 'follow' ? '/follow' : suffix === 'contact' ? '/contact' : ''}`;
  }

  async function toggleFollow() {
    const response = await fetch(endpoint('follow'), { method: profile.followed ? 'DELETE' : 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'x-csrf-token': csrfToken } });
    if (response.status === 401) { location.href = `/login?next=${encodeURIComponent(location.pathname)}`; return; }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) { showStatus(payload.error?.message || 'Follow could not be updated.'); return; }
    profile.followed = payload.followed; renderFollow();
  }

  async function load() {
    if (!profileId) { location.replace(profileType === 'seller' ? '/sellers' : '/promoters'); return; }
    try {
      const response = await fetch(profileType === 'seller' ? `/api/v1/storefront/sellers/${encodeURIComponent(profileId)}` : `/api/v1/storefront/promoters/${encodeURIComponent(profileId)}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      const payload = await response.json(); if (!response.ok) throw new Error(payload.error?.message || `${profileType} not found.`);
      profile = payload[profileType]; csrfToken = payload.csrfToken || ''; renderFollow();
    } catch (error) { showStatus(error.message); }
  }

  byId('followProfile')?.addEventListener('click', () => { if (profile) toggleFollow(); });
  byId('shareProfile')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(location.href); showStatus('Profile link copied'); } catch { showStatus('Copy the address from your browser'); } });
  byId('profileContactForm')?.addEventListener('submit', async (event) => {
    event.preventDefault(); if (!profile) return;
    const form = event.currentTarget;
    const subject = form.querySelector('[name="subject"]')?.value.trim() || `${profileType} enquiry`;
    const message = form.querySelector('[name="message"]')?.value.trim() || '';
    const response = await fetch(endpoint('contact'), { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify({ subject, message, lang: window.ClassicMartLanguage?.current || '' }) });
    if (response.status === 401) { location.href = `/login?next=${encodeURIComponent(location.pathname)}`; return; }
    const payload = await response.json().catch(() => ({})); byId('profileContactStatus').textContent = response.ok ? `Message sent. Reference: ${payload.request.id}` : payload.error?.message || 'Message could not be sent.'; if (response.ok) form.reset();
  });
  load();
})();
