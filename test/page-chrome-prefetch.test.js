import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { pageSidebar, prefetchPageChrome } from '../src/dashboard/live-account-header.js';

// The personal header reads have no database here; fail them at once instead of buffering.
mongoose.set('bufferCommands', false);

const request = ({ method = 'GET', url = '/finance/overview', accept = 'html' } = {}) => ({
  method, originalUrl: url, accepts: () => accept, user: { _id: 'user' },
});

test('workspace page loads start their sidebar while page data loads', async () => {
  const pages = new Set(['/finance/overview']);
  let reads = 0;
  const page = request({ url: '/finance/overview?country=UG' });
  prefetchPageChrome(page, pages, async () => { reads++; return { exceptionCount: 2 }; });
  await Promise.resolve();
  assert.equal(reads, 1, 'The sidebar read starts before the page renders.');
  assert.deepEqual(await pageSidebar(page, () => { throw new Error('should reuse the started read'); }), { exceptionCount: 2 });
});

test('exports, JSON reads, other paths and form posts start no extra reads', () => {
  const pages = new Set(['/finance/overview']);
  for (const other of [request({ url: '/finance/overview/export.csv' }), request({ accept: 'json' }), request({ method: 'POST' })]) {
    prefetchPageChrome(other, pages, () => { throw new Error('should not read'); });
    assert.equal(other.pageSidebar, undefined);
  }
});

test('the render reuses a started sidebar or reads one itself', async () => {
  assert.deepEqual(await pageSidebar({ pageSidebar: async () => ({ started: true }) }, () => ({ fresh: true })), { started: true });
  assert.deepEqual(await pageSidebar({}, () => ({ fresh: true })), { fresh: true });
});
