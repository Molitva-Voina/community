const rabbitmq = require('./rabbitmq');
const identityEvents = require('../services/identity-events-service');

const TYPE_MAP = Object.freeze({
  'identity.account.blocked': 'user.blocked',
  'identity.account.deleted': 'user.deleted',
  'identity.account.unblocked': 'user.restored',
});

function invalid(message) {
  const error = new Error(message);
  error.permanent = true;
  return error;
}

function parseEnvelope(content, routingKey) {
  let envelope;
  try {
    envelope = JSON.parse(content.toString('utf8'));
  } catch {
    throw invalid('Invalid JSON envelope');
  }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw invalid('Invalid envelope');
  const envelopeFields = new Set([
    'eventId',
    'eventType',
    'eventVersion',
    'occurredAt',
    'producer',
    'correlationId',
    'causationId',
    'payload',
  ]);
  if (Object.keys(envelope).some((field) => !envelopeFields.has(field))) throw invalid('Unknown envelope field');
  const eventType = String(envelope.eventType ?? '');
  const eventVersion = Number(envelope.eventVersion);
  if (!TYPE_MAP[eventType] || eventVersion !== 1 || routingKey !== `${eventType}.v${eventVersion}`) {
    throw invalid('Identity event type or routing key is not allowed');
  }
  if (envelope.producer !== 'identity') throw invalid('Identity event producer mismatch');
  if (typeof envelope.correlationId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(envelope.correlationId)) {
    throw invalid('Identity event correlationId invalid');
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(envelope.eventId ?? '')) {
    throw invalid('Identity eventId must be UUID');
  }
  if (!envelope.payload || typeof envelope.payload !== 'object') throw invalid('Identity event payload missing');
  const payloadFields = new Set(['userId', 'status', 'authorizationVersion']);
  if (Object.keys(envelope.payload).some((field) => !payloadFields.has(field))) throw invalid('Unknown payload field');
  const userId = String(envelope.payload.userId ?? '');
  const version = String(envelope.payload.authorizationVersion ?? '');
  if (!/^[1-9][0-9]*$/.test(userId) || !/^[1-9][0-9]*$/.test(version)) throw invalid('Identity event IDs invalid');
  const expectedStatus = eventType.endsWith('.blocked')
    ? 'BLOCKED'
    : eventType.endsWith('.deleted')
      ? 'DELETED'
      : 'ACTIVE';
  if (envelope.payload.status !== expectedStatus) throw invalid('Identity event status mismatch');
  const occurredAt = new Date(envelope.occurredAt);
  if (Number.isNaN(occurredAt.getTime())) throw invalid('Identity event occurredAt invalid');
  return {
    eventId: envelope.eventId,
    type: TYPE_MAP[eventType],
    userId: BigInt(userId),
    version: BigInt(version),
    occurredAt,
  };
}

async function handle(content, routingKey) {
  const result = await identityEvents.handleIdentityEvent(parseEnvelope(content, routingKey));
  return result;
}

function start() {
  return rabbitmq.startConsumer(handle);
}

module.exports = { start, handle, parseEnvelope, TYPE_MAP };
