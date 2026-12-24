(() => {
  'use strict';
  // Add Product: photos, details, price, choices and stock on one page. AI writes the
  // listing from the photos. The draft is saved first, then each photo on its own, so a
  // slow connection never loses what the seller typed.
  const MAX_PHOTOS = 10, MIN_PHOTOS = 3, AI_PHOTOS = 3, MIN_SIDE = 320;

  async function fitted(file, longest, quality) {
    // Smaller uploads are quicker on mobile data and still sharp on every screen.
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob) throw new Error('The photo could not be prepared.');
    return { blob, width: canvas.width, height: canvas.height };
  }
  const forSaving = file => fitted(file, 1600, 0.86);

  async function send(url, body, token) {
    let response;
    try {
      response = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'x-csrf-token': token }, body });
    } catch { throw new Error('The connection dropped. Check your internet and try again.'); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error?.message || (response.status === 429 ? 'Too many tries. Wait a few minutes, then try again.' : 'The site did not answer. Try again in a moment.'));
      error.status = response.status;
      throw error;
    }
    return data;
  }

  async function uploadPhoto({ href, version, token, blob, altText, position }) {
    const body = new FormData();
    body.append('_csrf', token);
    body.append('version', String(version));
    body.append('altText', altText);
    body.append('position', String(position));
    body.append('image', blob, `photo-${position + 1}.jpg`);
    return send(`${href}/images`, body, token);
  }
  const photoName = (title, index) => `${title.slice(0, 160)}${index ? `, photo ${index + 1}` : ''}`;

  function setupCreate(form) {
    const $ = selector => form.querySelector(selector);
    const field = name => form.elements.namedItem(name);
    const token = field('_csrf').value;
    const { currency, locale } = form.dataset;
    const storeVerified = form.dataset.storeVerified === 'true';
    const money = value => {
      try { return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 2 }).format(value); } catch { return `${currency} ${value}`; }
    };
    const report = (line, message, state = '') => { line.textContent = message; line.dataset.state = state; };
    const element = (tag, properties = {}, ...children) => { const node = Object.assign(document.createElement(tag), properties); node.append(...children); return node; };

    // ---- Photos ----
    const photos = [];
    const list = $('[data-photo-list]'), input = $('[data-photo-input]'), aiStatus = $('[data-ai-status]'), writeButton = $('[data-ai-write]'), similar = $('[data-ai-similar]');
    $('[data-create-photos]').hidden = false;

    function drawPhotos() {
      list.replaceChildren(...photos.map((photo, index) => {
        const row = element('li', {}, element('img', { src: photo.url, alt: `Photo ${index + 1}` }));
        if (photo.state) row.dataset.state = photo.state;
        if (!index) row.append(element('span', { className: 'create-photo-badge', textContent: 'Cover' }));
        const actions = element('div', { className: 'create-photo-actions' });
        if (index) {
          const cover = element('button', { type: 'button', textContent: 'Cover' });
          cover.setAttribute('aria-label', `Make photo ${index + 1} the cover`);
          cover.addEventListener('click', () => { photos.unshift(...photos.splice(index, 1)); drawPhotos(); });
          actions.append(cover);
        }
        const remove = element('button', { type: 'button', textContent: 'Remove' });
        remove.setAttribute('aria-label', `Remove photo ${index + 1}`);
        remove.addEventListener('click', () => { URL.revokeObjectURL(photo.url); photos.splice(index, 1); drawPhotos(); });
        actions.append(remove);
        if (!saved) row.append(actions);
        return row;
      }));
      $('[data-photo-count]').textContent = `${photos.length} of ${MAX_PHOTOS}`;
      input.closest('label').hidden = photos.length >= MAX_PHOTOS || Boolean(saved);
      writeButton.hidden = !photos.length || Boolean(saved);
      drawChecklist();
    }

    input.addEventListener('change', async () => {
      const files = [...input.files];
      input.value = '';
      const problems = [], before = photos.length;
      input.disabled = true;
      for (const file of files) {
        if (photos.length >= MAX_PHOTOS) { problems.push(`Only ${MAX_PHOTOS} photos fit. The rest were left out.`); break; }
        try {
          const { blob, width, height } = await forSaving(file);
          if (width < MIN_SIDE || height < MIN_SIDE) { problems.push(`${file.name} is too small. Use a photo of at least ${MIN_SIDE} by ${MIN_SIDE} pixels.`); continue; }
          photos.push({ blob, url: URL.createObjectURL(blob), state: '' });
        } catch { problems.push(`${file.name} could not be opened. Use a JPG or PNG photo.`); }
      }
      input.disabled = false;
      drawPhotos();
      if (problems.length) report(aiStatus, problems.join(' '), 'warning');
      // The first photos write the listing by themselves; after that the seller asks for it.
      if (!before && photos.length) await writeListing(problems);
    });

    // ---- AI listing. What the seller typed always wins over what was filled in. ----
    form.addEventListener('input', event => {
      const filled = event.target.closest('[data-snap-filled]');
      if (filled && event.isTrusted) { filled.removeAttribute('data-snap-filled'); filled.closest('label')?.classList.remove('snap-filled'); }
    });
    const untouched = control => control.hasAttribute('data-snap-filled') || !String(control.value || '').trim() || (control.name === 'variantTitle' && control.value === 'Standard');
    function fillField(control, value) {
      if (!control || value === null || value === undefined || value === '' || !untouched(control)) return false;
      if (control.tagName === 'SELECT' && ![...control.options].some(option => option.value === String(value))) return false;
      control.value = String(value);
      control.setAttribute('data-snap-filled', '');
      control.closest('label')?.classList.add('snap-filled');
      control.dispatchEvent(new Event('input', { bubbles: true }));
      control.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }

    function showSimilar(items) {
      similar.hidden = !items.length;
      similar.replaceChildren(element('p', { className: 'snap-similar-heading', textContent: 'Copied from these similar items' }),
        element('ul', {}, ...items.map(item => element('li', {}, element('img', { src: item.image || '/assets/product-placeholder.svg', alt: '', loading: 'lazy' }),
          element('span', {}, element('strong', { textContent: item.name }), element('small', { textContent: money(item.price) }))))));
    }

    const FAILURES = {
      ai_failed: 'The AI could not read your photos just now. Press “Write the listing again”, or fill in the details yourself.',
      no_item: 'The AI could not see an item to sell in these photos. Use a clear photo with the item in the middle, then press “Write the listing again”.',
    };
    let writing = false;
    async function writeListing(problems = []) {
      if (writing || !photos.length) return;
      writing = true;
      writeButton.disabled = true;
      report(aiStatus, 'AI is reading your photos. This usually takes 5 to 20 seconds.', 'busy');
      const hint = $('[data-price-hint]');
      hint.hidden = true;
      showSimilar([]);
      try {
        const body = new FormData();
        body.append('_csrf', token);
        for (const [index, photo] of photos.slice(0, AI_PHOTOS).entries()) body.append('image', (await fitted(photo.blob, 1024, 0.82)).blob, `photo-${index + 1}.jpg`);
        const listing = await send('/seller/products/snap', body, token);
        const tail = problems.length ? ` ${problems.join(' ')}` : '';
        if (listing.source === 'none') { report(aiStatus, (FAILURES[listing.reason] || 'We could not recognise this item. Fill in the details yourself.') + tail, 'warning'); return; }
        const filled = ['title', 'categoryPublicId', 'brandPublicId', 'description', 'tags', 'variantTitle', 'sku'].filter(name => fillField(field(name), listing[name]));
        for (const [key, value] of Object.entries(listing.attributes || {})) fillField(field(`attribute[${key}]`), value);
        const price = field('price');
        if (listing.source === 'catalogue') {
          fillField(price, listing.price);
          showSimilar(listing.similar || []);
          report(aiStatus, `AI is not switched on, so this was copied from similar items on Classic Mart. Check every field.${tail}`, 'warning');
        } else {
          if (listing.priceRange) {
            const { low, high } = listing.priceRange;
            hint.textContent = low === high ? `The same kind of item sells for about ${money(low)} on Classic Mart.` : `The same kind of item sells for ${money(low)} to ${money(high)} on Classic Mart.`;
            hint.hidden = false;
          }
          const lead = !filled.length ? 'AI read your photos. Everything you typed was kept.' : 'AI wrote this listing from your photos.';
          const next = [!field('categoryPublicId').value ? 'choose a category' : '', !price.value ? 'set your price' : ''].filter(Boolean).join(' and ');
          report(aiStatus, `${lead} Check it${next ? `, then ${next}` : ''}.${tail}`, listing.categoryPublicId ? 'done' : 'warning');
        }
      } catch (error) {
        report(aiStatus, error.message, 'error');
      } finally {
        writing = false;
        writeButton.disabled = false;
        drawChecklist();
      }
    }
    writeButton.addEventListener('click', () => writeListing());

    // ---- Details each category asks for ----
    const category = field('categoryPublicId'), attributeBox = $('[data-category-attributes]');
    const values = JSON.parse(attributeBox.dataset.draft || '{}');
    const requiredDetails = () => [...attributeBox.querySelectorAll('[data-required]')];
    function drawAttributes() {
      for (const control of attributeBox.querySelectorAll('[name]')) if (control.value) values[control.name] = control.value;
      const fields = JSON.parse(category.selectedOptions[0]?.dataset.attributes || '[]');
      attributeBox.replaceChildren(...fields.map(item => {
        const name = `attribute[${item.key}]`, choices = item.type === 'boolean' ? [['true', 'Yes'], ['false', 'No']] : (item.options || []).map(option => [option, option]);
        const control = ['select', 'boolean'].includes(item.type)
          ? element('select', { name }, element('option', { value: '', textContent: `Choose ${item.label.toLowerCase()}` }), ...choices.map(([value, textContent]) => element('option', { value, textContent })))
          : element('input', { name, type: item.type === 'number' ? 'number' : 'text', maxLength: 500 });
        if (item.type === 'number') control.step = 'any';
        control.value = values[name] || '';
        if (item.required) control.dataset.required = item.label;
        return element('label', {}, item.required ? `${item.label} (needed for review)` : item.label, control);
      }));
      attributeBox.hidden = !fields.length;
    }
    category.addEventListener('change', () => { drawAttributes(); drawChecklist(); });

    // ---- Sizes, colours or types ----
    const optionToggle = $('[data-options-toggle]'), optionRows = $('[data-option-rows]'), optionBody = $('[data-options-body]'), optionName = $('[data-option-name]');
    $('[data-options]').hidden = false;
    const canAddStock = Boolean(field('quantity'));
    function addOption() {
      const cell = (text, name, properties) => { const control = element('input', properties); control.dataset.option = name; return element('label', {}, text, control); };
      const remove = element('button', { type: 'button', className: 'outline-button', textContent: 'Remove' });
      const row = element('div', { className: 'create-option-row' }, cell(optionName.value, 'value', { type: 'text', maxLength: 80, required: true }),
        cell(`Price (${currency})`, 'price', { type: 'number', min: form.dataset.priceStep, step: form.dataset.priceStep, inputMode: 'decimal' }),
        ...(canAddStock ? [cell('How many', 'quantity', { type: 'number', min: '0', max: '1000000', step: '1', inputMode: 'numeric' })] : []), remove);
      remove.addEventListener('click', () => { row.remove(); if (!optionRows.children.length) { optionToggle.checked = false; drawOptions(); } drawChecklist(); });
      optionRows.append(row);
      return row;
    }
    function drawOptions() {
      const on = optionToggle.checked;
      optionBody.hidden = !on;
      if (on && !optionRows.children.length) { addOption(); addOption(); }
      // Fields that a row replaces are switched off, so they are neither checked nor sent.
      for (const label of form.querySelectorAll('[data-single-only]')) { label.hidden = on; label.querySelector('input').disabled = on; }
      for (const control of optionRows.querySelectorAll('input')) control.disabled = !on;
      drawChecklist();
    }
    optionToggle.addEventListener('change', drawOptions);
    optionName.addEventListener('change', () => { for (const row of optionRows.children) row.firstChild.firstChild.data = optionName.value; });
    $('[data-option-add]').addEventListener('click', () => addOption().querySelector('input').focus());
    const optionValues = () => [...optionRows.children].map(row => Object.fromEntries([...row.querySelectorAll('[data-option]')].map(control => [control.dataset.option, control.value.trim()])));

    // ---- Where stock is kept ----
    const warehouse = $('[data-warehouse]'), newPlace = $('[data-new-place]');
    const stockCount = () => optionToggle.checked ? optionValues().reduce((sum, row) => sum + Number(row.quantity || 0), 0) : Number(field('quantity')?.value || 0);
    function drawPlace() {
      if (!newPlace) return;
      newPlace.hidden = Boolean(warehouse?.value);
      for (const control of newPlace.querySelectorAll('input')) { control.disabled = newPlace.hidden; control.required = !newPlace.hidden && stockCount() > 0; }
      field('city').minLength = 2;
      field('address').minLength = 5;
    }
    warehouse?.addEventListener('change', drawPlace);

    // ---- What a review still needs ----
    const checklist = $('[data-create-checklist]'), reviewButton = $('[data-save-review]');
    checklist.hidden = false;
    reviewButton.hidden = false;
    function needs() {
      const prices = optionToggle.checked ? optionValues().map(row => row.price || field('price').value) : [field('price').value];
      return [
        [photos.length >= MIN_PHOTOS, photos.length && photos.length < MIN_PHOTOS ? `${MIN_PHOTOS} photos (you have ${photos.length})` : `${MIN_PHOTOS} photos`, input],
        [field('title').value.trim().length >= 3, 'Product name', field('title')],
        [Boolean(category.value), 'Category', category],
        ...requiredDetails().map(control => [Boolean(control.value.trim()), control.dataset.required, control]),
        [field('description').value.trim().length >= 20, 'Description', field('description')],
        [prices.length > 0 && prices.every(price => Number(price) > 0), 'Price', field('price')],
        ...(canAddStock ? [[stockCount() > 0, 'Stock quantity', optionToggle.checked ? optionRows.querySelector('[data-option="quantity"]') : field('quantity')]] : []),
        ...(storeVerified ? [] : [[false, 'Verified store', null]]),
      ];
    }
    function drawChecklist() {
      drawPlace();
      // Old advice about what was missing goes away as soon as something changes.
      if (!saved && !saving) report(saveStatus, '');
      checklist.replaceChildren(...needs().map(([done, text, target]) => {
        const row = element('li', {}, target || done ? text : element('a', { href: '/seller/verification', textContent: 'Finish verifying your store' }));
        row.dataset.done = String(done);
        return row;
      }));
    }
    form.addEventListener('input', drawChecklist);
    form.addEventListener('change', drawChecklist);

    // ---- Saving: the draft, then each photo, then the review ----
    const saveButton = $('[data-save-draft]'), saveStatus = $('[data-save-status]');
    let saved = null, forReview = false, saving = false;
    async function save() {
      if (saving) return;
      saving = true;
      saveButton.disabled = reviewButton.disabled = true;
      const say = message => report(saveStatus, message, 'busy');
      const title = field('title').value.trim();
      try {
        if (!saved) {
          say('Saving your product…');
          const body = new URLSearchParams(new FormData(form));
          if (optionToggle.checked) { body.set('optionName', optionName.value); body.set('optionRows', JSON.stringify(optionValues())); }
          saved = await send(form.action, body, token);
          // From here the draft exists. Another press only finishes what is left.
          for (const control of form.querySelectorAll('.role-editor-main :is(input, select, textarea, button)')) control.disabled = true;
          drawPhotos();
        }
        for (const [index, photo] of photos.entries()) {
          if (photo.state === 'saved') continue;
          say(`Uploading photo ${index + 1} of ${photos.length}…`);
          photo.state = 'uploading'; drawPhotos();
          try {
            const result = await uploadPhoto({ href: saved.href, version: saved.version, token, blob: photo.blob, altText: photoName(title, index), position: index });
            saved.version = result.version;
            photo.state = 'saved'; drawPhotos();
          } catch (error) {
            photo.state = 'failed'; drawPhotos();
            throw new Error(`Your draft is saved, but photo ${index + 1} was not. ${error.message}`);
          }
        }
        if (forReview) {
          say('Sending it for review…');
          await send(`${saved.href}/submit`, new URLSearchParams({ _csrf: token, version: String(saved.version) }), token);
        }
        location.assign(saved.href);
      } catch (error) {
        report(saveStatus, error.message, 'error');
        saveStatus.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        if (saved) {
          saveButton.textContent = 'Try again';
          reviewButton.hidden = true;
          saveStatus.append(' ', element('a', { href: saved.href, textContent: 'Open the draft' }));
        }
        saving = false;
        saveButton.disabled = reviewButton.disabled = false;
      }
    }
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!saved) forReview = false;
      save();
    });
    reviewButton.addEventListener('click', () => {
      const missing = needs().filter(([done]) => !done);
      if (missing.length) {
        report(saveStatus, `Before review, add: ${missing.map(([, text]) => text.toLowerCase()).join(', ')}. You can still save a draft.`, 'error');
        missing[0][2]?.focus();
        return;
      }
      if (!form.reportValidity()) return;
      forReview = true;
      save();
    });

    drawAttributes();
    drawOptions();
    drawPhotos();
  }

  // On a saved product, several photos can be chosen at once. Each is still its own upload.
  function setupMorePhotos(form) {
    const input = form.querySelector('input[type="file"][name="image"]'), status = form.querySelector('[data-photo-status]'), button = form.querySelector('button[type="submit"]');
    const room = Number(form.dataset.photoRoom);
    if (room > 1) input.multiple = true;
    form.addEventListener('submit', async event => {
      const files = [...input.files];
      if (files.length < 2) return;
      event.preventDefault();
      const report = (message, state) => { status.textContent = message; status.dataset.state = state; };
      if (files.length > room) { report(`Choose up to ${room} photos. A product can have ${MAX_PHOTOS}.`, 'error'); return; }
      const field = name => form.elements.namedItem(name);
      const token = field('_csrf').value, title = field('altText').value.trim(), start = Number(field('position').value), href = form.action.replace(/\/images$/, '');
      let version = field('version').value, done = 0;
      button.disabled = true;
      try {
        for (const [index, file] of files.entries()) {
          report(`Uploading photo ${index + 1} of ${files.length}…`, 'busy');
          const { blob } = await forSaving(file).catch(() => { throw new Error(`${file.name} could not be opened. Use a JPG or PNG photo.`); });
          ({ version } = await uploadPhoto({ href, version, token, blob, altText: photoName(title, start + index), position: Math.min(start + index, MAX_PHOTOS - 1) }));
          done++;
        }
        location.assign(href);
      } catch (error) {
        report(`${done ? `${done} photo${done === 1 ? '' : 's'} saved. ` : ''}${error.message}`, 'error');
        if (done) status.append(' ', Object.assign(document.createElement('a'), { href, textContent: 'Show the saved photos' }));
        else button.disabled = false;
      }
    });
  }

  const create = document.querySelector('[data-product-create]');
  if (create) setupCreate(create);
  const more = document.querySelector('[data-product-photos]');
  if (more) setupMorePhotos(more);
})();
