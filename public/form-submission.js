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
    keepTyped(form);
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

  // Dates are saved in UTC. People read and type them in their own time, and
  // without this script the label still says UTC and the value is sent as typed.
  const pad = value => String(value).padStart(2, '0');
  const localValue = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const saved = value => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value);
  for (const field of document.querySelectorAll('input[type="datetime-local"][data-local-time]')) {
    if (!field.form) continue;
    if (saved(field.defaultValue)) field.value = localValue(new Date(field.defaultValue + 'Z'));
    const zone = field.closest('label')?.querySelector('[data-local-zone]');
    if (zone) zone.textContent = '(your local time)';
    field.form.addEventListener('formdata', event => {
      if (field.name && saved(field.value)) event.formData.set(field.name, new Date(field.value).toISOString().slice(0, 16));
    });
  }

  // When the server refuses a form, its error page leads back here. Put what the
  // person typed back, except secrets and files, so they fix one thing and not all.
  const kept = 'classic-mart:refused-form';
  const secret = field => /^(?:hidden|password|file|submit|button|image|reset)$/.test(field.type) || !field.name
    || /pass|secret|token|cvv|card|account|one-time-code|^(?:code|otp|pin)\b/i.test(field.name + ' ' + field.autocomplete);
  const store = value => { try { value ? sessionStorage.setItem(kept, JSON.stringify(value)) : sessionStorage.removeItem(kept); } catch { /* Private browsing can refuse storage. */ } };
  const load = () => { try { return JSON.parse(sessionStorage.getItem(kept)); } catch { return null; } };
  const here = () => location.pathname + location.search;
  const formKey = form => form.getAttribute('action') || '';
  const refused = document.querySelector('[data-form-refused]');
  const last = load();
  if (refused) {
    const from = refused.dataset.formRefused.split('#')[0];
    store(last?.path === from ? { ...last, refused: true } : null);
  } else {
    store(null);
    // On a slow connection people go back before the error page's script has run.
    // Its address is the form's own action, so arriving from there means the same.
    const pathOf = address => { try { return new URL(address, location.href).pathname; } catch { return ''; } };
    const cameFromRefusal = Boolean(last?.action && document.referrer) && pathOf(last.action) !== location.pathname
      && pathOf(document.referrer) === pathOf(last.action);
    const form = (last?.refused || cameFromRefusal) && last.path === here() && [...document.forms].filter(item => formKey(item) === last.action)[last.index];
    if (form) {
      const queues = last.values;
      for (const field of form.elements) {
        if (secret(field) || !(field.name in queues)) continue;
        if (/^(?:checkbox|radio)$/.test(field.type)) field.checked = queues[field.name].includes(field.value);
        else if (field.multiple) for (const option of field.options) option.selected = queues[field.name].includes(option.value);
        else if (queues[field.name].length) field.value = queues[field.name].shift();
      }
      form.closest('details')?.setAttribute('open', '');
      form.scrollIntoView({ block: 'center' });
    }
  }
  function keepTyped(form) {
    const values = {};
    for (const field of form.elements) {
      if (secret(field)) continue;
      values[field.name] ||= [];
      if (/^(?:checkbox|radio)$/.test(field.type)) { if (field.checked) values[field.name].push(field.value); }
      else if (field.multiple) values[field.name].push(...[...field.selectedOptions].map(option => option.value));
      else values[field.name].push(field.value);
    }
    if (!Object.keys(values).length) return;
    const same = [...document.forms].filter(item => formKey(item) === formKey(form));
    store({ path: here(), action: formKey(form), index: same.indexOf(form), values });
  }
})();
