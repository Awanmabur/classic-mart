(() => {
  'use strict';

  const tokenCache = { value: '' };

  function toast(message, options) {
    if (window.ClassicMartFlash) window.ClassicMartFlash.show(message, options);
    else document.querySelector('#pageToast')?.replaceChildren(document.createTextNode(message));
  }

  async function actionToken() {
    if (tokenCache.value) return tokenCache.value;
    const response = await fetch('/api/v1/storefront/action-token', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.csrfToken) throw new Error(payload.error?.message || 'Search could not be started.');
    tokenCache.value = payload.csrfToken;
    return tokenCache.value;
  }

  function submitSearch(form) {
    const input = form.querySelector('#searchInput, input[type="search"]');
    input?.dispatchEvent(new Event('input', { bubbles: true }));
    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  }

  let activeRecognition = null;

  function speechLanguage() {
    const tag = String(document.documentElement.lang || navigator.language || 'en').trim();
    return /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(tag) ? tag : 'en';
  }

  function voiceError(code) {
    return ({
      'not-allowed': 'Microphone permission was not granted. Allow the microphone for this site and try again.',
      'service-not-allowed': 'Voice search is turned off in this browser.',
      'audio-capture': 'No microphone was found. Connect one and try again.',
      'no-speech': 'No speech was heard. Tap the microphone and speak clearly.',
      network: 'Voice search needs an internet connection. Check your connection and try again.',
    })[code] || 'Voice search could not understand that. Please try again.';
  }

  function startVoiceSearch(form, button, language = speechLanguage(), retried = false) {
    // A second tap stops listening instead of starting a competing session.
    if (activeRecognition && !retried) {
      try { activeRecognition.abort(); } catch { /* Already stopped. */ }
      return;
    }
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      toast('Voice search is not supported by this browser. Try Chrome, Edge or Safari.');
      return;
    }
    if (!window.isSecureContext) {
      toast('Voice search needs a secure (https) connection.');
      return;
    }
    const recognition = new SpeechRecognition();
    activeRecognition = recognition;
    recognition.lang = language;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    const input = form.querySelector('#searchInput, input[type="search"]');
    const previous = input?.value || '';
    let finalText = '';
    let retrying = false;
    button.classList.add('is-listening');
    button.setAttribute('aria-pressed', 'true');
    if (!retried) toast('Listening… say what you are looking for.');
    recognition.addEventListener('result', (event) => {
      let interim = '';
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const text = String(event.results[index]?.[0]?.transcript || '');
        if (event.results[index].isFinal) finalText += text;
        else interim += text;
      }
      // Show words as they are recognised so the visitor can see it working.
      if (input) input.value = (finalText || interim).trim() || previous;
    });
    recognition.addEventListener('error', (event) => {
      if (event.error === 'language-not-supported' && !retried && language !== 'en-US') {
        retrying = true;
        return;
      }
      if (event.error === 'aborted') return;
      toast(voiceError(event.error));
    });
    recognition.addEventListener('end', () => {
      if (activeRecognition === recognition) activeRecognition = null;
      button.classList.remove('is-listening');
      button.setAttribute('aria-pressed', 'false');
      if (retrying) {
        startVoiceSearch(form, button, 'en-US', true);
        return;
      }
      const transcript = finalText.trim();
      if (!transcript || !input) {
        if (input && !transcript) input.value = previous;
        return;
      }
      input.value = transcript;
      submitSearch(form);
    });
    try {
      recognition.start();
    } catch {
      activeRecognition = null;
      button.classList.remove('is-listening');
      button.setAttribute('aria-pressed', 'false');
      toast('The microphone could not be started. Please try again.');
    }
  }

  // Phone photos are often larger than the upload limit or in a format the
  // server does not accept. Decode them in the browser and send a small JPEG.
  async function prepareImage(file) {
    const accepted = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];
    const maxSide = 1280;
    let bitmap = null;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      try { bitmap = await createImageBitmap(file); } catch { bitmap = null; }
    }
    if (!bitmap) {
      if (accepted.includes(file.type) && file.size <= 6 * 1024 * 1024) return { blob: file, bitmap: null };
      throw new Error('This image could not be read. Choose a JPEG, PNG or WebP photo.');
    }
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && accepted.includes(file.type) && file.size <= 1.5 * 1024 * 1024) return { blob: file, bitmap };
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!blob) throw new Error('This image could not be prepared for search.');
    return { blob, bitmap };
  }

  // Scan to find: a photo of a barcode or QR code searches for that code
  // directly, where the browser can read barcodes.
  async function readCode(bitmap) {
    if (!bitmap || typeof window.BarcodeDetector !== 'function') return '';
    try {
      const detector = new window.BarcodeDetector();
      const codes = await detector.detect(bitmap);
      const value = String(codes?.[0]?.rawValue || '').trim();
      return /^[\w.\-/ ]{3,80}$/.test(value) ? value : '';
    } catch {
      return '';
    }
  }

  async function runImageSearch(form, button, file) {
    if (!file) return;
    if (file.type && !file.type.startsWith('image/')) {
      toast('Choose a photo (JPEG, PNG, WebP or AVIF).');
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      toast('Choose an image smaller than 25 MB.');
      return;
    }
    button.classList.add('is-loading');
    button.disabled = true;
    toast('Scanning your photo…');
    try {
      const [{ blob, bitmap }, csrfToken] = await Promise.all([prepareImage(file), actionToken()]);
      const code = await readCode(bitmap);
      bitmap?.close?.();
      const input = form.querySelector('#searchInput, input[type="search"]');
      if (code && input) {
        input.value = code;
        toast(`Code ${code} found. Searching…`);
        submitSearch(form);
        return;
      }
      toast('Finding visually similar products…');
      const hasResultSurface = Boolean(document.querySelector('#catalogProductGrid, #trending'));
      const body = new FormData();
      body.append('image', blob, blob === file ? (file.name || 'visual-search-image') : 'visual-search-image.jpg');
      body.append('transfer', hasResultSurface ? '0' : '1');
      // A stuck request must end with a message, never silence.
      const send = (token) => fetch('/api/v1/storefront/search-by-image', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json', 'x-csrf-token': token },
        body,
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(45_000) : undefined,
      }).catch((error) => {
        throw new Error(error?.name === 'TimeoutError' || error?.name === 'AbortError'
          ? 'Photo search is taking too long. Please try again, or type what you are looking for.'
          : 'Photo search needs a connection. Check your internet and try again.');
      });
      let response = await send(csrfToken);
      if (response.status === 403) {
        // The session may have rotated since the token was cached.
        tokenCache.value = '';
        response = await send(await actionToken());
      }
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const code = String(payload.error?.code || '');
        if (code.startsWith('MALWARE_SCANNER') || response.status >= 500) throw new Error('Photo search is busy right now. Please try again in a minute, or type what you are looking for.');
        if (response.status === 429) throw new Error('You have searched by photo many times. Please wait a few minutes and try again.');
        throw new Error(payload.error?.message || 'Image search failed.');
      }
      const products = Array.isArray(payload.products) ? payload.products : [];
      if (!hasResultSurface) {
        if (!payload.visualSearchReady) throw new Error('Image search results could not be transferred.');
        window.location.assign('/search?visual=1');
        return;
      }
      document.dispatchEvent(new CustomEvent('classicmart:visual-search-results', {
        detail: { products, count: products.length, sourceForm: form },
      }));
      toast(products.length ? `${products.length} visual match${products.length === 1 ? '' : 'es'} found.` : 'No similar products found. Try another photo, or type what you are looking for.');
    } catch (error) {
      toast(error.message || 'Image search failed.', { type: 'error' });
    } finally {
      button.classList.remove('is-loading');
      button.disabled = false;
      const input = form.querySelector('[data-image-search-input]');
      if (input) input.value = '';
    }
  }

  document.querySelectorAll('#searchForm').forEach((form) => {
    const voiceButton = form.querySelector('[data-voice-search]');
    const imageButton = form.querySelector('[data-image-search]');
    const imageInput = form.querySelector('[data-image-search-input]');
    voiceButton?.addEventListener('click', () => startVoiceSearch(form, voiceButton));
    imageButton?.addEventListener('click', () => imageInput?.click());
    imageInput?.addEventListener('change', () => runImageSearch(form, imageButton, imageInput.files?.[0]));
  });
})();
