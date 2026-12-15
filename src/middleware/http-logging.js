import { logger } from '../config/logger.js';
import { safeRequest } from '../core/logging.js';

export const requestErrorLogged = Symbol('requestErrorLogged');
const requestStartedAt = Symbol('requestStartedAt');
const SLOW_REQUEST_MS = 1_000;
const STATIC_PATH = /^(?:\/assets(?:\/|$)|\/approved-dashboard(?:\/|$)|\/[^/]+\.(?:css|js|ico|png|webmanifest|woff2?)$)/;
const HEALTH_PATH = /^\/health(?:\/|$)/;

export function httpRequestDurationMs(request) {
  const started = request[requestStartedAt];
  return started === undefined ? undefined : Math.round(performance.now() - started);
}

export function createHttpLogging({ log = logger, accessLogs = process.env.LOG_HTTP_ACCESS === 'true' } = {}) {
  return function httpLogging(request, response, next) {
    const started = performance.now();
    request[requestStartedAt] = started;
    let finished = false;
    response.once('finish', () => {
      finished = true;
      if (request[requestErrorLogged]) return;
      const statusCode = response.statusCode;
      const elapsed = performance.now() - started;
      const slow = elapsed >= SLOW_REQUEST_MS;
      if (!slow && statusCode < 500 && !accessLogs) return;
      const pathname = request.path || '';
      const staticPath = STATIC_PATH.test(pathname);
      const quiet = statusCode < 400 && (staticPath || HEALTH_PATH.test(pathname));
      if (!slow && quiet) return;
      const { id: requestId, method, route } = safeRequest(request);
      const fields = {
        requestId,
        method,
        route: route === '[unmatched]' && staticPath && statusCode < 400 ? '[static]' : route,
        statusCode,
        durationMs: Math.round(elapsed),
      };
      if (statusCode >= 500) log.error(fields, 'HTTP request failed');
      else if (slow || statusCode >= 400) log.warn(fields, slow ? 'Slow HTTP request completed' : 'HTTP request completed');
      else log.info(fields, 'HTTP request completed');
    });
    response.once('close', () => {
      if (finished || response.writableFinished || request[requestErrorLogged]) return;
      const { id: requestId, method, route } = safeRequest(request);
      // Navigating away or replacing a product preview commonly cancels its
      // public image downloads. Keep those diagnostics available at debug;
      // failed responses and interrupted operational pages remain visible.
      const expectedMediaCancellation = ['GET', 'HEAD'].includes(method)
        && route === '/media/catalogue/:publicId' && response.statusCode < 400;
      log[expectedMediaCancellation ? 'debug' : 'warn'](
        { requestId, method, route, durationMs: httpRequestDurationMs(request) },
        expectedMediaCancellation ? 'Catalogue image download cancelled' : 'HTTP response interrupted',
      );
    });
    next();
  };
}

export const httpLogging = createHttpLogging();
