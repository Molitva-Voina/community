const { createHash } = require('node:crypto');
const prisma = require('../config/prisma');
const { withCommand } = require('../config/command-transaction');
const { errors } = require('../errors/app-error');
const { toJsonSafe } = require('../utils/json');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])]),
  );
}

async function execute(req, res, handler, key) {
  const scope = { actorUserId: req.auth.actorUserId, key };
  const path = req.originalUrl.split('?')[0];
  const requestHash = createHash('sha256')
    .update(JSON.stringify(canonical({ method: req.method, path, query: req.query, body: req.body })))
    .digest('hex');
  const response = await prisma.$transaction(
    async (tx) => {
      await tx.idempotencyRecord.deleteMany({ where: { ...scope, expiresAt: { lte: new Date() } } });
      const inserted = await tx.idempotencyRecord.createMany({
        data: { ...scope, method: req.method, path, requestHash, expiresAt: new Date(Date.now() + 86400000) },
        skipDuplicates: true,
      });
      const where = { actorUserId_key: scope };
      if (!inserted.count) {
        const current = await tx.idempotencyRecord.findUniqueOrThrow({ where });
        if (current.requestHash !== requestHash)
          throw errors.conflict('IDEMPOTENCY_KEY_REUSED', 'Ключ уже использован для другого запроса');
        if (current.state !== 'COMPLETED')
          throw errors.conflict('REQUEST_IN_PROGRESS', 'Запрос с этим ключом уже выполняется');
        return current;
      }
      let status = 200;
      let ended = false;
      let body;
      // The response must not reach the socket until COMMIT succeeds.
      const buffered = {
        status(code) {
          status = code;
          return this;
        },
        json(value) {
          body = toJsonSafe(value);
          ended = true;
        },
        end() {
          ended = true;
        },
      };
      await withCommand(tx, () =>
        handler(req, buffered, (err) => {
          throw err ?? new Error('Unexpected next() in command');
        }),
      );
      if (!ended || status >= 400) throw new Error('Command did not return a successful response');
      return tx.idempotencyRecord.update({
        where,
        data: {
          state: 'COMPLETED',
          responseStatus: status,
          ...(body === undefined ? {} : { responseBody: body }),
        },
      });
    },
    { timeout: 15000 },
  );
  if (res.destroyed) return;
  res.status(response.responseStatus);
  if (response.responseStatus === 204) return res.end();
  return res.json(response.responseBody);
}

module.exports = (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const key = req.get('idempotency-key');
  if (!key) return next();
  if (!req.auth) return next(errors.unauthorized());
  if (!/^[\x21-\x7E]{1,128}$/.test(key))
    return next(errors.badRequest('IDEMPOTENCY_KEY_INVALID', 'Некорректный Idempotency-Key'));
  req.executeCommand = (handler) => execute(req, res, handler, key);
  return next();
};
