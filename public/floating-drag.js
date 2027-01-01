// The voice assistant and Easy view (Aa) buttons float above every page and
// can be dragged anywhere on the screen. Each one stays where it was put, on
// every page, until it is moved again or put back from the Easy view panel.
// A short tap still opens the button as before; only a real drag moves it.
// Shift and the arrow keys move a focused button for keyboard users.
(() => {
  if (window.ClassicMartFloating) return;
  const STORAGE_KEY = 'classic-mart:floating-positions:v1';
  const EDGE = 8;
  const DRAG_START = 6;
  const TOOLS = {
    voice: { button: '.cm-assistant-launcher', popups: ['.cm-assistant-welcome', '.cm-assistant-nudge', '.cm-assistant-panel'] },
    ease: { button: '.cm-ease-button', popups: ['.cm-ease-panel'] },
  };
  const phone = () => matchMedia('(max-width: 760px)').matches;

  function read() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {}; } catch { return {}; }
  }
  let saved = read();
  function save() {
    try {
      if (Object.keys(saved).length) localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      else localStorage.removeItem(STORAGE_KEY);
    } catch { /* The position lasts for this page. */ }
  }

  const toolOf = element => Object.keys(TOOLS).find(key => element?.matches?.(TOOLS[key].button)) || '';
  const buttonFor = key => document.querySelector(TOOLS[key].button);
  const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));
  // Where a button sits, without its hover lift or the grow while dragging.
  const spot = button => { const style = getComputedStyle(button); return { left: parseFloat(style.left) || 0, top: parseFloat(style.top) || 0 }; };

  // Positions are kept as a share of the free space, so a button put in the
  // bottom-left corner of a phone stays there after the phone is turned.
  function place(button, left, top) {
    const width = button.offsetWidth, height = button.offsetHeight;
    const x = clamp(left, EDGE, innerWidth - width - EDGE), y = clamp(top, EDGE, innerHeight - height - EDGE);
    button.style.left = `${Math.round(x)}px`;
    button.style.top = `${Math.round(y)}px`;
    button.style.right = 'auto';
    button.style.bottom = 'auto';
    button.dataset.moved = 'true';
    return { x: (x - EDGE) / Math.max(1, innerWidth - width - 2 * EDGE), y: (y - EDGE) / Math.max(1, innerHeight - height - 2 * EDGE) };
  }
  function restore(key) {
    const button = buttonFor(key), spot = saved[key];
    if (!button) return;
    if (!spot) {
      for (const side of ['left', 'top', 'right', 'bottom']) button.style.removeProperty(side);
      delete button.dataset.moved;
    } else {
      const width = button.offsetWidth, height = button.offsetHeight;
      place(button, EDGE + spot.x * (innerWidth - width - 2 * EDGE), EDGE + spot.y * (innerHeight - height - 2 * EDGE));
    }
    anchor(key);
  }

  // Bubbles and panels open beside their button wherever it is.
  function anchor(key) {
    const button = buttonFor(key);
    if (!button) return;
    const moved = button.dataset.moved === 'true';
    for (const selector of TOOLS[key].popups) {
      const popup = document.querySelector(selector);
      if (!popup) continue;
      const sheet = phone() && selector === '.cm-assistant-panel';
      if (!moved || sheet) {
        for (const side of ['left', 'top', 'right', 'bottom', 'max-height']) popup.style.removeProperty(side);
        continue;
      }
      if (popup.hidden) continue;
      const box = button.getBoundingClientRect();
      const width = popup.offsetWidth;
      const fullWidth = phone() && selector === '.cm-ease-panel';
      if (!fullWidth) {
        const left = box.left + box.width / 2 < innerWidth / 2 ? box.left : box.right - width;
        popup.style.left = `${Math.round(clamp(left, EDGE, innerWidth - width - EDGE))}px`;
        popup.style.right = 'auto';
      }
      const below = box.top + box.height / 2 < innerHeight / 2;
      const space = below ? innerHeight - box.bottom - 12 - EDGE : box.top - 12 - EDGE;
      if (below) { popup.style.top = `${Math.round(box.bottom + 12)}px`; popup.style.bottom = 'auto'; }
      else { popup.style.bottom = `${Math.round(innerHeight - box.top + 12)}px`; popup.style.top = 'auto'; }
      if (selector === '.cm-assistant-panel') popup.style.maxHeight = `${Math.max(240, Math.min(620, Math.round(space)))}px`;
    }
  }
  const anchorAll = () => Object.keys(TOOLS).forEach(anchor);

  // ---- Dragging ------------------------------------------------------------
  let drag = null, swallowClick = null;
  document.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary) return;
    const button = event.target.closest?.(Object.values(TOOLS).map(tool => tool.button).join(','));
    const key = toolOf(button);
    if (!key) return;
    const at = spot(button);
    drag = { key, button, pointer: event.pointerId, startX: event.clientX, startY: event.clientY, offsetX: event.clientX - at.left, offsetY: event.clientY - at.top, moving: false };
  }, true);
  document.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (!drag.moving) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_START) return;
      drag.moving = true;
      drag.button.classList.add('is-dragging');
      try { drag.button.setPointerCapture(drag.pointer); } catch { /* Moves still arrive on the document. */ }
      // The welcome bubble steps aside while its button moves.
      if (drag.key === 'voice') document.querySelectorAll('.cm-assistant-welcome,.cm-assistant-nudge').forEach(popup => { popup.hidden = true; });
    }
    event.preventDefault();
    place(drag.button, event.clientX - drag.offsetX, event.clientY - drag.offsetY);
    anchor(drag.key);
  }, { passive: false });
  function finish(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { key, button, moving } = drag;
    drag = null;
    if (!moving) return;
    button.classList.remove('is-dragging');
    const at = spot(button);
    saved[key] = place(button, at.left, at.top);
    save();
    anchor(key);
    // The tap that ends a drag does not also open the button.
    swallowClick = button;
    setTimeout(() => { if (swallowClick === button) swallowClick = null; }, 400);
  }
  // A held button must not start the browser's own drag of a picture or
  // text under the pointer, which would cancel this move halfway.
  document.addEventListener('dragstart', event => { if (drag) event.preventDefault(); }, true);
  document.addEventListener('pointerup', finish, true);
  document.addEventListener('pointercancel', event => {
    if (drag?.moving && event.pointerId === drag.pointer) finish(event);
    else if (drag && event.pointerId === drag.pointer) drag = null;
  }, true);
  document.addEventListener('click', event => {
    if (!swallowClick || !swallowClick.contains(event.target)) return;
    swallowClick = null;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  // ---- Keyboard: Shift and the arrow keys --------------------------------
  const STEPS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  document.addEventListener('keydown', event => {
    const key = toolOf(event.target);
    if (!key || !event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || !STEPS[event.key]) return;
    event.preventDefault();
    const at = spot(event.target), [dx, dy] = STEPS[event.key];
    saved[key] = place(event.target, at.left + dx * 24, at.top + dy * 24);
    save();
    anchor(key);
  }, true);

  // ---- Putting the buttons back -------------------------------------------
  function reset() {
    saved = {};
    save();
    Object.keys(TOOLS).forEach(restore);
    window.ClassicMartFlash?.show?.('The voice and Aa buttons are back in their corners.');
  }
  document.addEventListener('click', event => {
    if (event.target.closest?.('[data-floating-reset]')) reset();
  });

  // ---- Keeping up with the page -------------------------------------------
  const known = new WeakSet();
  function adopt() {
    for (const key of Object.keys(TOOLS)) {
      const button = buttonFor(key);
      if (button && !known.has(button)) {
        known.add(button);
        button.setAttribute('aria-keyshortcuts', 'Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight');
        restore(key);
      }
      for (const selector of TOOLS[key].popups) {
        const popup = document.querySelector(selector);
        if (popup && !known.has(popup)) {
          known.add(popup);
          new MutationObserver(() => anchor(key)).observe(popup, { attributes: true, attributeFilter: ['hidden'] });
        }
      }
    }
  }
  let resizeFrame = 0;
  addEventListener('resize', () => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => Object.keys(TOOLS).forEach(key => { if (saved[key]) restore(key); else anchor(key); }));
  });
  // Another tab moved a button: follow it here too.
  addEventListener('storage', event => {
    if (event.key !== STORAGE_KEY) return;
    saved = read();
    Object.keys(TOOLS).forEach(restore);
  });
  const watch = () => {
    adopt();
    new MutationObserver(adopt).observe(document.body, { childList: true });
  };
  if (document.body) watch(); else document.addEventListener('DOMContentLoaded', watch, { once: true });

  window.ClassicMartFloating = Object.freeze({ reset, anchor: anchorAll });
})();
