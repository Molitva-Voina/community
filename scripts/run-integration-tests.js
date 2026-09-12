const { spawnSync } = require('node:child_process');

if (!process.env.DATABASE_URL) {
  console.error('Для integration suite требуется DATABASE_URL с применёнными миграциями.');
  process.exit(1);
}
for (const name of [
  'COMMUNITY_S3_INTERNAL_ENDPOINT',
  'COMMUNITY_S3_PUBLIC_ENDPOINT',
  'COMMUNITY_S3_ACCESS_KEY',
  'COMMUNITY_S3_SECRET_KEY',
  'CLAMAV_HOST',
  'RABBITMQ_URL',
  'RABBITMQ_IDENTITY_TEST_URL',
  'RABBITMQ_ADMIN_TEST_URL',
]) {
  if (!process.env[name]) {
    console.error(`Для v8 integration suite требуется ${name}.`);
    process.exit(1);
  }
}

const result = spawnSync(
  process.execPath,
  ['--test', '--test-concurrency=1', 'tests/integration.test.js', 'tests/v8-integration.test.js'],
  {
    env: { ...process.env, RUN_INTEGRATION_TESTS: 'true' },
    stdio: 'inherit',
  },
);

process.exit(result.status ?? 1);
