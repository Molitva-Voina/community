const identityClient = require('./identity-client');

const cache = new Map();
const TTL_MS = 60_000;

async function getMany(userIds) {
  const now = Date.now();
  const unique = [...new Set(userIds.map(String))];
  const missing = unique.filter((id) => !cache.has(id) || cache.get(id).expiresAt <= now);
  if (missing.length) {
    const profiles = await identityClient.resolvePublicProfiles(missing);
    for (const profile of profiles) cache.set(String(profile.id), { value: profile, expiresAt: now + TTL_MS });
    const found = new Set(profiles.map((profile) => String(profile.id)));
    for (const id of missing) {
      if (!found.has(id))
        cache.set(id, { value: { id, displayName: 'Пользователь', avatarUrl: null }, expiresAt: now + TTL_MS });
    }
  }
  return unique.map((id) => cache.get(id)?.value).filter(Boolean);
}

module.exports = { getMany };
