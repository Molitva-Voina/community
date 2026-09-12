const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');

module.exports = async (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const key = req.get('idempotency-key');
  if (!key) return next();
  if (!req.auth) return next(errors.unauthorized());
  if (!/^[\x21-\x7E]{1,128}$/.test(key))
    return next(errors.badRequest('IDEMPOTENCY_KEY_INVALID', 'Некорректный Idempotency-Key'));
  const path = req.originalUrl.split('?')[0];
  let record;
  try {
    record = await prisma.idempotencyRecord.create({
      data: {
        actorUserId: req.auth.actorUserId,
        key,
        method: req.method,
        path,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });
  } catch (error) {
    if (error.code !== 'P2002') return next(error);
    record = await prisma.idempotencyRecord.findUnique({
      where: { actorUserId_key: { actorUserId: req.auth.actorUserId, key } },
    });
    if (!record || record.expiresAt <= new Date()) {
      if (record) await prisma.idempotencyRecord.delete({ where: { id: record.id } });
      return module.exports(req, res, next);
    }
    if (record.method !== req.method || record.path !== path)
      return next(errors.conflict('IDEMPOTENCY_KEY_REUSED', 'Ключ уже использован для другого запроса'));
    if (record.state === 'COMPLETED') return res.status(record.responseStatus).json(record.responseBody);
    return next(errors.conflict('REQUEST_IN_PROGRESS', 'Запрос с этим ключом уже выполняется'));
  }

  let responseBody;
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    responseBody = body;
    return originalJson(body);
  };
  res.once('finish', () => {
    if (res.statusCode < 400) {
      const data = { state: 'COMPLETED', responseStatus: res.statusCode };
      if (responseBody !== undefined) data.responseBody = responseBody;
      prisma.idempotencyRecord.update({ where: { id: record.id }, data }).catch(() => {});
    } else {
      prisma.idempotencyRecord.delete({ where: { id: record.id } }).catch(() => {});
    }
  });
  return next();
};
