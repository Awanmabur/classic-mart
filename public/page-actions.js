// Buttons on standalone pages (offline, receipts, financial documents). The
// script CSP blocks inline onclick handlers, so actions are bound here.
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-page-action]');
  if (!button) return;
  if (button.dataset.pageAction === 'print') window.print();
  if (button.dataset.pageAction === 'reload') window.location.reload();
});
