const settings = require('../config/settings');
const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');
const { isActiveAuth } = require('../services/public-content-policy');

const buckets = new Map();
const PUBLIC_READ_PATHS = [
  /^\/groups$/,
  /^\/groups\/[1-9]\d*$/,
  /^\/feed$/,
  /^\/groups\/[1-9]\d*\/posts$/,
  /^\/posts\/[1-9]\d*$/,
  /^\/posts\/[1-9]\d*\/comments$/,
];

function classify(req) {
  if (req.method === 'POST' && req.path === '/groups' && isActiveAuth(req.auth)) return 'community-create';
  if (req.method === 'POST' && /\/comments$/.test(req.path) && isActiveAuth(req.auth)) return 'comment';
  if (!['GET', 'HEAD'].includes(req.method)) return isActiveAuth(req.auth) ? 'write' : null;
  if (isActiveAuth(req.auth)) return null;
  if (!PUBLIC_READ_PATHS.some((pattern) => pattern.test(req.path))) return null;
  if (req.path === '/groups' && typeof req.query.q === 'string' && req.query.q.trim()) return 'search';
  return 'public-read';
}

function limitFor(kind) {
  if (kind === 'community-create') return 3;
  if (kind === 'comment') return 10;
  if (kind === 'search') return settings.rateLimit.maxPublicSearches;
  if (kind === 'public-read') return settings.rateLimit.maxPublicReads;
  return settings.rateLimit.maxWrites;
}

function bucketKey(req, kind) {
  if (['write', 'community-create', 'comment'].includes(kind)) return `${kind}:u:${req.auth.actorUserId}`;
  return `${kind}:ip:${req.ip ?? req.socket?.remoteAddress ?? 'unknown'}`;
}

function consumeMemory(key, windowStart, expiresAt) {
  const previous = buckets.get(key);
  const bucket = !previous || previous.windowStart !== windowStart ? { count: 0, windowStart, expiresAt } : previous;
  bucket.count += 1;
  buckets.set(key, bucket);
  return bucket.count;
}

async function consumeDatabase(key, windowStart, expiresAt) {
  const row = await prisma.rateLimitBucket.upsert({
    where: { key_windowStart: { key, windowStart: new Date(windowStart) } },
    create: { key, windowStart: new Date(windowStart), expiresAt: new Date(expiresAt), count: 1 },
    update: { count: { increment: 1 }, expiresAt: new Date(expiresAt) },
    select: { count: true },
  });
  return row.count;
}

async function rateLimit(req, res, next) {
  const kind = classify(req);
  if (!kind) return next();
  const now = Date.now();
  const windowMs = kind === 'community-create' ? 24 * 60 * 60 * 1000 : settings.rateLimit.windowMs;
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const expiresAt = windowStart + windowMs;
  const key = bucketKey(req, kind);
  try {
    const count =
      settings.rateLimit.backend === 'database'
        ? await consumeDatabase(key, windowStart, expiresAt)
        : consumeMemory(key, windowStart, expiresAt);
    if (count > limitFor(kind)) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((expiresAt - now) / 1000))));
      return next(errors.tooMany());
    }
    return next();
  } catch (error) {
    if (error?.statusCode) return next(error);
    return next(errors.unavailable('DEPENDENCY_UNAVAILABLE', 'Rate limit storage временно недоступен'));
  }
}

module.exports = rateLimit;
module.exports.classify = classify;
module.exports.bucketKey = bucketKey;
