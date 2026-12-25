/**
 * The same request seen with a few values changed, such as the record to show.
 * Copying a request with a spread drops its methods (`accepts`, `get`, `ip`),
 * so the changes sit on top of the original instead.
 */
export function requestWith(request, changes) {
  return Object.create(request, Object.fromEntries(Object.entries(changes)
    .map(([name, value]) => [name, { value, writable: true, enumerable: true, configurable: true }])));
}
