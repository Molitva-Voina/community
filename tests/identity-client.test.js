const test = require('node:test');
const assert = require('node:assert/strict');

process.env.IDENTITY_BASE_URL = 'http://identity:3000';
process.env.IDENTITY_SERVICE_TOKEN = 'test-service-token';
process.env.ALLOW_SHARED_SECRET_SERVICE_AUTH = 'true';

const identityClient = require('../src/integrations/identity-client');

test('Identity client uses the implemented context contracts', async (t) => {
  const originalFetch = global.fetch;
  const requests = [];
  t.after(() => {
    global.fetch = originalFetch;
  });

  global.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (String(url).endsWith('/internal/v1/users/42/context')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            id: '42',
            status: 'ACTIVE',
            accountKind: 'CLERGY',
            reviewStatus: 'APPROVED',
            profile: { displayName: 'Анна' },
          },
          meta: {},
        }),
      };
    }
    if (String(url).endsWith('/internal/v1/users/context/batch')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            {
              id: '42',
              status: 'ACTIVE',
              accountKind: 'LAYPERSON',
              profile: { displayName: 'Анна', avatarStorageKey: 'avatars/42', avatarUrl: 'https://media.example/42' },
            },
          ],
          meta: {},
        }),
      };
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const availability = await identityClient.verifyUserAvailability(42n);
  assert.equal(availability.available, true);
  assert.equal(availability.id, '42');
  assert.equal(availability.accountKind, 'CLERGY');
  assert.equal(availability.reviewStatus, 'APPROVED');

  const profiles = await identityClient.resolvePublicProfiles([42n]);
  assert.deepEqual(profiles, [{ id: '42', displayName: 'Анна', avatarUrl: 'https://media.example/42' }]);
  assert.equal(requests[0].options.headers.authorization, 'Bearer test-service-token');
  assert.match(requests[0].url, /\/users\/42\/context$/);
  assert.match(requests[1].url, /\/users\/context\/batch$/);
});
