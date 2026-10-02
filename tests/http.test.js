const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../src/app');
const prisma = require('../src/config/prisma');
const settings = require('../src/config/settings');

test('health and OpenAPI endpoints expose stable contracts', async (t) => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const health = await fetch(`${base}/health`).then((response) => response.json());
  assert.equal(health.data.status, 'ok');
  assert.equal(typeof health.meta.requestId, 'string');
  const document = await fetch(`${base}/openapi`).then((response) => response.json());
  assert.equal(document.openapi, '3.1.0');
  assert.ok(Object.keys(document.paths).length >= 80);
  assert.ok(document.paths['/v1/groups/{groupId}/transfer-ownership'].post);
  assert.equal(document.info.version, '2.0.0');
  assert.deepEqual(document.paths['/v1/feed'].get.security, [{}, { bearerAuth: [] }]);
  assert.deepEqual(document.paths['/metrics'].get.security, [{ metricsAuth: [] }]);
  assert.deepEqual(document.paths['/internal/v1/events/identity'].post.security, [{ identityServiceAuth: [] }]);
  assert.equal(document.paths['/internal/v1/events/identity'].post.requestBody.required, true);
  assert.equal(
    document.paths['/internal/v1/events/identity'].post.requestBody.content['application/json'].schema.$ref,
    '#/components/schemas/IdentityEvent',
  );
  assert.deepEqual(document.paths['/v1/groups/{groupId}/members'].get.security, [{ bearerAuth: [] }]);
  assert.ok(document.components.schemas.PublicGroup);
  assert.ok(document.components.schemas.PrayerRequestTopic);
  assert.ok(document.components.schemas.PrayerRequestTopicAdmin);
  assert.ok(document.components.schemas.MiraclePublic);
  assert.ok(document.components.schemas.MiraclePrivate);
  assert.deepEqual(document.paths['/v1/groups/{groupId}/prayer-requests'].get.security, [{}, { bearerAuth: [] }]);
  assert.deepEqual(document.paths['/v1/groups/{groupId}/prayer-requests'].post.security, [{ bearerAuth: [] }]);
  assert.deepEqual(document.paths['/v1/admin/prayer-request-topics'].get.security, [{ bearerAuth: [] }]);
  assert.deepEqual(document.paths['/v1/miracles'].get.security, [{}, { bearerAuth: [] }]);
  assert.deepEqual(document.paths['/v1/miracles/{miracleId}'].delete.security, [{ bearerAuth: [] }]);
  assert.deepEqual(document.paths['/v1/admin/miracles/moderation'].get.security, [{ bearerAuth: [] }]);
  assert.deepEqual(document.paths['/v1/admin/prayer-requests/moderation'].get.security, [{ bearerAuth: [] }]);
  assert.equal(
    document.paths['/v1/admin/prayer-request-topics'].post.requestBody.content['application/json'].schema.$ref,
    '#/components/schemas/PrayerRequestTopicCreateRequest',
  );
  assert.ok(document.paths['/v1/admin/groups/{groupId}/timezone'].patch);
  assert.ok(document.components.schemas.PublicGroup.required.includes('timezone'));
  assert.deepEqual(document.components.schemas.AdminTimezoneUpdateRequest.required, ['timezone', 'reason']);
  assert.equal(
    document.paths['/v1/groups'].post.requestBody.content['application/json'].schema.$ref,
    '#/components/schemas/ReligiousCommunityCreateRequest',
  );
  assert.deepEqual(document.components.schemas.ReligiousCommunityCreateRequest.required, ['name']);
  const membersResponse = await fetch(`${base}/v1/groups/1/members`);
  assert.equal(membersResponse.status, 401);
  assert.equal((await membersResponse.json()).error.code, 'AUTH_REQUIRED');
  assert.match(membersResponse.headers.get('vary'), /Authorization/);
  assert.equal(membersResponse.headers.get('cache-control'), 'no-store');
  const invalidTokenResponse = await fetch(`${base}/v1/groups`, { headers: { authorization: 'Bearer invalid' } });
  assert.equal(invalidTokenResponse.status, 401);
  assert.equal((await invalidTokenResponse.json()).error.code, 'AUTH_INVALID');
  assert.match(invalidTokenResponse.headers.get('vary'), /Authorization/);
  assert.equal(invalidTokenResponse.headers.get('cache-control'), 'private, no-store');
  for (const [path, pathItem] of Object.entries(document.paths)) {
    if (!path.startsWith('/v1/')) continue;
    for (const [method, operation] of Object.entries(pathItem)) {
      if (JSON.stringify(operation.security) !== JSON.stringify([{ bearerAuth: [] }])) continue;
      const url = path.replace(/\{[^}]+\}/g, '1');
      const withBody = ['post', 'patch', 'put'].includes(method);
      const response = await fetch(`${base}${url}`, {
        method: method.toUpperCase(),
        ...(withBody ? { headers: { 'content-type': 'application/json' }, body: '{}' } : {}),
      });
      assert.equal(response.status, 401, `${method.toUpperCase()} ${url} must authenticate before validation`);
      assert.equal((await response.json()).error.code, 'AUTH_REQUIRED');
    }
  }
  const missing = await fetch(`${base}/does-not-exist`).then((response) => response.json());
  assert.equal(missing.error.code, 'RESOURCE_NOT_FOUND');

  settings.api.metricsBearerToken = 'test-metrics-token';
  const metricsWithoutToken = await fetch(`${base}/metrics`);
  assert.equal(metricsWithoutToken.status, 401);
  assert.equal((await metricsWithoutToken.json()).error.code, 'METRICS_AUTH_REQUIRED');
  const metricsWithWrongToken = await fetch(`${base}/metrics`, {
    headers: { authorization: 'Bearer wrong-token' },
  });
  assert.equal(metricsWithWrongToken.status, 401);
  assert.equal((await metricsWithWrongToken.json()).error.code, 'METRICS_TOKEN_INVALID');
  const metricsResponse = await fetch(`${base}/metrics`, { headers: { authorization: 'Bearer test-metrics-token' } });
  assert.equal(metricsResponse.status, 200);
  const metrics = await metricsResponse.text();
  assert.match(metrics, /# TYPE community_http_request_duration_seconds histogram/);
  assert.match(
    metrics,
    new RegExp(
      'community_http_request_duration_seconds_bucket\\{[^\\n]*route="/health"' +
        '[^\\n]*status_class="2xx"[^\\n]*le="\\+Inf"\\} 1',
    ),
  );
  assert.match(metrics, /community_http_requests_total\{[^\n]*route="\/health"[^\n]*status_class="2xx"/);
  assert.doesNotMatch(metrics, /endpoint=|status="/);

  const rawEvent = JSON.stringify({
    eventId: '550e8400-e29b-41d4-a716-446655440999',
    type: 'user.blocked',
    userId: '42',
    version: '1',
    occurredAt: '2026-09-05T10:00:00.000Z',
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const invalidCallback = await fetch(`${base}/internal/v1/events/identity`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-callback-timestamp': timestamp,
      'x-callback-signature': `sha256=${'0'.repeat(64)}`,
    },
    body: rawEvent,
  });
  assert.equal(invalidCallback.status, 401);
  assert.equal((await invalidCallback.json()).error.code, 'SERVICE_AUTH_REQUIRED');

  const unauthenticatedMalformedJson = await fetch(`${base}/internal/v1/events/identity`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{',
  });
  assert.equal(unauthenticatedMalformedJson.status, 401);
  assert.equal((await unauthenticatedMalformedJson.json()).error.code, 'SERVICE_AUTH_REQUIRED');
});
