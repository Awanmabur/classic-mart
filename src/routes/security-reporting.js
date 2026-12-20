import express, { Router } from 'express';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import rateLimit from '../middleware/rate-limit.js';
import { SITE_URL } from '../services/seo.js';

const router = Router();

export const CSP_REPORT_PATH = '/csp-report';
export const CSP_REPORT_GROUP = 'csp-endpoint';
const CONTACT = /^(?:mailto:[^\s@]+@[^\s@]+|https:\/\/\S+|tel:\+?[\d-]+)$/i;
const SECURITY_TXT_TTL_MS = 180 * 24 * 60 * 60_000;

// RFC 9116 vulnerability-disclosure contact (SEC-538, CES 66). Expires is
// recalculated per response; review the published contacts at least yearly.
router.get(['/.well-known/security.txt', '/security.txt'], (request, response) => {
  if (request.path === '/security.txt') return response.redirect(301, '/.well-known/security.txt');
  const contacts = env.securityContacts.filter(value => CONTACT.test(value));
  if (!contacts.length) return response.status(404).type('text/plain').send('Not found');
  const expires = new Date(Date.now() + SECURITY_TXT_TTL_MS);
  expires.setUTCHours(0, 0, 0, 0);
  response.set('Cache-Control', 'public, max-age=3600').type('text/plain').send(
    contacts.map(value => `Contact: ${value}`).join('\n') + '\n' +
    `Expires: ${expires.toISOString()}\n` +
    'Preferred-Languages: en\n' +
    `Canonical: ${SITE_URL}/.well-known/security.txt\n`,
  );
});

// Browsers send CSP violation reports without cookies or CSRF tokens. Accept
// only small report payloads, keep no request body, and log a bounded summary
// without query strings, which can carry reset or payment tokens.
const reportLimit = rateLimit({ scope: 'csp-report:1', windowMs: 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false });
const reportBody = express.json({ limit: '16kb', strict: true, type: ['application/csp-report', 'application/reports+json', 'application/json'] });

function pathOnly(value) {
  const text = String(value || '');
  if (!text || /^[a-z-]+$/i.test(text)) return text.slice(0, 40);
  try {
    const url = new URL(text, SITE_URL);
    return (url.origin === SITE_URL ? url.pathname : url.origin + url.pathname).slice(0, 200);
  } catch {
    return '';
  }
}

export function summarizeCspReports(body) {
  const entries = Array.isArray(body) ? body : [body];
  return entries.slice(0, 10).flatMap(entry => {
    const report = entry?.type === 'csp-violation' ? entry.body : entry?.['csp-report'];
    if (!report || typeof report !== 'object') return [];
    return [{
      directive: String(report.effectiveDirective || report['effective-directive'] || report['violated-directive'] || '').slice(0, 60),
      blocked: pathOnly(report.blockedURL ?? report['blocked-uri']),
      document: pathOnly(report.documentURL ?? report['document-uri']),
      disposition: String(report.disposition || '').slice(0, 20),
    }];
  });
}

router.post(CSP_REPORT_PATH, reportLimit, reportBody, (request, response) => {
  const reports = summarizeCspReports(request.body);
  if (reports.length) logger.warn({ event: 'csp.violation', requestId: request.id, reports }, 'Content Security Policy violation');
  response.status(204).end();
});

export default router;
