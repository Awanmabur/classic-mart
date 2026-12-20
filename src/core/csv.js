// One CSV cell rule for every export (SEC-296, OWASP CSV injection). A cell
// whose first visible character could start a spreadsheet formula (= + - @),
// including after leading spaces, tabs, control characters or a byte-order
// mark, gets a leading apostrophe so spreadsheets show it as text. Every cell
// is quoted, with embedded quotes doubled.
const FORMULA_START = /^[\s\u0000-\u001f\u007f\uFEFF]*[=+\-@]/u;

export function csvCell(value) {
  let text = String(value ?? '');
  if (FORMULA_START.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
