const { errors } = require('../errors/app-error');
const { verifyIdentityServiceToken } = require('../integrations/service-auth');

function bearerToken(req) {
  const header = req.get('authorization');
  const match = typeof header === 'string' && header.match(/^Bearer\s+([^\s]+)$/i);
  return match?.[1] ?? null;
}

async function identityCallbackAuth(req, _res, next) {
  try {
    const token = bearerToken(req);
    if (!token) return next(errors.unauthorized('SERVICE_AUTH_REQUIRED', 'Требуется Identity service JWT'));
    const claims = await verifyIdentityServiceToken(token);
    if (!claims.scopes.includes('community.identity.events.write')) {
      return next(errors.forbidden('SERVICE_PERMISSION_REQUIRED', 'Недостаточно служебных прав'));
    }
    req.serviceAuth = claims;
    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = { identityCallbackAuth, bearerToken };
