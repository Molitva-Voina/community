const { createPublicKey, verify } = require('node:crypto');
const settings = require('../config/settings');
const { errors } = require('../errors/app-error');

const keyCaches = new Map();

function decode(value) {
  try {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid JWT segment');
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error('Invalid JWT object');
    return decoded;
  } catch {
    throw errors.unauthorized('SERVICE_AUTH_INVALID', 'Некорректные service credentials');
  }
}

async function keys(url, forceRefresh = false) {
  const cache = keyCaches.get(url);
  if (!url) throw errors.unavailable('INTERNAL_AUTH_NOT_CONFIGURED', 'Service JWKS не настроен');
  if (!forceRefresh && cache && Date.now() < cache.expiresAt) return cache.keys;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(settings.identity.timeoutMs) });
    if (!response.ok) throw new Error(`JWKS ${response.status}`);
    const value = await response.json();
    if (!Array.isArray(value.keys)) throw new Error('Invalid JWKS');
    keyCaches.set(url, { keys: value.keys, expiresAt: Date.now() + settings.auth.jwksTtlMs });
    return value.keys;
  } catch {
    throw errors.unavailable('DEPENDENCY_UNAVAILABLE', 'Сервисные ключи JWT временно недоступны');
  }
}

async function findKey(kid, url) {
  let matches = (await keys(url)).filter((item) => item?.kid === kid);
  if (!matches.length) matches = (await keys(url, true)).filter((item) => item?.kid === kid);
  if (matches.length !== 1) return null;
  const [jwk] = matches;
  if (jwk.kty !== 'RSA' || jwk.alg !== 'RS256' || jwk.use !== 'sig') return null;
  return jwk;
}

function serviceScopes(payload) {
  if (typeof payload.scope !== 'string') return [];
  return [...new Set(payload.scope.split(/\s+/).filter(Boolean))];
}

async function verifyServiceToken(token, subject, jwksUrl) {
  if (typeof token !== 'string') throw errors.unauthorized('SERVICE_AUTH_INVALID', 'Некорректные service credentials');
  const parts = token.split('.');
  if (parts.length !== 3) throw errors.unauthorized('SERVICE_AUTH_INVALID', 'Некорректные service credentials');
  const [encodedHeader, encodedPayload, signature] = parts;
  const header = decode(encodedHeader);
  const payload = decode(encodedPayload);
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid || !/^[A-Za-z0-9_-]+$/.test(signature)) {
    throw errors.unauthorized('SERVICE_AUTH_INVALID', 'Некорректные service credentials');
  }
  const jwk = await findKey(header.kid, jwksUrl);
  if (!jwk) throw errors.unauthorized('SERVICE_AUTH_INVALID', 'Ключ service token не найден');
  let valid = false;
  try {
    valid = verify(
      'RSA-SHA256',
      Buffer.from(`${encodedHeader}.${encodedPayload}`),
      createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(signature, 'base64url'),
    );
  } catch {
    valid = false;
  }
  const now = Math.floor(Date.now() / 1000);
  const maxTtlSeconds = Math.min(settings.serviceAuth.maxTtlSeconds, 300);
  if (
    !valid ||
    payload.iss !== settings.serviceAuth.issuer ||
    payload.aud !== settings.serviceAuth.communityAudience ||
    payload.sub !== subject ||
    typeof payload.jti !== 'string' ||
    !payload.jti.trim() ||
    !Number.isInteger(payload.iat) ||
    payload.iat <= 0 ||
    payload.iat > now + 30 ||
    !Number.isInteger(payload.exp) ||
    payload.exp <= now ||
    payload.exp <= payload.iat ||
    payload.exp - payload.iat > maxTtlSeconds ||
    (payload.nbf != null && (!Number.isInteger(payload.nbf) || payload.nbf > now))
  ) {
    throw errors.unauthorized('SERVICE_AUTH_INVALID', 'Некорректные service credentials');
  }
  return { ...payload, scopes: serviceScopes(payload) };
}

function verifyIdentityServiceToken(token) {
  return verifyServiceToken(token, settings.serviceAuth.identitySubject, settings.serviceAuth.identityJwksUrl);
}

function verifyPrayerServiceToken(token) {
  return verifyServiceToken(token, settings.serviceAuth.prayerSubject, settings.serviceAuth.prayerJwksUrl);
}

function resetIdentityServiceJwksCache() {
  keyCaches.clear();
}

module.exports = { verifyIdentityServiceToken, verifyPrayerServiceToken, serviceScopes, resetIdentityServiceJwksCache };
