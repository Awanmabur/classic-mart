import test from 'node:test';
import assert from 'node:assert/strict';
import { majorAmount, plainAmounts } from '../src/core/plain-amounts.js';

test('typed percentages, multiples and money become the stored units exactly', () => {
  assert.deepEqual(plainAmounts({ taxPercent: '7.5', multiplierTimes: '1.5', priceAmount: '25.50', reason: 'kept', rolloutPercentage: '30' }, 'KES'),
    { taxBps: 750, multiplierBps: 15000, priceMinor: 2550, reason: 'kept', rolloutPercentage: '30' });
  assert.deepEqual(plainAmounts({ priceAmount: '25000', feePercent: '0.29' }, 'UGX'), { priceMinor: 25000, feeBps: 29 });
  assert.equal(majorAmount(2550, 'KES'), 25.5);
  assert.equal(majorAmount(25000, 'UGX'), 25000);
});

test('amounts that cannot be stored exactly are refused', () => {
  for (const [input, currency] of [[{ priceAmount: '10.5' }, 'UGX'], [{ priceAmount: '1.234' }, 'KES'], [{ priceAmount: '-4' }, 'KES'], [{ taxPercent: 'ten' }, 'UGX'], [{ priceAmount: '4' }, undefined]]) {
    assert.throws(() => plainAmounts(input, currency), error => error.status === 422);
  }
});
