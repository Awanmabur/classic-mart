(() => {
  'use strict';

  const page = document.querySelector('[data-super-admin-totals]');
  if (!page) return;

  async function showTotals() {
    try {
      const response = await fetch(page.dataset.superAdminTotals, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return;
      const totals = await response.json();
      if (!['total', 'active', 'attention'].every(key => Number.isSafeInteger(totals?.[key]) && totals[key] >= 0)) return;

      for (const value of page.querySelectorAll('[data-record-total]')) {
        value.textContent = String(totals[value.dataset.recordTotal]);
      }
      page.querySelector('[data-record-total-suffix]').hidden = false;
    } catch {
      // Account rows and pagination are already visible.
    }
  }

  void showTotals();
})();
