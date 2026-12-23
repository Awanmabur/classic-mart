(() => {
  'use strict';
  // Snap to sell: a seller takes one photo and Classic fills in the listing.
  // The photo is kept in this tab only, so it can be added to the saved draft.
  const PHOTO_KEY = 'cm-snap-photo';
  const PHOTO_MAX_AGE = 60 * 60 * 1000;
  const FIELDS = ['title', 'categoryPublicId', 'description', 'tags', 'variantTitle', 'sku', 'price'];

  function readPhoto() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(PHOTO_KEY) || 'null');
      if (!saved?.dataUrl || Date.now() - Number(saved.at || 0) > PHOTO_MAX_AGE) return null;
      return saved;
    } catch { return null; }
  }
  function forgetPhoto() { try { sessionStorage.removeItem(PHOTO_KEY); } catch { /* storage may be off */ } }

  async function shrink(file) {
    // Smaller uploads are quicker on mobile data; the server only needs a clear look.
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    if (!blob) throw new Error('The photo could not be prepared.');
    return blob;
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  let locale = document.documentElement.lang || 'en';
  function money(value, currency) {
    try { return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 2 }).format(value); }
    catch { return `${currency} ${value}`; }
  }

  function setupSnap(panel) {
    const form = panel.closest('form');
    const input = panel.querySelector('[data-snap-input]');
    const label = panel.querySelector('[data-snap-label]');
    const preview = panel.querySelector('[data-snap-preview]');
    const statusLine = panel.querySelector('[data-snap-status]');
    const similar = panel.querySelector('[data-snap-similar]');
    const currency = panel.dataset.snapCurrency || 'UGX';
    if (panel.dataset.snapLocale) locale = panel.dataset.snapLocale;
    if (!form || !input) return;
    panel.hidden = false;
    const status = (message, state = '') => { statusLine.textContent = message; statusLine.dataset.state = state; };

    // Seller edits always win: a field is filled only if empty or filled by an earlier snap.
    form.addEventListener('input', event => {
      const field = event.target.closest('[data-snap-filled]');
      if (field && event.isTrusted) { field.removeAttribute('data-snap-filled'); field.closest('label')?.classList.remove('snap-filled'); }
    });

    function fill(suggestion) {
      const filled = [];
      for (const name of FIELDS) {
        const field = form.elements.namedItem(name);
        const value = suggestion[name === 'price' ? 'price' : name];
        if (!field || value === null || value === undefined || value === '') continue;
        if (String(field.value || '').trim() && !field.hasAttribute('data-snap-filled')) continue;
        if (field.tagName === 'SELECT' && ![...field.options].some(option => option.value === String(value))) continue;
        field.value = String(value);
        field.setAttribute('data-snap-filled', '');
        field.closest('label')?.classList.add('snap-filled');
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
        filled.push(name);
      }
      return filled;
    }

    function showSimilar(items) {
      similar.replaceChildren();
      if (!items?.length) { similar.hidden = true; return; }
      const heading = document.createElement('p');
      heading.className = 'snap-similar-heading';
      heading.textContent = 'Similar items on Classic Mart';
      const list = document.createElement('ul');
      for (const item of items) {
        const row = document.createElement('li');
        const image = document.createElement('img');
        image.src = item.image || '/assets/product-placeholder.svg';
        image.alt = '';
        image.loading = 'lazy';
        const text = document.createElement('span');
        const name = document.createElement('strong');
        name.textContent = item.name;
        const price = document.createElement('small');
        price.textContent = money(item.price, currency);
        text.append(name, price);
        row.append(image, text);
        list.append(row);
      }
      similar.append(heading, list);
      similar.hidden = false;
    }

    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      input.disabled = true;
      panel.dataset.busy = 'true';
      status('Looking at your photo…', 'busy');
      let photo = file;
      try { photo = await shrink(file); } catch { /* Send the original if this browser cannot read it. */ }
      if (preview.src) URL.revokeObjectURL(preview.src);
      preview.src = URL.createObjectURL(photo);
      preview.hidden = false;
      try {
        const token = form.querySelector('input[name="_csrf"]')?.value || '';
        const body = new FormData();
        body.append('_csrf', token);
        body.append('image', photo, 'snap.jpg');
        const response = await fetch('/seller/products/snap', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'x-csrf-token': token }, body });
        const suggestion = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(suggestion.error?.message || 'Classic could not read this photo. Try again with the item in good light.');
        const filled = fill(suggestion);
        showSimilar(suggestion.similar);
        const range = suggestion.priceRange ? ` Similar items sell for ${money(suggestion.priceRange.low, currency)} to ${money(suggestion.priceRange.high, currency)}.` : '';
        const lead = suggestion.confidence === 'high' ? 'Done. I filled in the listing from your photo.'
          : suggestion.confidence === 'low' ? 'I made a first guess from your photo. Check the category and name carefully.'
            : suggestion.title ? 'I named and described your item, but no category fits it clearly. Choose one.'
              : 'I could not recognise this item, so I filled in only what I could. Choose a category and give it a name.';
        const priceNote = suggestion.price ? '' : ' Add your price.';
        status(`${lead}${range}${priceNote} Check every field, then press Save Product.${filled.length ? '' : ' Your own entries were kept.'}`, suggestion.confidence === 'none' ? 'warning' : 'done');
        label.textContent = 'Take another photo';
        try {
          const dataUrl = await blobToDataUrl(photo);
          if (dataUrl.length < 3_500_000) sessionStorage.setItem(PHOTO_KEY, JSON.stringify({ dataUrl, title: suggestion.title || '', at: Date.now() }));
        } catch { /* The photo can still be added by hand after saving. */ }
        form.elements.namedItem('title')?.focus({ preventScroll: true });
        form.elements.namedItem('title')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch (error) {
        status(error.message || 'Classic could not read this photo.', 'error');
      } finally {
        input.disabled = false;
        input.value = '';
        delete panel.dataset.busy;
      }
    });
  }

  // After the draft is saved, offer the same photo in its image upload.
  async function offerSavedPhoto() {
    const saved = readPhoto();
    if (!saved) return;
    const upload = document.querySelector('form[action$="/images"][enctype="multipart/form-data"]');
    const fileInput = upload?.querySelector('input[type="file"][name="image"]');
    if (!upload || !fileInput || typeof DataTransfer !== 'function') return;
    try {
      // Decoded here: the page's security policy does not allow fetching data: links.
      const [header, base64] = String(saved.dataUrl).split(',');
      const bytes = Uint8Array.from(atob(base64 || ''), character => character.charCodeAt(0));
      const blob = new Blob([bytes], { type: /^data:([^;]+)/.exec(header || '')?.[1] || 'image/jpeg' });
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], 'snap-to-sell.jpg', { type: blob.type || 'image/jpeg' }));
      fileInput.files = transfer.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    } catch { return; }
    const alt = upload.querySelector('input[name="altText"]');
    if (alt && !alt.value.trim() && saved.title) alt.value = saved.title.slice(0, 180);
    const note = document.createElement('p');
    note.className = 'snap-ready-note';
    note.setAttribute('role', 'status');
    note.textContent = 'Your photo from Snap to sell is ready. Press Upload Image to add it to this product.';
    upload.querySelector('button[type="submit"]')?.before(note);
    upload.addEventListener('submit', forgetPhoto, { once: true });
  }

  const panel = document.querySelector('[data-snap-to-sell]');
  if (panel) setupSnap(panel);
  else offerSavedPhoto();
})();
