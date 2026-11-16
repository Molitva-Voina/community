const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');

process.env.NODE_ENV = 'production';
process.env.DOCKER = 'false';
process.env.DATABASE_URL = 'postgresql://community.invalid/community';
process.env.JWT_ISSUER = 'identity';
process.env.JWT_AUDIENCE = 'molitva-api';
process.env.IDENTITY_ACCESS_JWKS_URL = 'https://identity.invalid/.well-known/jwks.json';
process.env.COMMUNITY_SERVICE_PRIVATE_KEY = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ format: 'pem', type: 'pkcs8' })
  .toString();
process.env.COMMUNITY_SERVICE_KEY_ID = 'community-test-key';
process.env.IDENTITY_SERVICE_JWKS_URL = 'https://identity.invalid/.well-known/service-jwks.json';
process.env.IDENTITY_BASE_URL = 'https://identity.invalid';
process.env.METRICS_BEARER_TOKEN = 'metrics-test-token';
process.env.SERVICE_JWT_MAX_TTL_SECONDS = '300';
process.env.RATE_LIMIT_BACKEND = 'database';
process.env.ALLOW_INSECURE_DEV_TOKENS = 'false';
process.env.ALLOW_SHARED_SECRET_SERVICE_AUTH = 'false';
process.env.COMMUNITY_S3_INTERNAL_ENDPOINT = 'https://community-storage.internal';
process.env.COMMUNITY_S3_PUBLIC_ENDPOINT = 'https://community-files.invalid';
process.env.COMMUNITY_S3_BUCKET = 'community-private';
process.env.COMMUNITY_S3_ACCESS_KEY = 'community-access';
process.env.COMMUNITY_S3_SECRET_KEY = 'community-secret';
process.env.COMMUNITY_INVITATION_ENCRYPTION_KEY = 'community-invitation-encryption-test-key';
process.env.CLAMAV_HOST = 'community-clamav';
process.env.RABBITMQ_URL = 'amqps://community@rabbitmq/%2Fmolitva';
process.env.RABBITMQ_PASSWORD_FILE = '/run/secrets/rabbitmq_password';
process.env.RABBITMQ_TLS_CA_FILE = '/run/secrets/rabbitmq_tls_ca';
process.env.RABBITMQ_TLS_CERT_FILE = '/run/secrets/rabbitmq_tls_cert';
process.env.RABBITMQ_TLS_KEY_FILE = '/run/secrets/rabbitmq_tls_key';

const settings = require('../src/config/settings');
const { validateConfiguration } = require('../src/config/validate');

test('production configuration accepts secure flags and rejects insecure overrides', () => {
  assert.doesNotThrow(validateConfiguration);

  settings.auth.allowInsecureDevTokens = true;
  assert.throws(validateConfiguration, /ALLOW_INSECURE_DEV_TOKENS is forbidden in production/);
  settings.auth.allowInsecureDevTokens = false;

  settings.serviceAuth.allowSharedSecretDev = true;
  assert.throws(validateConfiguration, /ALLOW_SHARED_SECRET_SERVICE_AUTH is forbidden in production/);
  settings.serviceAuth.allowSharedSecretDev = false;

  settings.api.metricsBearerToken = '';
  assert.throws(validateConfiguration, /Missing production configuration: METRICS_BEARER_TOKEN/);
  settings.api.metricsBearerToken = 'metrics-test-token';

  settings.serviceAuth.identityJwksUrl = '';
  assert.throws(validateConfiguration, /IDENTITY_SERVICE_JWKS_URL/);
  settings.serviceAuth.identityJwksUrl = 'https://identity.invalid/.well-known/service-jwks.json';

  settings.serviceAuth.ttlSeconds = 301;
  assert.throws(validateConfiguration, /SERVICE_JWT_TTL_SECONDS must be <= 300/);
  settings.serviceAuth.ttlSeconds = 120;

  settings.serviceAuth.maxTtlSeconds = 301;
  assert.throws(validateConfiguration, /SERVICE_JWT_MAX_TTL_SECONDS must be <= 300/);
  settings.serviceAuth.maxTtlSeconds = 300;

  settings.storage.publicEndpoint = 'http://files.invalid';
  assert.throws(validateConfiguration, /COMMUNITY_S3_PUBLIC_ENDPOINT must use HTTPS/);
  settings.storage.publicEndpoint = 'https://community-files.invalid';

  settings.eventBus.url = 'amqp://rabbitmq/%2Fmolitva';
  assert.throws(validateConfiguration, /RABBITMQ_URL must use AMQPS/);
  settings.eventBus.url = 'amqps://community@rabbitmq/%2Fmolitva';
});

test('deprecated configuration aliases fail closed on conflicting values', () => {
  const { spawnSync } = require('node:child_process');
  const cases = [
    {
      env: { METRICS_BEARER_TOKEN: 'new-token', METRICS_TOKEN: 'old-token' },
      message: 'Conflicting configuration: METRICS_BEARER_TOKEN and deprecated METRICS_TOKEN',
    },
    {
      env: { IDENTITY_ACCESS_JWKS_URL: 'https://new.invalid', JWT_JWKS_URL: 'https://old.invalid' },
      message: 'Conflicting configuration: IDENTITY_ACCESS_JWKS_URL and deprecated JWT_JWKS_URL',
    },
  ];
  for (const conflict of cases) {
    const result = spawnSync(process.execPath, ['-e', "require('./src/config/settings')"], {
      cwd: require('node:path').resolve(__dirname, '..'),
      env: { ...process.env, ...conflict.env },
      encoding: 'utf8',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(conflict.message));
    assert.doesNotMatch(result.stderr, /new-token|old-token|new\.invalid|old\.invalid/);
  }
});
