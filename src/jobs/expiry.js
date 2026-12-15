const db = require('../config/prisma');
const { logger } = require('../config/logger');
const cache = require('../integrations/profile-cache');
const rateLimit = require('../middleware/rate-limit');
const stats = {};
async function sweep() {
  cache.prune();
  rateLimit.prune();
  for (const name of ['rateLimitBucket', 'idempotencyRecord']) {
    const model = db[name];
    const cutoff = new Date();
    for (let i = 0; i < 10; i++) {
      const rows = await model.findMany({
        where: { expiresAt: { lt: cutoff } },
        orderBy: { expiresAt: 'asc' },
        take: 500,
        select: name === 'rateLimitBucket' ? { key: true, windowStart: true } : { id: true },
      });
      if (rows.length) await model.deleteMany({ where: { expiresAt: { lt: cutoff }, OR: rows } });
      if (rows.length < 500) break;
    }
    const oldest = await model.findFirst({ orderBy: { expiresAt: 'asc' }, select: { expiresAt: true } });
    stats[name] = Math.max(0, (Date.now() - (oldest?.expiresAt.getTime() ?? Date.now())) / 1000);
  }
}
function start() {
  let running;
  const tick = () => {
    running ??= sweep()
      .catch((err) => logger.error({ err }, 'Expiry cleanup failed'))
      .finally(() => {
        running = null;
      });
  };
  tick();
  return setInterval(tick, 60000).unref();
}
module.exports = { start, sweep, stats };
