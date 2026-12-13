require('./load-env');

const bool = (value, fallback = false) => (value == null ? fallback : /^(1|true|yes)$/i.test(value));
const list = (value, fallback = []) =>
  value
    ? value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    : fallback;
const int = (value, fallback, min = 0) => {
  const parsed = Number.parseInt(value ?? fallback, 10);
  if (!Number.isFinite(parsed) || parsed < min) {
    throw new Error(`Invalid numeric configuration: ${value}`);
  }
  return parsed;
};

const deprecatedAliases = [];
const aliased = (primaryName, aliasName) => {
  const primary = process.env[primaryName];
  const alias = process.env[aliasName];
  if (primary != null && alias != null && primary !== alias) {
    throw new Error(`Conflicting configuration: ${primaryName} and deprecated ${aliasName}`);
  }
  if (primary == null && alias != null) deprecatedAliases.push({ aliasName, primaryName });
  return primary ?? alias ?? '';
};

module.exports = {
  contentBaseUrl: process.env.CONTENT_BASE_URL || 'http://content:3002',
  features: {
    automaticPrayerSchedules: bool(process.env.FEATURE_AUTOMATIC_PRAYER_SCHEDULES_ENABLED, true),
    prayerRequests: bool(process.env.FEATURE_PRAYER_REQUESTS_ENABLED, true),
    joinRequests: bool(process.env.FEATURE_JOIN_REQUESTS_ENABLED, false),
    reports: bool(process.env.FEATURE_REPORTS_ENABLED, false),
  },
  deployment: {
    docker: bool(process.env.DOCKER),
    dockerRaw: process.env.DOCKER,
  },
  api: {
    port: int(process.env.API_PORT, 3001, 1),
    serviceName: process.env.API_SERVICE_NAME ?? 'community',
    nodeEnv: process.env.NODE_ENV ?? 'development',
    trustProxy: bool(process.env.TRUST_PROXY),
    trustProxyHops: int(process.env.TRUST_PROXY_HOPS, 1, 1),
    corsOrigins: list(process.env.CORS_ORIGINS, ['http://localhost:3000']),
    metricsBearerToken: aliased('METRICS_BEARER_TOKEN', 'METRICS_TOKEN'),
    logger: {
      level: process.env.API_LOGGER_LEVEL ?? 'info',
      paths: process.env.API_LOGGER_PATH?.split('|') ?? [
        'password',
        'passwordHash',
        'token',
        'accessToken',
        'refreshToken',
        'authorization',
        'req.headers.authorization',
        'req.headers.cookie',
        'req.body.password',
        'req.body.token',
        'res.headers["set-cookie"]',
        'storageKey',
        '*.storageKey',
        'objectKey',
        '*.objectKey',
        'finalObjectKey',
        '*.finalObjectKey',
        'uploadUrl',
        '*.uploadUrl',
        'downloadUrl',
        '*.downloadUrl',
        'checksumSha256',
        '*.checksumSha256',
        'req.body.checksumSha256',
        'req.body.body',
        'req.body.description',
        '*.clientSecret',
        '*.cookie',
      ],
      censor: process.env.API_LOGGER_CENSOR ?? '[REDACTED]',
    },
  },
  auth: {
    issuer: process.env.JWT_ISSUER ?? '',
    audience: process.env.JWT_AUDIENCE ?? '',
    accessJwksUrl: aliased('IDENTITY_ACCESS_JWKS_URL', 'JWT_JWKS_URL'),
    jwksTtlMs: int(process.env.JWT_JWKS_TTL_MS, 300000, 1000),
    allowInsecureDevTokens: bool(process.env.ALLOW_INSECURE_DEV_TOKENS, false),
    introspectPermissions: bool(
      process.env.AUTH_INTROSPECT_PERMISSIONS,
      (process.env.NODE_ENV ?? 'development') === 'production',
    ),
  },
  database: {
    url: process.env.DATABASE_URL ?? '',
    shadowUrl: process.env.SHADOW_DATABASE_URL ?? '',
  },
  identity: {
    baseUrl: process.env.IDENTITY_BASE_URL ?? '',
    serviceToken: process.env.IDENTITY_SERVICE_TOKEN ?? '',
    timeoutMs: int(process.env.IDENTITY_TIMEOUT_MS, 3000, 100),
  },
  internalServiceToken: process.env.INTERNAL_SERVICE_TOKEN ?? '',
  invitation: {
    encryptionKey:
      process.env.COMMUNITY_INVITATION_ENCRYPTION_KEY ??
      ((process.env.NODE_ENV ?? 'development') === 'production' ? '' : 'local-community-invitation-key'),
  },
  serviceAuth: {
    issuer: process.env.SERVICE_JWT_ISSUER ?? 'molitva-services',
    identityAudience: process.env.IDENTITY_SERVICE_AUDIENCE ?? 'identity-internal',
    communityAudience: process.env.COMMUNITY_SERVICE_AUDIENCE ?? 'community-internal',
    communitySubject: process.env.COMMUNITY_SERVICE_SUBJECT ?? 'community',
    identitySubject: process.env.IDENTITY_SERVICE_SUBJECT ?? 'identity',
    privateKey: (process.env.COMMUNITY_SERVICE_PRIVATE_KEY ?? '').replace(/\\n/g, '\n'),
    keyId: process.env.COMMUNITY_SERVICE_KEY_ID ?? '',
    prayerJwksUrl: process.env.PRAYER_SERVICE_JWKS_URL || 'http://prayer:3003/.well-known/service-jwks.json',
    prayerSubject: process.env.PRAYER_SERVICE_SUBJECT || 'prayer',
    identityJwksUrl: process.env.IDENTITY_SERVICE_JWKS_URL ?? '',
    ttlSeconds: int(process.env.SERVICE_JWT_TTL_SECONDS, 120, 30),
    maxTtlSeconds: int(process.env.SERVICE_JWT_MAX_TTL_SECONDS, 300, 1),
    allowSharedSecretDev: bool(process.env.ALLOW_SHARED_SECRET_SERVICE_AUTH, false),
  },
  storage: {
    internalEndpoint: process.env.COMMUNITY_S3_INTERNAL_ENDPOINT ?? '',
    publicEndpoint: process.env.COMMUNITY_S3_PUBLIC_ENDPOINT ?? '',
    bucket: process.env.COMMUNITY_S3_BUCKET ?? 'community-private',
    region: process.env.COMMUNITY_S3_REGION ?? 'us-east-1',
    accessKeyId: process.env.COMMUNITY_S3_ACCESS_KEY ?? '',
    secretAccessKey: process.env.COMMUNITY_S3_SECRET_KEY ?? '',
    forcePathStyle: bool(process.env.COMMUNITY_S3_FORCE_PATH_STYLE, true),
    requestTimeoutMs: int(process.env.COMMUNITY_S3_TIMEOUT_MS, 5000, 100),
    uploadTtlSeconds: int(process.env.COMMUNITY_UPLOAD_TTL_SECONDS, 900, 60),
    downloadTtlSeconds: int(process.env.COMMUNITY_DOWNLOAD_TTL_SECONDS, 300, 30),
    maxImageBytes: int(process.env.MAX_IMAGE_BYTES, 10485760, 1),
    maxAttachmentBytes: int(process.env.MAX_ATTACHMENT_BYTES, 52428800, 1),
    maxFilesPerResource: int(process.env.COMMUNITY_MAX_FILES_PER_RESOURCE, 10, 1),
    maxTotalBytesPerUser: int(process.env.COMMUNITY_MAX_TOTAL_BYTES_PER_USER, 536870912, 1),
    maxImagePixels: int(process.env.COMMUNITY_MAX_IMAGE_PIXELS, 40000000, 1),
    avatarSize: int(process.env.COMMUNITY_AVATAR_SIZE, 512, 16),
    coverWidth: int(process.env.COMMUNITY_COVER_WIDTH, 1920, 16),
    coverHeight: int(process.env.COMMUNITY_COVER_HEIGHT, 640, 16),
    cleanupPollMs: int(process.env.COMMUNITY_CLEANUP_POLL_MS, 5000, 100),
    cleanupBatchSize: int(process.env.COMMUNITY_CLEANUP_BATCH_SIZE, 50, 1),
    cleanupLeaseSeconds: int(process.env.COMMUNITY_CLEANUP_LEASE_SECONDS, 60, 5),
    retentionSeconds: int(process.env.COMMUNITY_STORAGE_RETENTION_SECONDS, 604800, 0),
  },
  clamav: {
    host: process.env.CLAMAV_HOST ?? '',
    port: int(process.env.CLAMAV_PORT, 3310, 1),
    connectTimeoutMs: int(process.env.CLAMAV_CONNECT_TIMEOUT_MS, 2000, 100),
    scanTimeoutMs: int(process.env.CLAMAV_SCAN_TIMEOUT_MS, 30000, 1000),
  },
  eventBus: {
    url: process.env.RABBITMQ_URL ?? '',
    passwordFile: process.env.RABBITMQ_PASSWORD_FILE ?? '',
    tlsCaFile: process.env.RABBITMQ_TLS_CA_FILE ?? '',
    tlsCertFile: process.env.RABBITMQ_TLS_CERT_FILE ?? '',
    tlsKeyFile: process.env.RABBITMQ_TLS_KEY_FILE ?? '',
    tlsServername: process.env.RABBITMQ_TLS_SERVERNAME ?? '',
    exchange: process.env.RABBITMQ_EVENTS_EXCHANGE ?? 'molitva.events',
    retryExchange: process.env.RABBITMQ_RETRY_EXCHANGE ?? 'molitva.retry',
    deadLetterExchange: process.env.RABBITMQ_DLX ?? 'molitva.dlx',
    identityQueue: process.env.RABBITMQ_IDENTITY_QUEUE ?? 'community.identity-events',
    identityRetryQueue: process.env.RABBITMQ_IDENTITY_RETRY_QUEUE ?? 'community.identity-events.retry.30s',
    identityDeadLetterQueue: process.env.RABBITMQ_IDENTITY_DLQ ?? 'community.identity-events.dlq',
    identityBindings: list(process.env.RABBITMQ_IDENTITY_BINDINGS, [
      'identity.account.blocked.v1',
      'identity.account.deleted.v1',
      'identity.account.unblocked.v1',
    ]),
    prefetch: int(process.env.RABBITMQ_PREFETCH, 20, 1),
    retryTtlMs: int(process.env.RABBITMQ_RETRY_TTL_MS, 30000, 1000),
    maxRetries: int(process.env.RABBITMQ_MAX_RETRIES, 5, 0),
    maxMessageBytes: int(process.env.RABBITMQ_MAX_MESSAGE_BYTES, 262144, 1024),
    queueMaxBytes: int(process.env.RABBITMQ_QUEUE_MAX_BYTES, 104857600, 1048576),
    pollMs: int(process.env.OUTBOX_POLL_MS, 1000, 100),
    batchSize: int(process.env.OUTBOX_BATCH_SIZE, 100, 1),
    leaseSeconds: int(process.env.OUTBOX_LEASE_SECONDS, 60, 5),
  },
  notifications: {
    enabled: bool(process.env.COMMUNITY_NOTIFICATIONS_ENABLED, false),
    baseUrl: process.env.NOTIFICATIONS_BASE_URL ?? '',
    audience: process.env.NOTIFICATIONS_SERVICE_AUDIENCE ?? 'notifications-internal',
    requiredScope: 'notifications:deliver',
  },
  rateLimit: {
    windowMs: int(process.env.RATE_LIMIT_WINDOW_MS, 60000, 1000),
    maxWrites: int(process.env.RATE_LIMIT_MAX_WRITES, 60, 1),
    maxPublicReads: int(process.env.RATE_LIMIT_MAX_PUBLIC_READS, 90, 1),
    maxPublicIpReads: int(process.env.RATE_LIMIT_MAX_PUBLIC_IP_READS, 600, 1),
    maxPublicSearches: int(process.env.RATE_LIMIT_MAX_PUBLIC_SEARCHES, 20, 1),
    maxAuthenticatedReads: int(process.env.RATE_LIMIT_MAX_AUTHENTICATED_READS, 300, 1),
    backend:
      process.env.RATE_LIMIT_BACKEND ??
      ((process.env.NODE_ENV ?? 'development') === 'production' ? 'database' : 'memory'),
  },
  deprecatedAliases,
};
