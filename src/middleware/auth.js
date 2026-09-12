const { createPublicKey, verify } = require('node:crypto');
const settings = require('../config/settings');
const { errors } = require('../errors/app-error');
const prisma = require('../config/prisma');
const identityClient = require('../integrations/identity-client');

let jwksCache = { expiresAt: 0, keys: [] };

function decodePart(value) {
  try {
    return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    throw errors.unauthorized('AUTH_INVALID', 'Некорректный access token');
  }
}

async function getJwks() {
  if (Date.now() < jwksCache.expiresAt) return jwksCache.keys;
  if (!settings.auth.accessJwksUrl) {
    throw errors.unavailable('DEPENDENCY_UNAVAILABLE', 'Проверка access token не настроена');
  }
  let response;
  try {
    response = await fetch(settings.auth.accessJwksUrl, {
      signal: AbortSignal.timeout(settings.identity.timeoutMs),
    });
    if (!response.ok) throw new Error(`JWKS ${response.status}`);
    const body = await response.json();
    if (!Array.isArray(body.keys)) throw new Error('Invalid JWKS');
    jwksCache = { keys: body.keys, expiresAt: Date.now() + settings.auth.jwksTtlMs };
    return body.keys;
  } catch {
    throw errors.unavailable('DEPENDENCY_UNAVAILABLE', 'Identity Service временно недоступен');
  }
}

function validateClaims(payload) {
  const now = Math.floor(Date.now() / 1000);
  if (!payload.sub || !/^[1-9]\d*$/.test(String(payload.sub))) {
    throw errors.unauthorized('AUTH_INVALID', 'Некорректный subject токена');
  }
  if (!payload.exp || payload.exp <= now) {
    throw errors.unauthorized('AUTH_INVALID', 'Срок действия токена истёк');
  }
  if (payload.nbf && payload.nbf > now + 5) {
    throw errors.unauthorized('AUTH_INVALID', 'Токен ещё не действует');
  }
  if (settings.auth.issuer && payload.iss !== settings.auth.issuer) {
    throw errors.unauthorized('AUTH_INVALID', 'Некорректный issuer токена');
  }
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (settings.auth.audience && !audiences.includes(settings.auth.audience)) {
    throw errors.unauthorized('AUTH_INVALID', 'Некорректный audience токена');
  }
  if (typeof payload.status !== 'string' || !['ACTIVE', 'BLOCKED', 'DELETED'].includes(payload.status)) {
    throw errors.unauthorized('AUTH_INVALID', 'Некорректный status токена');
  }
  if (payload.sid != null && (typeof payload.sid !== 'string' || payload.sid.length < 8 || payload.sid.length > 200)) {
    throw errors.unauthorized('AUTH_INVALID', 'Некорректный sid токена');
  }
  if (payload.sv != null && (!Number.isSafeInteger(payload.sv) || payload.sv < 0)) {
    throw errors.unauthorized('AUTH_INVALID', 'Некорректный sessionVersion токена');
  }
}

async function verifyToken(token) {
  if (settings.auth.allowInsecureDevTokens && settings.api.nodeEnv !== 'production' && token.startsWith('dev:')) {
    const [, sub, permissionList = ''] = token.split(':');
    const payload = {
      sub,
      exp: Math.floor(Date.now() / 1000) + 3600,
      status: 'ACTIVE',
      sid: 'dev-session',
      sv: 1,
      permissions: permissionList.split(',').filter(Boolean),
    };
    validateClaims(payload);
    return payload;
  }
  const parts = token.split('.');
  if (parts.length !== 3) throw errors.unauthorized('AUTH_INVALID', 'Некорректный access token');
  const [encodedHeader, encodedPayload, signature] = parts;
  const header = decodePart(encodedHeader);
  const payload = decodePart(encodedPayload);
  if (header.alg !== 'RS256' || !header.kid) {
    throw errors.unauthorized('AUTH_INVALID', 'Неподдерживаемая подпись токена');
  }
  const jwk = (await getJwks()).find((item) => item.kid === header.kid && (!item.alg || item.alg === header.alg));
  if (!jwk) throw errors.unauthorized('AUTH_INVALID', 'Ключ подписи токена не найден');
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
  if (!valid) throw errors.unauthorized('AUTH_INVALID', 'Подпись access token недействительна');
  validateClaims(payload);
  return payload;
}

function authFromClaims(req, payload) {
  const roles = payload.roles ?? payload.role ?? [];
  const permissions = payload.permissions ?? payload.scope ?? [];
  req.auth = {
    actorUserId: BigInt(payload.sub),
    roles: new Set(Array.isArray(roles) ? roles : String(roles).split(/[ ,]/).filter(Boolean)),
    permissions: new Set(Array.isArray(permissions) ? permissions : String(permissions).split(/[ ,]/).filter(Boolean)),
    accountStatus: payload.status,
    claims: payload,
  };
  req.log = req.log?.child({ actorUserId: payload.sub });
}

async function assertActiveUser(auth) {
  if (auth?.accountStatus !== 'ACTIVE') throw errors.forbidden('USER_NOT_ACTIVE', 'Аккаунт пользователя не активен');
  const projected = await prisma.identitySubjectState.findUnique({
    where: { userId: auth.actorUserId },
    select: { status: true },
  });
  if (projected && projected.status !== 'ACTIVE')
    throw errors.forbidden('USER_NOT_ACTIVE', 'Аккаунт пользователя не активен');
}

async function requireActiveUser(req, _res, next) {
  try {
    await assertActiveUser(req.auth);
    next();
  } catch (error) {
    next(error);
  }
}

async function authenticate(req, _res, next) {
  try {
    if (!req.auth) {
      const header = req.get('authorization');
      if (!header?.startsWith('Bearer ')) throw errors.unauthorized();
      authFromClaims(req, await verifyToken(header.slice(7)));
    }
    await assertActiveUser(req.auth);
    next();
  } catch (error) {
    next(error);
  }
}

async function optionalAuthenticate(req, _res, next) {
  if (req.auth) return next();
  const header = req.get('authorization');
  if (!header) return next();
  if (!header.startsWith('Bearer ')) {
    return next(errors.unauthorized('AUTH_INVALID', 'Некорректный Authorization header'));
  }
  try {
    authFromClaims(req, await verifyToken(header.slice(7)));
    return next();
  } catch (error) {
    return next(error);
  }
}

function hasPermission(auth, permission) {
  return auth?.accountStatus === 'ACTIVE' && (auth.permissions.has('*') || auth.permissions.has(permission));
}

function requirePermission(permission) {
  return async (req, _res, next) => {
    try {
      await assertActiveUser(req.auth);
      if (settings.auth.introspectPermissions) {
        const current = await identityClient.getAuthorizationContext(req.auth.actorUserId);
        if (current.status !== 'ACTIVE') throw errors.forbidden('USER_NOT_ACTIVE', 'Аккаунт пользователя не активен');
        if (!current.permissions.has('*') && !current.permissions.has(permission))
          throw errors.forbidden('PERMISSION_REQUIRED', 'Недостаточно прав');
        return next();
      }
      return hasPermission(req.auth, permission)
        ? next()
        : next(errors.forbidden('PERMISSION_REQUIRED', 'Недостаточно прав'));
    } catch (error) {
      return next(error);
    }
  };
}

module.exports = {
  authenticate,
  optionalAuthenticate,
  requireActiveUser,
  requirePermission,
  hasPermission,
  verifyToken,
  validateClaims,
  authFromClaims,
};
