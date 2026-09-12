const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { generateKeyPairSync, sign } = require('node:crypto');
const settings = require('../src/config/settings');

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('JWT/JWKS contract verifies signature, claims and BigInt subject', async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  Object.assign(jwk, { kid: 'test-key', use: 'sig', alg: 'RS256' });
  const server = await listen((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  t.after(() => server.close());
  settings.auth.accessJwksUrl = `http://127.0.0.1:${server.address().port}/jwks`;
  settings.auth.issuer = 'identity-test';
  settings.auth.audience = 'community-test';
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: '42',
      iss: 'identity-test',
      aud: 'community-test',
      exp: Math.floor(Date.now() / 1000) + 60,
      status: 'ACTIVE',
      sid: 'session-42',
      sv: 1,
      permissions: ['community.groups.read'],
    }),
  ).toString('base64url');
  const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
  const { verifyToken } = require('../src/middleware/auth');
  assert.equal((await verifyToken(`${header}.${payload}.${signature}`)).sub, '42');
});

test('Community S3 contract presigns only a server-provided private object key', async () => {
  Object.assign(settings.storage, {
    internalEndpoint: 'http://community-minio:9000',
    publicEndpoint: 'https://community-files.invalid',
    bucket: 'community-private',
    region: 'us-east-1',
    accessKeyId: 'community-access',
    secretAccessKey: 'community-secret',
    forcePathStyle: true,
    uploadTtlSeconds: 900,
  });
  const storage = require('../src/integrations/storage-client');
  storage.resetClientsForTest();
  const upload = await storage.createUploadUrl({
    objectKey: 'tmp/42/550e8400-e29b-41d4-a716-446655440000',
    mimeType: 'image/png',
    checksumSha256: 'a'.repeat(64),
    category: 'post-attachment',
  });
  const url = new URL(upload.uploadUrl);
  assert.equal(url.origin, 'https://community-files.invalid');
  assert.match(url.pathname, /community-private\/tmp\/42\/550e8400-e29b-41d4-a716-446655440000$/);
  assert.equal(url.searchParams.get('x-amz-meta-sha256'), 'a'.repeat(64));
  assert.equal(upload.headers['content-type'], 'image/png');
  assert.equal('storageKey' in upload, false);
});

test('production service JWT contracts use scoped issuer, audience and subject', async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  Object.assign(jwk, { kid: 'service-key', use: 'sig', alg: 'RS256' });
  const server = await listen((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  t.after(() => server.close());
  Object.assign(settings.serviceAuth, {
    issuer: 'molitva-services',
    identityAudience: 'identity-internal',
    communityAudience: 'community-internal',
    communitySubject: 'community',
    identitySubject: 'identity',
    privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    keyId: 'service-key',
    identityJwksUrl: `http://127.0.0.1:${server.address().port}/jwks`,
    ttlSeconds: 120,
  });
  const { getIdentityServiceToken, serviceJwks } = require('../src/integrations/service-token');
  const outbound = getIdentityServiceToken(['identity.users.context.read']);
  const outboundClaims = JSON.parse(Buffer.from(outbound.split('.')[1], 'base64url').toString('utf8'));
  assert.equal(outboundClaims.sub, 'community');
  assert.equal(outboundClaims.aud, 'identity-internal');
  assert.equal(outboundClaims.scope, 'identity.users.context.read');
  assert.ok(outboundClaims.jti);
  assert.equal(serviceJwks().keys[0].kid, 'service-key');

  const introspection = getIdentityServiceToken(['identity.auth.introspect']);
  const introspectionClaims = JSON.parse(Buffer.from(introspection.split('.')[1], 'base64url').toString('utf8'));
  assert.equal(introspectionClaims.scope, 'identity.auth.introspect');
  assert.notEqual(introspection, outbound);

  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'service-key' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: 'molitva-services',
      aud: 'community-internal',
      sub: 'identity',
      iat: now,
      exp: now + 60,
      jti: '550e8400-e29b-41d4-a716-446655440000',
      scope: 'community.identity.events.write',
    }),
  ).toString('base64url');
  const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
  const { verifyIdentityServiceToken } = require('../src/integrations/service-auth');
  const verified = await verifyIdentityServiceToken(`${header}.${payload}.${signature}`);
  assert.equal(verified.sub, 'identity');
  assert.deepEqual(verified.scopes, ['community.identity.events.write']);
});
