const { spawnSync } = require('node:child_process');

if (!process.env.npm_execpath) {
  console.error('Запускайте проверку командой pnpm verify.');
  process.exit(1);
}

const commands = ['format:check', 'lint', 'db:validate', 'db:generate', 'test', 'test:integration'];
for (const command of commands) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, command], {
    env: process.env,
    stdio: 'inherit',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
