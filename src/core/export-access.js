/**
 * Re-check a streamed export's access in batches rather than before every row.
 *
 * The check runs before the first row, after every pause while the client
 * catches up (a `drain` on the response), and at least every `rows` rows or
 * `ms` milliseconds. A revoked grant or session still stops the export
 * promptly, without one database round trip per exported row. Call
 * `release()` when the export loop ends.
 */
export function exportAccessCheck(response, check, { rows = 100, ms = 1000 } = {}) {
  let due = true, sinceCheck = 0, checkedAt = 0;
  const paused = () => { due = true; };
  response.on?.('drain', paused);
  async function checkExportAccess() {
    if (!due && ++sinceCheck < rows && Date.now() - checkedAt < ms) return;
    due = false;
    sinceCheck = 0;
    await check();
    checkedAt = Date.now();
  }
  /** Stop listening to the response once the export loop ends. */
  checkExportAccess.release = () => response.off?.('drain', paused);
  return checkExportAccess;
}
