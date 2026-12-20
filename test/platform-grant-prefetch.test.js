import test from 'node:test';
import assert from 'node:assert/strict';
import { hydratePlatformAuthorization } from '../src/services/platform-grants.js';

const grant = { publicId: 'pgr_prefetch', role: 'finance', operationalCountries: ['UG'], warehouseScopes: [], capabilities: [] };

test('a managed account uses the grant read started with its account read', async () => {
  let reads = 0;
  const user = { _id: 'usr', role: 'customer', platformAccessManagedAt: new Date(), operationalCountries: [] };
  await hydratePlatformAuthorization(user, new Date(), async () => { reads++; return [grant]; });
  assert.equal(reads, 1);
  assert.equal(user.role, 'finance');
  assert.deepEqual(user.operationalCountries, ['UG']);
});

test('an account that is not managed ignores a started grant read', async () => {
  const user = { _id: 'usr', role: 'customer', operationalCountries: [] };
  await hydratePlatformAuthorization(user, new Date(), async () => { throw new Error('must not be used'); });
  assert.equal(user.role, 'customer');
  assert.equal(user.authorizationContext.platformManaged, false);
});

test('a started read that finds two active grants still blocks access', async () => {
  const user = { _id: 'usr', role: 'customer', platformAccessManagedAt: new Date(), operationalCountries: [] };
  await assert.rejects(hydratePlatformAuthorization(user, new Date(), async () => [grant, grant]), error => error.code === 'PLATFORM_GRANT_CONFLICT');
});
