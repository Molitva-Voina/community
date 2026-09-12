const settings = require('../config/settings');
const { getServiceToken } = require('./service-token');
const { requestJson } = require('./http');

async function deliver(delivery, idempotencyKey) {
  if (!settings.notifications.enabled) throw new Error('Community notifications adapter is disabled');
  if (!settings.notifications.baseUrl) throw new Error('Notifications Service is not configured');
  const token = getServiceToken(settings.notifications.audience, [settings.notifications.requiredScope]);
  if (!token) throw new Error('Notifications service JWT is not configured');
  return requestJson(
    `${settings.notifications.baseUrl}/internal/v1/deliveries`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify(delivery),
    },
    5000,
    'Notifications Service',
  );
}

module.exports = { deliver };
