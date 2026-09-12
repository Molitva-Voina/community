const { createPrivateKey, createPublicKey, randomUUID, sign } = require('node:crypto');
const settings = require('../config/settings');

const cached = new Map();

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function getServiceToken(audience, scopes = []) {
  const normalizedScopes = [...new Set(scopes)].sort();
  if (settings.serviceAuth.privateKey) {
    const now = Math.floor(Date.now() / 1000);
    const cacheKey = `${audience}|${normalizedScopes.join(' ')}`;
    const current = cached.get(cacheKey);
    if (current?.expiresAt > now + 15) return current.token;
    const header = encode({ alg: 'RS256', typ: 'JWT', kid: settings.serviceAuth.keyId });
    const payload = encode({
      iss: settings.serviceAuth.issuer,
      aud: audience,
      sub: settings.serviceAuth.communitySubject,
      iat: now,
      exp: now + settings.serviceAuth.ttlSeconds,
      jti: randomUUID(),
      scope: normalizedScopes.join(' '),
    });
    const signature = sign(
      'RSA-SHA256',
      Buffer.from(`${header}.${payload}`),
      createPrivateKey(settings.serviceAuth.privateKey),
    ).toString('base64url');
    const token = `${header}.${payload}.${signature}`;
    cached.set(cacheKey, { token, expiresAt: now + settings.serviceAuth.ttlSeconds });
    return token;
  }
  if (settings.api.nodeEnv !== 'production' && settings.serviceAuth.allowSharedSecretDev) {
    return audience === settings.serviceAuth.identityAudience ? settings.identity.serviceToken : '';
  }
  return '';
}

function getIdentityServiceToken(scopes = []) {
  return getServiceToken(settings.serviceAuth.identityAudience, scopes);
}

function serviceJwks() {
  if (!settings.serviceAuth.privateKey || !settings.serviceAuth.keyId) return { keys: [] };
  const publicKey = createPublicKey(createPrivateKey(settings.serviceAuth.privateKey));
  return {
    keys: [
      {
        ...publicKey.export({ format: 'jwk' }),
        kid: settings.serviceAuth.keyId,
        use: 'sig',
        alg: 'RS256',
      },
    ],
  };
}

module.exports = { getServiceToken, getIdentityServiceToken, serviceJwks };
