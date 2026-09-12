const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { generateKeyPairSync, randomUUID, sign } = require('node:crypto');

process.env.NODE_ENV = 'test';

const settings = require('../src/config/settings');
const { verifyIdentityServiceToken, resetIdentityServiceJwksCache } = require('../src/integrations/service-auth');
const { identityCallbackAuth } = require('../src/middleware/identity-callback-auth');

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function serviceKey(kid) {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    kid,
    privateKey: pair.privateKey,
    jwk: { ...pair.publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' },
  };
}

function token(key, overrides = {}, headerOverrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: 'RS256', typ: 'JWT', kid: key.kid, ...headerOverrides });
  const payload = encode({
    iss: 'molitva-services',
    aud: 'community-internal',
    sub: 'identity',
    iat: now,
    exp: now + 120,
    jti: randomUUID(),
    scope: 'community.identity.events.write',
    ...overrides,
  });
  const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), key.privateKey).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

function invokeMiddleware(authorization) {
  const req = { get: (name) => (name === 'authorization' ? authorization : undefined) };
  return new Promise((resolve) => identityCallbackAuth(req, {}, (error) => resolve({ error, req })));
}

test('Identity service JWT enforces the endpoint contract and refreshes JWKS on an unknown kid', async (t) => {
  const first = serviceKey('identity-key-1');
  const rotated = serviceKey('identity-key-2');
  const attacker = serviceKey('attacker-key');
  let publishedKeys = [first.jwk];
  let jwksRequests = 0;
  const server = http.createServer((_req, res) => {
    jwksRequests += 1;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: publishedKeys }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  Object.assign(settings.serviceAuth, {
    issuer: 'molitva-services',
    communityAudience: 'community-internal',
    identitySubject: 'identity',
    identityJwksUrl: `http://127.0.0.1:${server.address().port}/.well-known/service-jwks.json`,
    maxTtlSeconds: 300,
  });
  settings.auth.jwksTtlMs = 300000;
  resetIdentityServiceJwksCache();

  const validClaims = await verifyIdentityServiceToken(token(first));
  assert.equal(validClaims.sub, 'identity');
  assert.deepEqual(validClaims.scopes, ['community.identity.events.write']);

  const accepted = await invokeMiddleware(`Bearer ${token(first)}`);
  assert.equal(accepted.error, undefined);
  assert.equal(accepted.req.serviceAuth.sub, 'identity');

  const missing = await invokeMiddleware(undefined);
  assert.equal(missing.error.statusCode, 401);
  assert.equal(missing.error.code, 'SERVICE_AUTH_REQUIRED');

  const hmacOnly = await invokeMiddleware('Bearer hmac-only-token');
  assert.equal(hmacOnly.error.statusCode, 401);

  const noScope = await invokeMiddleware(`Bearer ${token(first, { scope: undefined })}`);
  assert.equal(noScope.error.statusCode, 403);
  assert.equal(noScope.error.code, 'SERVICE_PERMISSION_REQUIRED');

  const similarScope = await invokeMiddleware(`Bearer ${token(first, { scope: 'community.identity.events.writer' })}`);
  assert.equal(similarScope.error.statusCode, 403);

  const now = Math.floor(Date.now() / 1000);
  const invalidTokens = [
    token(first, { iss: 'wrong-issuer' }),
    token(first, { aud: 'wrong-audience' }),
    token(first, { aud: ['community-internal'] }),
    token(first, { sub: 'wrong-subject' }),
    token(first, { iat: undefined }),
    token(first, { exp: undefined }),
    token(first, { jti: undefined }),
    token(first, { iat: now - 301, exp: now + 1 }),
    token(first, { exp: now - 1 }),
    token(first, { iat: now + 31, exp: now + 60 }),
    token(first, {}, { alg: 'PS256' }),
    token(attacker, {}, { kid: first.kid }),
  ];
  for (const invalid of invalidTokens) {
    await assert.rejects(
      () => verifyIdentityServiceToken(invalid),
      (error) => error.statusCode === 401,
    );
  }

  await assert.rejects(
    () => verifyIdentityServiceToken(token(attacker)),
    (error) => error.statusCode === 401,
  );

  const requestsBeforeRotation = jwksRequests;
  publishedKeys = [first.jwk, rotated.jwk];
  assert.equal((await verifyIdentityServiceToken(token(rotated))).sub, 'identity');
  assert.ok(jwksRequests > requestsBeforeRotation, 'unknown kid must trigger an immediate JWKS refresh');
});
