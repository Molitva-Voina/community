const settings = require('./settings');
const { createPrivateKey } = require('node:crypto');
const isPlaceholder = (value) => /^(change[-_]?me|postgres)([-_].*)?$/i.test(String(value ?? ''));
const isDockerDnsName = (value) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(value);

function validateDeploymentUrl(name, value, { publicUrl = false } = {}) {
  if (!value) return;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute URL`);
  }
  if (publicUrl || !settings.deployment.docker) {
    if (parsed.protocol !== 'https:') throw new Error(`${name} must use HTTPS in production`);
    if (['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) {
      throw new Error(`${name} must not use localhost in production`);
    }
    return;
  }
  if (parsed.protocol !== 'http:') throw new Error(`${name} must use HTTP when DOCKER=true`);
  if (!isDockerDnsName(parsed.hostname)) {
    throw new Error(`${name} must use a Docker DNS service name when DOCKER=true`);
  }
}

function validateConfiguration() {
  if (!settings.api.serviceName.trim()) {
    throw new Error('Missing or invalid configuration: API_SERVICE_NAME');
  }
  if (settings.serviceAuth.ttlSeconds > 300) {
    throw new Error('SERVICE_JWT_TTL_SECONDS must be <= 300');
  }
  if (settings.serviceAuth.maxTtlSeconds > 300) {
    throw new Error('SERVICE_JWT_MAX_TTL_SECONDS must be <= 300');
  }
  if (settings.api.nodeEnv === 'production') {
    if (!/^(true|false)$/i.test(String(settings.deployment.dockerRaw ?? ''))) {
      throw new Error('DOCKER must be explicitly true or false in production');
    }
    for (const [name, value] of [
      ['DATABASE_URL', settings.database.url],
      ['JWT_ISSUER', settings.auth.issuer],
      ['JWT_AUDIENCE', settings.auth.audience],
      ['IDENTITY_ACCESS_JWKS_URL', settings.auth.accessJwksUrl],
      ['IDENTITY_BASE_URL', settings.identity.baseUrl],
      ['COMMUNITY_S3_INTERNAL_ENDPOINT', settings.storage.internalEndpoint],
      ['COMMUNITY_S3_PUBLIC_ENDPOINT', settings.storage.publicEndpoint],
      ['COMMUNITY_S3_BUCKET', settings.storage.bucket],
      ['COMMUNITY_S3_ACCESS_KEY', settings.storage.accessKeyId],
      ['COMMUNITY_S3_SECRET_KEY', settings.storage.secretAccessKey],
      ['CLAMAV_HOST', settings.clamav.host],
      ['RABBITMQ_URL', settings.eventBus.url],
      ['COMMUNITY_INVITATION_ENCRYPTION_KEY', settings.invitation.encryptionKey],
    ]) {
      if (!value) throw new Error(`Missing production configuration: ${name}`);
    }
    for (const [name, value] of [
      ['COMMUNITY_SERVICE_PRIVATE_KEY', settings.serviceAuth.privateKey],
      ['COMMUNITY_SERVICE_KEY_ID', settings.serviceAuth.keyId],
      ['IDENTITY_SERVICE_JWKS_URL', settings.serviceAuth.identityJwksUrl],
    ]) {
      if (!value) throw new Error(`Missing production configuration: ${name}`);
    }
    if (settings.serviceAuth.allowSharedSecretDev) {
      throw new Error('ALLOW_SHARED_SECRET_SERVICE_AUTH is forbidden in production');
    }
    if (settings.auth.allowInsecureDevTokens) {
      throw new Error('ALLOW_INSECURE_DEV_TOKENS is forbidden in production');
    }
    if (!settings.api.metricsBearerToken) {
      throw new Error('Missing production configuration: METRICS_BEARER_TOKEN');
    }
    if (settings.rateLimit.backend !== 'database') {
      throw new Error('RATE_LIMIT_BACKEND must be database in production');
    }
    if ([...settings.invitation.encryptionKey].length < 32) {
      throw new Error('COMMUNITY_INVITATION_ENCRYPTION_KEY must contain at least 32 characters');
    }
    for (const [name, value] of [
      ['COMMUNITY_S3_ACCESS_KEY', settings.storage.accessKeyId],
      ['COMMUNITY_S3_SECRET_KEY', settings.storage.secretAccessKey],
      ['METRICS_BEARER_TOKEN', settings.api.metricsBearerToken],
      ['COMMUNITY_INVITATION_ENCRYPTION_KEY', settings.invitation.encryptionKey],
    ]) {
      if (isPlaceholder(value)) throw new Error(`${name} must not use a default value in production`);
    }
    let databasePassword = '';
    try {
      databasePassword = decodeURIComponent(new URL(settings.database.url).password);
    } catch {}
    if (['change-me', 'change_me', 'postgres'].includes(databasePassword)) {
      throw new Error('DATABASE_URL must not contain a default password in production');
    }
    try {
      const key = createPrivateKey(settings.serviceAuth.privateKey);
      if (key.asymmetricKeyType !== 'rsa') throw new Error('not RSA');
    } catch {
      throw new Error('COMMUNITY_SERVICE_PRIVATE_KEY must be a valid RSA private key');
    }
    validateDeploymentUrl('IDENTITY_BASE_URL', settings.identity.baseUrl);
    validateDeploymentUrl('IDENTITY_ACCESS_JWKS_URL', settings.auth.accessJwksUrl);
    validateDeploymentUrl('IDENTITY_SERVICE_JWKS_URL', settings.serviceAuth.identityJwksUrl);
    validateDeploymentUrl('COMMUNITY_S3_INTERNAL_ENDPOINT', settings.storage.internalEndpoint);
    validateDeploymentUrl('COMMUNITY_S3_PUBLIC_ENDPOINT', settings.storage.publicEndpoint, { publicUrl: true });
    if (settings.notifications.enabled) {
      validateDeploymentUrl('NOTIFICATIONS_BASE_URL', settings.notifications.baseUrl);
    }
    if (!settings.eventBus.url.startsWith('amqps://')) {
      throw new Error('RABBITMQ_URL must use AMQPS in production');
    }
    try {
      const rabbitUrl = new URL(settings.eventBus.url);
      if (!rabbitUrl.username || !settings.eventBus.passwordFile) throw new Error('missing credentials');
      if (rabbitUrl.password) throw new Error('password must not be embedded in URL');
      if (rabbitUrl.username === 'guest') {
        throw new Error('default credentials');
      }
    } catch {
      throw new Error('RABBITMQ_URL must include non-default service credentials');
    }
    for (const [name, value] of [
      ['RABBITMQ_TLS_CA_FILE', settings.eventBus.tlsCaFile],
      ['RABBITMQ_TLS_CERT_FILE', settings.eventBus.tlsCertFile],
      ['RABBITMQ_TLS_KEY_FILE', settings.eventBus.tlsKeyFile],
    ]) {
      if (!value) throw new Error(`Missing production configuration: ${name}`);
    }
    if (settings.notifications.enabled && !settings.notifications.baseUrl) {
      throw new Error('Missing production configuration: NOTIFICATIONS_BASE_URL');
    }
  }
}

module.exports = { validateConfiguration };
