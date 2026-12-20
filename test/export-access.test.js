import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { exportAccessCheck } from '../src/core/export-access.js';

test('export access is checked before the first row and then once per batch', async () => {
  let checks = 0;
  const access = exportAccessCheck(new EventEmitter(), async () => { checks++; }, { rows: 100, ms: 60_000 });
  for (let row = 0; row < 250; row++) await access();
  assert.equal(checks, 3, 'Rows 1, 101 and 201 re-check access; the rest reuse the batch check.');
});

test('export access is checked again after the client pauses the stream', async () => {
  let checks = 0;
  const response = new EventEmitter();
  const access = exportAccessCheck(response, async () => { checks++; }, { rows: 100, ms: 60_000 });
  await access();
  await access();
  response.emit('drain');
  await access();
  assert.equal(checks, 2);
});

test('export access is checked again once the time limit passes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  let checks = 0;
  const access = exportAccessCheck(new EventEmitter(), async () => { checks++; }, { rows: 100, ms: 1000 });
  await access();
  t.mock.timers.tick(999);
  await access();
  t.mock.timers.tick(1);
  await access();
  assert.equal(checks, 2);
});

test('a revoked check stops the export at the next check', async () => {
  const response = new EventEmitter();
  let revoked = false;
  const access = exportAccessCheck(response, async () => { if (revoked) throw Object.assign(new Error('revoked'), { code: 'FORBIDDEN' }); });
  await access();
  revoked = true;
  response.emit('drain');
  await assert.rejects(access(), error => error.code === 'FORBIDDEN');
});

test('release stops listening to the response', () => {
  const response = new EventEmitter();
  const access = exportAccessCheck(response, async () => {});
  assert.equal(response.listenerCount('drain'), 1);
  access.release();
  assert.equal(response.listenerCount('drain'), 0);
});
