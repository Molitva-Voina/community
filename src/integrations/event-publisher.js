const { logger } = require('../config/logger');
const { randomUUID } = require('node:crypto');
const prisma = require('../config/prisma');
const settings = require('../config/settings');
const rabbitmq = require('./rabbitmq');

const ALLOWED_EVENT_TYPES = new Set([
  'community.group.created.v1',
  'community.group.updated.v1',
  'community.group.deleted.v1',
  'community.post.published.v1',
  'community.post.deleted.v1',
]);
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
  if (!ALLOWED_EVENT_TYPES.has(eventType)) {
    logger.debug({ domainEvent: eventType }, 'Event has no registered consumer and was not added to outbox');
    return null;
  }
  assertSafePayload(payload);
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

async function publishAfterCommit(eventType, payload, metadata) {
  const event = await record(prisma, eventType, payload, metadata);
  logger.info({ outboxEventId: String(event.id), domainEvent: eventType }, 'Domain event persisted');
  return event;
}

function envelope(event) {
  const match = event.eventType.match(/^(.*)\.v([1-9][0-9]*)$/);
  if (!match || !ALLOWED_EVENT_TYPES.has(event.eventType)) throw new Error('Outbox event type is not publishable');
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(event.correlationId ?? '')) {
    throw new Error('Outbox correlationId is invalid');
  }
  assertSafePayload(event.payload);
  return {
    eventId: event.eventId,
    eventType: match[1],
    eventVersion: Number(match[2]),
    occurredAt: event.createdAt.toISOString(),
    producer: 'community',
    correlationId: event.correlationId ?? null,
    causationId: event.causationId ?? null,
    payload: event.payload,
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
      await prisma.outboxEvent.update({
        where: { id: event.id },
        data: { status: 'PUBLISHED', publishedAt: new Date(), lastError: null },
      });
    } catch (error) {
      const delaySeconds = Math.min(300, 2 ** Math.min(event.attempts, 8));
      await prisma.outboxEvent.update({
        where: { id: event.id },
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
  ALLOWED_EVENT_TYPES,
  assertSafePayload,
  envelope,
  record,
  publishAfterCommit,
  publishPending,
  startWorker,
  health: rabbitmq.health,
};
