// Ask people who bought it, and photo and video reviews, on product previews.
// Questions show the seller's answer and answers from people who received
// the product, marked "Bought this". Someone who bought it sees the questions
// still waiting and can answer in one step. Reviews show the buyer's photos
// and short video.
(() => {
  const say = text => window.ClassicMartLanguage?.translate?.(text) || text;
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const signedIn = () => document.body?.dataset.storefrontAuthenticated === 'true';
  let token = '';

  async function csrf() {
    if (token) return token;
    token = document.querySelector('meta[name="csrf-token"]')?.content || '';
    if (!token) {
      const response = await fetch('/api/v1/cart', { credentials: 'same-origin', headers: { Accept: 'application/json' } }).catch(() => null);
      token = (await response?.json().catch(() => ({})))?.csrfToken || '';
    }
    return token;
  }

  function toast(message, type = 'info') {
    if (window.ClassicMartFlash?.show) window.ClassicMartFlash.show(say(message), { type });
  }

  // The buyer's photos (tap opens the full photo) and video (plays in place).
  function reviewMedia(review) {
    const media = Array.isArray(review?.media) ? review.media.slice(0, 5) : [];
    if (!media.length) return '';
    return `<div class="cm-review-media">${media.map(item => item.kind === 'video'
      ? `<video controls preload="none" playsinline src="${escapeHtml(item.src)}" aria-label="${escapeHtml(say('Video from the buyer'))}"></video>`
      : `<a href="${escapeHtml(item.src)}" target="_blank" rel="noopener"><img src="${escapeHtml(item.thumb || item.src)}" alt="${escapeHtml(say('Photo from the buyer'))}" loading="lazy"></a>`).join('')}</div>`;
  }

  function question(item) {
    const seller = item.answer?.body || (typeof item.answer === 'string' ? item.answer : '');
    const buyers = Array.isArray(item.buyerAnswers) ? item.buyerAnswers : [];
    return `<article class="cm-question" id="question-${escapeHtml(item.publicId || '')}" data-question-id="${escapeHtml(item.publicId || '')}"><strong>${escapeHtml(item.question)}</strong>
      ${seller ? `<p class="cm-answer"><span class="cm-answer-tag is-seller">${escapeHtml(say('Seller'))}</span> <span>${escapeHtml(seller)}</span></p>` : ''}
      ${buyers.map(answer => `<p class="cm-answer" data-answer-id="${escapeHtml(answer.id)}"><span class="cm-answer-tag">${escapeHtml(say('Bought this'))}</span> <span>${escapeHtml(answer.body)}</span>${signedIn() ? ` <button class="cm-answer-report" type="button" data-report-answer="${escapeHtml(answer.id)}">${escapeHtml(say('Report'))}</button>` : ''}</p>`).join('')}
    </article>`;
  }

  function waitingMarkup(waiting) {
    if (!waiting.length) return '';
    return `<div class="cm-waiting"><h4>${escapeHtml(say('You bought this. Can you help?'))}</h4>${waiting.map(item => `<form class="cm-answer-form" data-answer-question="${escapeHtml(item.publicId)}" id="question-${escapeHtml(item.publicId)}">
      <label><span>${escapeHtml(item.question)}</span><textarea name="answer" rows="2" minlength="2" maxlength="1000" required placeholder="${escapeHtml(say('Share what you found after buying it'))}"></textarea></label>
      <button class="button" type="submit">${escapeHtml(say('Answer'))}</button></form>`).join('')}</div>`;
  }

  async function enhance(panel) {
    panel.dataset.communityReady = 'true';
    const productId = panel.dataset.communityProduct;
    if (!productId || !signedIn()) return;
    const response = await fetch(`/api/v1/storefront/products/${encodeURIComponent(productId)}/buyer-questions`, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).catch(() => null);
    const data = response?.ok ? await response.json().catch(() => null) : null;
    if (!data?.canAnswer || !data.waiting?.length || !panel.isConnected) return;
    const list = panel.querySelector('.preview-question-list');
    list?.insertAdjacentHTML('beforebegin', waitingMarkup(data.waiting));
    const target = location.hash.startsWith('#question-') ? panel.querySelector(location.hash.replace(/[^#\w-]/g, '')) : null;
    if (target) { target.scrollIntoView({ block: 'center' }); target.querySelector('textarea')?.focus(); }
  }

  async function post(path, body) {
    const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-csrf-token': await csrf() }, body: JSON.stringify(body) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error?.message || 'That did not work. Try again.');
    return payload;
  }

  document.addEventListener('submit', async event => {
    const form = event.target.closest?.('[data-answer-question]');
    if (!form) return;
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      const { answer } = await post(`/api/v1/storefront/questions/${encodeURIComponent(form.dataset.answerQuestion)}/answers`, { answer: String(new FormData(form).get('answer') || '').trim() });
      form.replaceWith(Object.assign(document.createElement('p'), { className: 'cm-answer-thanks', textContent: say('Thank you. Your answer now shows as "Bought this".') }));
      void answer;
    } catch (error) { toast(error.message, 'error'); if (button) button.disabled = false; }
  });

  document.addEventListener('click', async event => {
    const button = event.target.closest?.('[data-report-answer]');
    if (!button) return;
    const questionId = button.closest('[data-question-id]')?.dataset.questionId;
    if (!questionId) return;
    button.disabled = true;
    try {
      const result = await post(`/api/v1/storefront/questions/${encodeURIComponent(questionId)}/answers/${encodeURIComponent(button.dataset.reportAnswer)}/report`, {});
      if (result.hidden) button.closest('.cm-answer')?.remove();
      else button.textContent = say('Reported');
    } catch (error) { toast(error.message, 'error'); button.disabled = false; }
  });

  // Shows only the reviews with photos or a video.
  const stars = value => { const rating = Math.max(0, Math.min(5, Math.round(Number(value) || 0))); return '★'.repeat(rating) + '☆'.repeat(5 - rating); };
  document.addEventListener('click', async event => {
    const button = event.target.closest?.('[data-media-reviews]');
    if (!button) return;
    const list = button.parentElement?.querySelector('.preview-review-list');
    if (!list) return;
    button.disabled = true;
    const response = await fetch(`/api/v1/reviews/product/${encodeURIComponent(button.dataset.mediaReviews)}?media=1&limit=20`, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).catch(() => null);
    const data = response?.ok ? await response.json().catch(() => null) : null;
    if (!data) { button.disabled = false; return; }
    list.innerHTML = (data.reviews || []).map(review => `<article class="preview-review" data-review-id="${escapeHtml(review.publicId)}"><div class="review-avatar">V</div><div class="review-content"><div class="review-head"><div><strong>${escapeHtml(say('Verified buyer'))}</strong><small>${escapeHtml(say('Verified purchase'))}</small></div><span aria-label="${Number(review.rating) || 5} out of 5 stars">${stars(review.rating)}</span></div><p>${escapeHtml(review.body || review.title || '')}</p>${reviewMedia(review)}</div></article>`).join('');
    button.parentElement.querySelector('[data-load-more-reviews]')?.remove();
    button.remove();
  });

  // Adds the chosen photos and video to a review that was just sent.
  async function uploadReviewFiles(reviewId, files, csrfToken) {
    const list = [...(files || [])].slice(0, 5);
    let added = 0;
    const problems = [];
    for (const file of list) {
      const form = new FormData();
      form.append('file', file);
      const response = await fetch(`/api/v1/reviews/${encodeURIComponent(reviewId)}/media`, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'x-csrf-token': csrfToken || await csrf() }, body: form }).catch(() => null);
      if (response?.ok) added += 1;
      else problems.push((await response?.json().catch(() => ({})))?.error?.message || 'A file could not be added.');
    }
    if (problems.length) toast(problems[0], 'error');
    return { added, failed: problems.length };
  }

  function mount(root) {
    const panels = root.matches?.('[data-community-product]') ? [root] : [...(root.querySelectorAll?.('[data-community-product]') || [])];
    panels.filter(panel => !panel.dataset.communityReady).forEach(panel => { enhance(panel); });
  }

  // Seller trust score: the number, its level and the facts behind it.
  // New sellers show "New seller" and whatever facts exist, never a score.
  function sellerTrust(trust, { months = null } = {}) {
    if (!trust || typeof trust !== 'object') return '';
    const level = ['excellent', 'very_good', 'good', 'fair', 'new'].includes(trust.level) ? trust.level : 'new';
    const score = Number.isFinite(Number(trust.score)) && trust.score !== null ? Math.max(0, Math.min(100, Math.round(Number(trust.score)))) : null;
    const selling = Number.isFinite(Number(trust.monthsSelling ?? months)) && (trust.monthsSelling ?? months) !== null ? Number(trust.monthsSelling ?? months) : null;
    const facts = (Array.isArray(trust.facts) ? trust.facts : []).slice(0, 4).map(fact => `<li>${escapeHtml(fact.text)}</li>`);
    if (selling !== null) facts.push(`<li>${escapeHtml(selling < 1 ? 'Selling on Classic Mart for less than a month' : selling === 1 ? 'Selling on Classic Mart for 1 month' : `Selling on Classic Mart for ${selling} months`)}</li>`);
    const badge = score === null ? '<span class="cm-trust-score is-new" aria-hidden="true">New</span>' : `<span class="cm-trust-score is-${level}" aria-hidden="true">${score}</span>`;
    const heading = score === null ? '<strong>New seller</strong><small>Not enough delivered orders yet for a trust score.</small>' : `<strong>${escapeHtml(trust.label || 'Seller trust')}</strong><small>Seller trust score ${score} of 100</small>`;
    return `<div class="cm-trust" data-trust-level="${level}">${badge}<div class="cm-trust-head">${heading}</div>${facts.length ? `<ul class="cm-trust-facts">${facts.join('')}</ul>` : ''}</div>`;
  }

  window.ClassicMartCommunity = { reviewMedia, question, uploadReviewFiles, sellerTrust };
  const start = () => {
    mount(document.body);
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1) mount(node);
    }).observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
