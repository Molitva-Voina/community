const { timingSafeEqual } = require('node:crypto');
const settings = require('../config/settings');
const { errors } = require('../errors/app-error');
const { verifyIdentityServiceToken } = require('../integrations/service-auth');

module.exports = async (req, _res, next) => {
  const supplied = req.get('authorization')?.replace(/^Bearer /, '') ?? '';
  if (supplied.includes('.')) {
    try {
      req.serviceAuth = await verifyIdentityServiceToken(supplied);
      return next();
    } catch (error) {
      return next(error);
    }
  }
  if (settings.api.nodeEnv === 'production' || !settings.serviceAuth.allowSharedSecretDev) {
    return next(errors.unauthorized('SERVICE_AUTH_INVALID', 'Требуется service JWT'));
  }
  const expected = settings.internalServiceToken;
  if (!expected) return next(errors.unavailable('INTERNAL_AUTH_NOT_CONFIGURED', 'Внутренняя авторизация не настроена'));
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right))
    return next(errors.unauthorized('SERVICE_AUTH_INVALID', 'Некорректные service credentials'));
  return next();
};
