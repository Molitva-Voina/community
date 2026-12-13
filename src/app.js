const express = require('express');
const cors = require('cors');
const { timingSafeEqual } = require('node:crypto');
const settings = require('./config/settings');
const { requestLogger } = require('./config/logger');
const requestId = require('./middleware/request-id');
const { notFoundHandler, errorHandler } = require('./middleware/error-handler');
const { success } = require('./utils/json');
const prisma = require('./config/prisma');
const asyncHandler = require('./utils/async-handler');
const { optionalAuthenticate } = require('./middleware/auth');
const rateLimit = require('./middleware/rate-limit');
const idempotency = require('./middleware/idempotency');
const metrics = require('./observability/metrics');
const storageClient = require('./integrations/storage-client');
const clamavClient = require('./integrations/clamav-client');
const eventPublisher = require('./integrations/event-publisher');
const storageCleanupWorker = require('./services/storage-cleanup-worker');
const openapi = require('./docs/openapi');
const groupsRouter = require('./api/routes/groups');
const postsRouter = require('./api/routes/posts');
const conversationsRouter = require('./api/routes/conversations');
const reportsRouter = require('./api/routes/reports');
const adminRouter = require('./api/routes/admin');
const internalRouter = require('./api/routes/internal');
const miraclesRouter = require('./api/routes/miracles');
const { errors } = require('./errors/app-error');
const { serviceJwks } = require('./integrations/service-token');

const app = express();

if (settings.api.trustProxy) app.set('trust proxy', settings.api.trustProxyHops);

app.disable('x-powered-by');
app.use(requestId, requestLogger, metrics.middleware);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || settings.api.corsOrigins.includes(origin)) return callback(null, true);

      const error = new Error('Origin not allowed');
      error.statusCode = 403;
      error.code = 'CORS_ORIGIN_DENIED';
      return callback(error);
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Guest-Session-ID', 'X-Request-ID', 'Idempotency-Key'],
    exposedHeaders: ['X-Request-ID', 'Retry-After'],
  }),
);
app.get('/health', (req, res) => res.json(success(req, { status: 'ok' })));
app.get('/.well-known/service-jwks.json', (_req, res) => res.json(serviceJwks()));
app.get(
  '/ready',
  asyncHandler(async (req, res) => {
    const [storage, malwareScanner, eventBus] = await Promise.all([
      storageClient.health(),
      clamavClient.health(),
      eventPublisher.health(),
    ]);
    const details = {
      database: { available: false, schemaReady: false },
      storage,
      malwareScanner,
      eventBus,
      cleanupWorker: storageCleanupWorker.health(),
      notifications: { enabled: settings.notifications.enabled },
    };
    try {
      const schema = await prisma.$queryRaw`
        SELECT
          to_regclass('community.prayer_requests') IS NOT NULL AS prayer_requests,
          EXISTS (
            SELECT 1
            FROM pg_type t
            JOIN pg_enum e ON e.enumtypid = t.oid
            JOIN pg_namespace n ON n.oid = t.typnamespace
            WHERE n.nspname = 'community'
              AND t.typname = 'moderation_action'
              AND e.enumlabel = 'approve_prayer_request'
          ) AS approve_action,
          EXISTS (
            SELECT 1
            FROM pg_type t
            JOIN pg_enum e ON e.enumtypid = t.oid
            JOIN pg_namespace n ON n.oid = t.typnamespace
            WHERE n.nspname = 'community'
              AND t.typname = 'moderation_action'
              AND e.enumlabel = 'reject_prayer_request'
          ) AS reject_action
      `;
      details.database.available = true;
      details.database.schemaReady = Boolean(
        schema[0]?.prayer_requests && schema[0]?.approve_action && schema[0]?.reject_action,
      );
    } catch {
      return res.status(503).json(success(req, { status: 'not_ready', dependencies: details }));
    }
    if (
      !details.database.schemaReady ||
      !details.storage.available ||
      !details.malwareScanner.available ||
      !details.eventBus.available
    ) {
      return res.status(503).json(success(req, { status: 'not_ready', dependencies: details }));
    }
    return res.json(success(req, { status: 'ready', dependencies: details }));
  }),
);
app.get(
  '/metrics',
  asyncHandler(async (req, res, next) => {
    const authorization = req.get('authorization');
    const match = typeof authorization === 'string' && authorization.match(/^Bearer\s+([^\s]+)$/i);
    if (!match) return next(errors.unauthorized('METRICS_AUTH_REQUIRED', 'Требуется metrics bearer token'));
    const supplied = match[1];
    const expected = settings.api.metricsBearerToken;
    const left = Buffer.from(supplied);
    const right = Buffer.from(expected);
    const tokenAllowed = expected && left.length === right.length && timingSafeEqual(left, right);
    if (!tokenAllowed) return next(errors.unauthorized('METRICS_TOKEN_INVALID', 'Некорректный metrics bearer token'));
    res.type('text/plain; version=0.0.4').send(await metrics.renderWithDatabase(prisma));
  }),
);
app.get('/openapi', (req, res) => res.json(openapi));
app.get('/openapi.json', (req, res) => res.json(openapi));
app.use('/internal/v1', internalRouter);

app.use(express.json({ limit: '1mb' }));
app.use('/v1', (req, res, next) => {
  const path = req.path;
  const hidden =
    path === '/automatic-prayer-schedules' ||
    (!settings.features.automaticPrayerSchedules &&
      /^(?:\/groups\/[^/]+\/schedule|.*\/schedule-permission)$/.test(path)) ||
    (!settings.features.prayerRequests && /prayer-request/.test(path)) ||
    (!settings.features.joinRequests && /join-requests/.test(path)) ||
    (!settings.features.reports && /^\/(?:admin\/)?reports(?:\/|$)/.test(path));
  return hidden ? notFoundHandler(req, res, next) : next();
});
app.use(
  '/v1',
  (req, res, next) => {
    res.vary('Authorization');
    res.vary('Origin');
    res.set('Cache-Control', req.get('authorization') ? 'private, no-store' : 'no-store');
    next();
  },
  optionalAuthenticate,
  rateLimit,
  idempotency,
);
app.use(
  '/v1',
  groupsRouter,
  miraclesRouter,
  postsRouter,
  conversationsRouter,
  ...(settings.features.reports ? [reportsRouter] : []),
  adminRouter,
);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
