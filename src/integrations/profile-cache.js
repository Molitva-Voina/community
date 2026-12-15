const identityClient = require('./identity-client');

const cache = new Map();
const TTL_MS = 60_000;
const LIMIT = 5000;
function put(id, entry) {
  cache.delete(id);
  cache.set(id, entry);
  if (cache.size > LIMIT) cache.delete(cache.keys().next().value);
}
function prune(now = Date.now()) {
  for (const [id, item] of cache) if (item.expiresAt <= now) cache.delete(id);
}

async function getMany(userIds) {
  const now = Date.now();
  const unique = [...new Set(userIds.map(String))];
  const resolved = new Map();
  const missing = unique.filter((id) => {
    const item = cache.get(id);
    if (!item || item.expiresAt <= now) return true;
    resolved.set(id, item.value);
    put(id, item);
    return false;
  });
  if (missing.length) {
    const profiles = await identityClient.resolvePublicProfiles(missing);
    for (const profile of profiles) resolved.set(String(profile.id), profile);

    for (const id of missing) {
      if (!resolved.has(id)) resolved.set(id, { id, displayName: 'Пользователь', avatarUrl: null });
      put(id, { value: resolved.get(id), expiresAt: now + TTL_MS });
    }
  }
  return unique.map((id) => resolved.get(id)).filter(Boolean);
}

module.exports = { getMany, prune, size: () => cache.size };
