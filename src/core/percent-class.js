// Bar widths and heights rendered as utility classes instead of inline styles,
// so the style CSP needs no 'unsafe-inline' (SEC-130). Values round to whole
// percentages (u-w-0..u-w-100, u-h-0..u-h-100 in the stylesheets). A missing or
// non-numeric value yields no class, as an invalid inline style did before.
export function percentClass(axis, value) {
  if (value === null || value === undefined || value === '') return '';
  const number = Number(value);
  if (!Number.isFinite(number)) return '';
  return `u-${axis === 'h' ? 'h' : 'w'}-${Math.max(0, Math.min(100, Math.round(number)))}`;
}

export function percentUtilityCss() {
  const rules = [];
  for (let value = 0; value <= 100; value += 1) rules.push(`.u-w-${value}{width:${value}%!important}`, `.u-h-${value}{height:${value}%!important}`);
  return rules.join('\n') + '\n';
}
