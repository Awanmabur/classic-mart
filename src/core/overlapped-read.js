/**
 * Start an independent authorization read now and consume its result later,
 * in the original check order. A failure is held until the caller reaches that
 * check, so an earlier identity error still wins and no rejection is left
 * unhandled when a preceding check throws first.
 *
 * Only for reads outside a MongoDB transaction: session operations stay serial.
 */
export function overlappedRead(read) {
  const settled = Promise.resolve().then(read).then(value => ({ value }), error => ({ error }));
  return async () => {
    const { value, error } = await settled;
    if (error) throw error;
    return value;
  };
}
