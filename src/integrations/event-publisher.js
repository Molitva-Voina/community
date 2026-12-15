const { logger } = require('../config/logger');
const { randomUUID } = require('node:crypto');
const prisma = require('../config/prisma');
const settings = require('../config/settings');
const rabbitmq = require('./rabbitmq');

const id = (value) => typeof value === 'string' && /^[1-9]\d*$/.test(value);
const post = { groupId: id, postId: id };
const contracts = {
  'community.group.created.v1': {
    groupId: id,
    groupType: (value) => ['PUBLIC', 'PRIVATE', 'INVITE_ONLY'].includes(value),
  },
  'community.group.updated.v1': {
    groupId: id,
    status: (value) => value === undefined || ['ACTIVE', 'ARCHIVED', 'SUSPENDED'].includes(value),
  },
  'community.group.deleted.v1': { groupId: id, status: (value) => value === 'DELETED' },
  'community.post.published.v1': post,
  'community.post.deleted.v1': post,
};
const eventTypes = Object.freeze(Object.keys(contracts));

function validate(eventType, payload) {
  if (!Object.hasOwn(contracts, eventType)) throw new Error(`Unknown integration event: ${eventType}`);
  assertSafePayload(payload);
  const fields = contracts[eventType];
  if (
    !payload ||
    Object.keys(payload).some((key) => !Object.hasOwn(fields, key)) ||
    Object.entries(fields).some(([key, valid]) => !valid(payload[key]))
  ) {
    throw new Error(`Invalid payload for ${eventType}`);
  }
}
const FORBIDDEN_PAYLOAD_KEYS =
  /(?:body|text|message|presigned|uploadUrl|downloadUrl|email|token|storageKey|objectKey)/i;

function assertSafePayload(value, path = '') {
  if (value == null || typeof value !== 'object') return;
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_PAYLOAD_KEYS.test(key)) throw new Error(`Unsafe event payload field: ${path}${key}`);
    assertSafePayload(nested, `${path}${key}.`);
  }
}

async function record(tx, eventType, payload, metadata = {}) {
  validate(eventType, payload);
  const eventId = randomUUID();
  return tx.outboxEvent.create({
    data: {
      eventId,
      eventType,
      payload,
      correlationId: metadata.correlationId ?? eventId,
      causationId: metadata.causationId ?? null,
    },
  });
}

function envelope(event) {
  const match = event.eventType.match(/^(.*)\.v([1-9][0-9]*)$/);
  if (!match) throw new Error('Outbox event type is not publishable');
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(event.correlationId ?? '')) {
    throw new Error('Outbox correlationId is invalid');
  }
  assertSafePayload(event.payload);
  // Older publishers persisted these internal labels before the v1 contract was enforced.
  const payload = { ...event.payload };
  if (
    event.eventType === 'community.group.updated.v1' &&
    ['weekly_schedule', 'community_settings'].includes(payload.change)
  ) {
    delete payload.change;
  }
  validate(event.eventType, payload);
  return {
    eventId: event.eventId,
    eventType: match[1],
    eventVersion: Number(match[2]),
    occurredAt: event.createdAt.toISOString(),
    producer: 'community',
    correlationId: event.correlationId ?? null,
    causationId: event.causationId ?? null,
    payload,
  };
}

async function deliver(event) {
  const body = envelope(event);
  await rabbitmq.publishJson(settings.eventBus.exchange, event.eventType, body, {
    messageId: event.eventId,
    correlationId: event.correlationId ?? undefined,
    type: event.eventType,
    appId: 'community',
  });
}

async function publishPending() {
  const events = await prisma.$queryRaw`
    WITH candidates AS (
      SELECT id
      FROM community.outbox_events
      WHERE status IN ('PENDING', 'PUBLISHING') AND available_at <= now()
      ORDER BY id
      FOR UPDATE SKIP LOCKED
      LIMIT ${settings.eventBus.batchSize}
    )
    UPDATE community.outbox_events AS events
    SET status = 'PUBLISHING',
        available_at = now() + (${settings.eventBus.leaseSeconds} * interval '1 second'),
        attempts = attempts + 1
    FROM candidates
    WHERE events.id = candidates.id
    RETURNING events.id,
              events.event_id AS "eventId",
              events.event_type AS "eventType",
              events.payload,
              events.status,
              events.attempts,
              events.available_at AS "availableAt",
              events.created_at AS "createdAt",
              events.published_at AS "publishedAt",
              events.last_error AS "lastError",
              events.correlation_id AS "correlationId",
              events.causation_id AS "causationId"
  `;
  for (const event of events) {
    try {
      await deliver(event);
      await prisma.outboxEvent.updateMany({
        where: { id: event.id, status: 'PUBLISHING', attempts: event.attempts },
        data: { status: 'PUBLISHED', publishedAt: new Date(), lastError: null },
      });
    } catch (error) {
      const delaySeconds = Math.min(300, 2 ** Math.min(event.attempts, 8));
      await prisma.outboxEvent.updateMany({
        where: { id: event.id, status: 'PUBLISHING', attempts: event.attempts },
        data: {
          status: 'PENDING',
          availableAt: new Date(Date.now() + delaySeconds * 1000),
          lastError: String(error.message).slice(0, 2000),
        },
      });
    }
  }
  return events.length;
}

function startWorker() {
  if (!settings.eventBus.url) return null;
  const timer = setInterval(
    () => publishPending().catch((error) => logger.error({ err: error }, 'Outbox worker failed')),
    settings.eventBus.pollMs,
  );
  timer.unref();
  return timer;
}

module.exports = {
  eventTypes,
  assertSafePayload,
  envelope,
  record,
  publishPending,
  startWorker,
  health: rabbitmq.health,
};
