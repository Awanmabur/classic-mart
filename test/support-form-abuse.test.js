import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// December 2026 incident: the public support form emailed an acknowledgement to whatever
// address was typed, with the visitor's own topic in it, so it was used to send mail to
// third parties from Classic Mart. These guards keep every public form from doing that again.
const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');

test('public support form never sends email to the address it was given', async () => {
  const route = await read('src/routes/trust.js');
  const handler = route.slice(route.indexOf("router.post('/support/request'"), route.indexOf('router.get(', route.indexOf("router.post('/support/request'")));
  assert.ok(handler.includes('publicSupportLimit'), 'the public support form keeps its rate limit');
  assert.doesNotMatch(route, /services\/mail\.js|sendSupportTicketEmail|sendNotificationEmail/);
  assert.doesNotMatch(handler, /outbox|Outbox|sendMail|notify/i);
  const mail = await read('src/services/mail.js');
  assert.doesNotMatch(mail, /sendSupportTicketEmail/);
});

test('emails to unverified guest addresses do not echo the guest name or subject', async () => {
  const service = await read('src/services/support-ticket-pages.js');
  assert.match(service, /text:\(ticket\.userId\?'Hello '\+name\+',':'Hello,'\)/);
  assert.match(service, /customer_name:customer\?\.name\|\|\(guest\?'Customer':ticket\.requesterName\)/);
  assert.match(service, /subject:guest\?'your support request':ticket\.subject/);
});
