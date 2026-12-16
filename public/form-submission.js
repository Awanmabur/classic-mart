(() => {
  const submitting = new Map();

  function restoreForms() {
    for (const [form, { busy, submitter, disabled, marked }] of submitting) {
      if (!marked) continue;
      if (busy === null) form.removeAttribute('aria-busy');
      else form.setAttribute('aria-busy', busy);
      if (submitter) {
        if (disabled === null) submitter.removeAttribute('aria-disabled');
        else submitter.setAttribute('aria-disabled', disabled);
      }
    }
    submitting.clear();
  }

  function shouldGuard(form, submitter) {
    const method = submitter?.hasAttribute('formmethod') ? submitter.formMethod : form.method;
    const target = submitter?.getAttribute('formtarget') ?? (form.target || document.querySelector('base[target]')?.target);
    if (method.toLowerCase() !== 'post' || target && target.toLowerCase() !== '_self') return false;
    if (form.hasAttribute('data-loading-skip') || submitter?.hasAttribute('data-loading-skip')) return false;
    let url;
    try { url = new URL(submitter?.hasAttribute('formaction') ? submitter.formAction : form.action, document.baseURI); }
    catch { return false; }
    return url.origin === location.origin && !/\.(?:csv|pdf)$|\/(?:download|pdf)\/?$/i.test(url.pathname);
  }

  window.addEventListener('submit', event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || event.defaultPrevented) return;
    const submitter = event.submitter;
    if (!shouldGuard(form, submitter)) return;
    const previous = submitting.get(form);
    if (previous && !previous.event.defaultPrevented) { event.preventDefault(); return; }

    const state = { event, submitter, marked: false };
    submitting.set(form, state);
    // Native event dispatch can drain microtasks between listeners. Wait until
    // the next task so later validation and AJAX handlers can cancel the submit.
    setTimeout(() => {
      if (submitting.get(form) !== state) return;
      if (event.defaultPrevented || !form.isConnected) { submitting.delete(form); return; }
      state.busy = form.getAttribute('aria-busy');
      state.disabled = submitter?.getAttribute('aria-disabled') ?? null;
      state.marked = true;
      form.setAttribute('aria-busy', 'true');
      // Keep the submitter successful so its name and value are sent.
      submitter?.setAttribute('aria-disabled', 'true');
    }, 0);
  });

  window.navigation?.addEventListener('navigate', event => {
    if (!event.destination.sameDocument && event.formData) {
      event.signal.addEventListener('abort', restoreForms, { once: true });
    }
  });
  window.navigation?.addEventListener('navigateerror', restoreForms);
  window.navigation?.addEventListener('navigatesuccess', restoreForms);
  window.addEventListener('pagehide', restoreForms);
  window.addEventListener('keydown', event => { if (event.key === 'Escape') restoreForms(); });
})();
