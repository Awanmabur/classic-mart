import test from 'node:test';
import assert from 'node:assert/strict';
import { overlappedRead } from '../src/core/overlapped-read.js';

const delay = (ms, value, error) => new Promise((resolve, reject) => setTimeout(() => (error ? reject(error) : resolve(value)), ms));

test('overlapped reads start immediately and run together', async () => {
  const started = [];
  const first = overlappedRead(() => { started.push('first'); return delay(40, 1); });
  const second = overlappedRead(() => { started.push('second'); return delay(40, 2); });
  await Promise.resolve();
  assert.deepEqual(started, ['first', 'second']);
  const begin = Date.now();
  assert.deepEqual(await Promise.all([first(), second()]), [1, 2]);
  assert.ok(Date.now() - begin < 75, 'Both reads overlap instead of waiting one after another.');
});

test('a held failure surfaces only when its check is reached', async () => {
  const failure = new Error('device unavailable');
  const device = overlappedRead(() => delay(5, null, failure));
  await delay(20);
  await assert.rejects(device(), error => error === failure);
  await assert.rejects(device(), error => error === failure);
});

test('an earlier check can throw first without leaving an unhandled rejection', async () => {
  const unhandled = [];
  const listener = reason => unhandled.push(reason);
  process.on('unhandledRejection', listener);
  try {
    overlappedRead(() => Promise.reject(new Error('grant read failed')));
    overlappedRead(() => { throw new Error('synchronous read failure'); });
    await delay(20);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', listener);
  }
});
