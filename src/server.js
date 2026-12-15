const { validateConfiguration } = require('./config/validate');

validateConfiguration();

const app = require('./app');
const settings = require('./config/settings');
const { logger } = require('./config/logger');
const prisma = require('./config/prisma');
const eventPublisher = require('./integrations/event-publisher');
const rabbitmq = require('./integrations/rabbitmq');
const identityEventConsumer = require('./integrations/identity-event-consumer');
const storageClient = require('./integrations/storage-client');
const storageCleanupWorker = require('./services/storage-cleanup-worker');
const { version: appVersion } = require('../package.json');

const server = app.listen(settings.api.port, async () => {
  let schemaReady = false;
  try {
    await storageClient.ensureBucket();
    const [migrationState] = await prisma.$queryRaw`
      SELECT COUNT(*)::int AS "pendingFailed"
      FROM "_prisma_migrations"
      WHERE finished_at IS NULL AND rolled_back_at IS NULL
    `;
    schemaReady = migrationState.pendingFailed === 0;
  } catch (error) {
    logger.error({ err: error }, 'Не удалось проверить состояние схемы при запуске');
  }
  logger.info(
    {
      appVersion,
      port: settings.api.port,
      schemaReady,
    },
    `${settings.api.serviceName} service started`,
  );
  for (const alias of settings.deprecatedAliases) {
    logger.warn(alias, 'Используется deprecated имя переменной окружения');
  }
});
const expiryTimer = require('./jobs/expiry').start();
const outboxTimer = eventPublisher.startWorker();
const cleanupTimer = storageCleanupWorker.startWorker();
const identityConsumer = identityEventConsumer.start();

function shutdown(signal) {
  logger.info({ signal }, 'Shutting down');
  clearInterval(expiryTimer);
  if (outboxTimer) clearInterval(outboxTimer);
  if (cleanupTimer) clearInterval(cleanupTimer);
  server.close(async () => {
    await identityConsumer.close().catch(() => {});
    await rabbitmq.close().catch(() => {});
    await prisma.$disconnect().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

module.exports = server;
