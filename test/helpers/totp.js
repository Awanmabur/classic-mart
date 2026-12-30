import { setTimeout as delay } from 'node:timers/promises';

const STEP_MS = 30_000;

// Enrolment tests confirm with the previous 30-second code so the current one
// is still unused for sign-in. The server accepts exactly one step of drift, so
// a code taken at the end of a step expires before it is checked. Start from a
// fresh step when little of the current one is left.
export async function previousTotpCode(secret, { marginMs = 5_000 } = {}) {
  const { totpCode } = await import('../../src/services/mfa.js');
  const left = STEP_MS - Date.now() % STEP_MS;
  if (left < marginMs) await delay(left + 20);
  return totpCode(secret, { time: Date.now() - STEP_MS });
}
