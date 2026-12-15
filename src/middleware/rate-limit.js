const settings = require('../config/settings');
const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');
const { isActiveAuth } = require('../services/public-content-policy');

const buckets = new Map();
const GUEST_SESSION_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function classify(req) {
  if (req.method === 'POST' && req.path === '/groups' && isActiveAuth(req.auth)) return 'community-create';
  if (req.method === 'POST' && /\/comments$/.test(req.path) && isActiveAuth(req.auth)) return 'comment';
  if (!['GET', 'HEAD'].includes(req.method)) return isActiveAuth(req.auth) ? 'write' : null;
  if (isActiveAuth(req.auth)) return 'authenticated-read';
  if (req.path === '/groups' && typeof req.query.q === 'string' && req.query.q.trim()) return 'search';
  return 'public-read';
}

function limitFor(kind) {
  if (kind === 'community-create') return 3;
  if (kind === 'comment') return 10;
  if (kind === 'search') return settings.rateLimit.maxPublicSearches;
  if (kind === 'public-read') return settings.rateLimit.maxPublicReads;
  if (kind === 'authenticated-read') return settings.rateLimit.maxAuthenticatedReads;
  return settings.rateLimit.maxWrites;
}

function ipAddress(req) {
  return req.ip ?? req.socket?.remoteAddress ?? 'unknown';
}

function guestSession(req) {
  const candidate = req.get?.('x-guest-session-id') ?? req.headers?.['x-guest-session-id'];
  return typeof candidate === 'string' && GUEST_SESSION_PATTERN.test(candidate) ? candidate.toLowerCase() : null;
}

function bucketKey(req, kind) {
  if (['write', 'community-create', 'comment'].includes(kind)) return `${kind}:u:${req.auth.actorUserId}`;
  if (kind === 'authenticated-read') return `${kind}:u:${req.auth.actorUserId}`;
  return `${kind}:g:${guestSession(req) ?? `ip:${ipAddress(req)}`}`;
}

function descriptors(req, kind) {
  if (!['public-read', 'search'].includes(kind)) return [{ key: bucketKey(req, kind), limit: limitFor(kind) }];
  const discriminator = guestSession(req) ?? `ip:${ipAddress(req)}`;
  return [
    { key: `public-read:g:${discriminator}`, limit: settings.rateLimit.maxPublicReads },
    ...(kind === 'search' ? [{ key: `search:g:${discriminator}`, limit: settings.rateLimit.maxPublicSearches }] : []),
    { key: `public-read:ip:${ipAddress(req)}`, limit: settings.rateLimit.maxPublicIpReads },
  ];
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
  try {
    for (const descriptor of descriptors(req, kind)) {
      const count =
        settings.rateLimit.backend === 'database'
          ? await consumeDatabase(descriptor.key, windowStart, expiresAt)
          : consumeMemory(descriptor.key, windowStart, expiresAt);
      if (count > descriptor.limit) {
        res.set('Retry-After', String(Math.max(1, Math.ceil((expiresAt - now) / 1000))));
        const publicRead = ['public-read', 'search'].includes(kind);
        return next(
          errors.tooMany(
            publicRead ? 'PUBLIC_READ_RATE_LIMIT_EXCEEDED' : 'RATE_LIMIT_EXCEEDED',
            publicRead ? 'Лимит просмотра исчерпан' : 'Слишком много запросов',
          ),
        );
      }
    }
    return next();
  } catch (error) {
    if (error?.statusCode) return next(error);
    return next(errors.unavailable('DEPENDENCY_UNAVAILABLE', 'Rate limit storage временно недоступен'));
  }
}

module.exports = rateLimit;
module.exports.prune = () => {
  for (const [key, bucket] of buckets) if (bucket.expiresAt <= Date.now()) buckets.delete(key);
};
module.exports.classify = classify;
module.exports.bucketKey = bucketKey;
module.exports.descriptors = descriptors;
module.exports.guestSession = guestSession;
