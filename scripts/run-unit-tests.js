const { spawnSync } = require('node:child_process');

const files = [
  'tests/config-validation.test.js',
  'tests/contract.test.js',
  'tests/http.test.js',
  'tests/group-activity.test.js',
  'tests/identity-client.test.js',
  'tests/invitation-token.test.js',
  'tests/service-auth.test.js',
  'tests/unit.test.js',
];
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...files], {
  stdio: 'inherit',
});

process.exit(result.status ?? 1);
