const { URLSearchParams } = require('node:url');
const settings = require('../config/settings');
const { errors } = require('../errors/app-error');
const { requestJson } = require('./http');

function headers(scopes) {
  const { getIdentityServiceToken } = require('./service-token');
  const token = getIdentityServiceToken(scopes);
  return { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

async function verifyUserAvailability(userId) {
  if (!settings.identity.baseUrl) throw errors.unavailable('DEPENDENCY_UNAVAILABLE', 'Identity Service не настроен');
  const payload = await requestJson(
    `${settings.identity.baseUrl}/internal/v1/users/${userId}/context`,
    { headers: headers(['identity.users.context.read']) },
    settings.identity.timeoutMs,
    'Identity Service',
  );
  const data = payload?.data ?? payload;
  if (!data || data.status !== 'ACTIVE') throw errors.unprocessable('USER_UNAVAILABLE', 'Пользователь недоступен');
  return { ...data, available: true };
}

async function resolvePublicProfiles(userIds) {
  if (!settings.identity.baseUrl || userIds.length === 0) return [];
  try {
    const payload = await requestJson(
      `${settings.identity.baseUrl}/internal/v1/users/context/batch`,
      {
        method: 'POST',
        headers: headers(['identity.users.context.read']),
        body: JSON.stringify({ userIds: userIds.map(String) }),
      },
      settings.identity.timeoutMs,
      'Identity Service',
    );
    const rows = payload?.data ?? payload;
    if (!Array.isArray(rows)) return [];
    return rows.map((row) => ({
      id: String(row.id),
      displayName: row.profile?.displayName ?? 'Пользователь',
      avatarUrl: row.profile?.avatarUrl ?? null,
    }));
  } catch {
    return [];
  }
}

async function searchCommunityFounders(q) {
  const unavailable = () => errors.unavailable('DEPENDENCY_UNAVAILABLE', 'Поиск по основателям временно недоступен');
  if (!settings.identity.baseUrl) throw unavailable();
  const names = new Map();
  let after;
  do {
    const params = new URLSearchParams({ q });
    if (after) params.set('after', after);
    const response = await requestJson(
      `${settings.identity.baseUrl}/internal/v1/users/community-founders?${params}`,
      { headers: headers(['identity.users.context.read']) },
      settings.identity.timeoutMs,
      'Identity Service',
    );
    const page = response?.data;
    if (!Array.isArray(page?.items)) throw unavailable();
    if (page.nextCursor && (!/^[1-9]\d*$/.test(page.nextCursor) || BigInt(page.nextCursor) <= BigInt(after || 0))) {
      throw unavailable();
    }
    for (const founder of page.items) {
      if (!/^[1-9]\d*$/.test(founder?.id) || typeof founder.name !== 'string') throw unavailable();
      names.set(BigInt(founder.id), founder.name);
    }
    after = page.nextCursor;
  } while (after);
  return names;
}

async function getAuthorizationContext(userId) {
  if (!settings.identity.baseUrl) throw errors.unavailable('DEPENDENCY_UNAVAILABLE', 'Identity Service не настроен');
  const payload = await requestJson(
    `${settings.identity.baseUrl}/internal/v1/users/${userId}/context`,
    { headers: headers(['identity.users.context.read']) },
    settings.identity.timeoutMs,
    'Identity Service',
  );
  const data = payload?.data ?? payload;
  if (!data) throw errors.unavailable('DEPENDENCY_UNAVAILABLE', 'Identity Service вернул пустой контекст');
  return {
    status: data.status,
    permissions: new Set(Array.isArray(data.permissions) ? data.permissions : []),
  };
}

module.exports = { searchCommunityFounders, verifyUserAvailability, resolvePublicProfiles, getAuthorizationContext };
