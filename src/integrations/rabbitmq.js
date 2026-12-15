const amqp = require('amqplib');
const settings = require('../config/settings');
const { logger } = require('../config/logger');
const { rabbitMqConnection } = require('./rabbitmq-connection');

let connection;
let connecting;
let publisherChannel;

const state = {
  connected: false,
  publisherReady: false,
  consumerReady: false,
  published: 0,
  publishFailures: 0,
  consumed: 0,
  duplicates: 0,
  retried: 0,
  deadLettered: 0,
};

function configured() {
  return Boolean(settings.eventBus.url);
}

async function getConnection() {
  if (!configured()) throw new Error('RabbitMQ is not configured');
  if (connection) return connection;
  if (connecting) return connecting;
  const target = rabbitMqConnection(settings.eventBus, 'community');
  connecting = amqp
    .connect(target.url, target.options)
    .then((value) => {
      connection = value;
      state.connected = true;
      value.on('error', (error) => logger.error({ err: error }, 'RabbitMQ connection error'));
      value.on('close', () => {
        connection = undefined;
        publisherChannel = undefined;
        state.connected = false;
        state.publisherReady = false;
        state.consumerReady = false;
      });
      return value;
    })
    .finally(() => {
      connecting = undefined;
    });
  return connecting;
}

async function getPublisherChannel() {
  if (publisherChannel) return publisherChannel;
  const conn = await getConnection();
  const channel = await conn.createConfirmChannel();
  channel.on('close', () => {
    if (publisherChannel === channel) publisherChannel = undefined;
    state.publisherReady = false;
  });
  publisherChannel = channel;
  state.publisherReady = true;
  return channel;
}

async function publish(exchange, routingKey, body, options = {}) {
  if (body.length > settings.eventBus.maxMessageBytes) throw new Error('RabbitMQ message exceeds configured limit');
  try {
    const channel = await getPublisherChannel();
    channel.publish(exchange, routingKey, body, {
      persistent: true,
      contentType: 'application/json',
      timestamp: Math.floor(Date.now() / 1000),
      ...options,
    });
    await channel.waitForConfirms();
    state.published += 1;
  } catch (error) {
    state.publishFailures += 1;
    throw error;
  }
}

async function publishJson(exchange, routingKey, value, options = {}) {
  return publish(exchange, routingKey, Buffer.from(JSON.stringify(value)), options);
}

async function assertIdentityTopology(channel) {
  await channel.checkQueue(settings.eventBus.identityQueue);
}

function isPermanent(error) {
  return error?.permanent === true || (error?.statusCode >= 400 && error?.statusCode < 500);
}

function startConsumer(handler) {
  let stopped = false;
  let channel;
  let retryTimer;

  const consume = async () => {
    if (stopped || !configured()) return;
    try {
      const conn = await getConnection();
      channel = await conn.createChannel();
      await assertIdentityTopology(channel);
      await channel.prefetch(settings.eventBus.prefetch);
      await channel.consume(
        settings.eventBus.identityQueue,
        async (message) => {
          if (!message) return;
          const routingKey = message.fields.routingKey;
          const attempts = Number(message.properties.headers?.['x-community-retry-attempt'] ?? 0);
          try {
            if (message.content.length > settings.eventBus.maxMessageBytes) {
              const error = new Error('RabbitMQ message exceeds configured limit');
              error.permanent = true;
              throw error;
            }
            const outcome = await handler(message.content, routingKey, message.properties);
            state.consumed += 1;
            if (outcome?.duplicate) state.duplicates += 1;
            channel.ack(message);
          } catch (error) {
            if (!isPermanent(error) && attempts < settings.eventBus.maxRetries) {
              await publish(settings.eventBus.retryExchange, routingKey, message.content, {
                messageId: message.properties.messageId,
                correlationId: message.properties.correlationId,
                headers: { ...message.properties.headers, 'x-community-retry-attempt': attempts + 1 },
              });
              state.retried += 1;
              channel.ack(message);
            } else {
              state.deadLettered += 1;
              channel.nack(message, false, false);
            }
          }
        },
        { noAck: false, consumerTag: 'community-identity-events' },
      );
      state.consumerReady = true;
      channel.once('close', () => {
        state.consumerReady = false;
        if (!stopped) retryTimer = setTimeout(consume, 1000 + Math.floor(Math.random() * 2000));
      });
    } catch (error) {
      state.consumerReady = false;
      logger.error({ err: error }, 'RabbitMQ identity consumer failed to start');
      if (!stopped) retryTimer = setTimeout(consume, 1000 + Math.floor(Math.random() * 4000));
    }
  };

  consume();
  return {
    async close() {
      stopped = true;
      if (retryTimer) globalThis.clearTimeout(retryTimer);
      if (channel) await channel.close().catch(() => {});
    },
  };
}

async function health() {
  if (!configured()) return { configured: false, available: false, publisher: false, consumer: false };
  try {
    await getPublisherChannel();
    return {
      configured: true,
      available: state.connected && state.publisherReady && state.consumerReady,
      publisher: state.publisherReady,
      consumer: state.consumerReady,
    };
  } catch {
    return { configured: true, available: false, publisher: false, consumer: false };
  }
}

async function close() {
  if (publisherChannel) await publisherChannel.close().catch(() => {});
  if (connection) await connection.close().catch(() => {});
  publisherChannel = undefined;
  connection = undefined;
}

function snapshot() {
  return { ...state };
}

module.exports = { publish, publishJson, startConsumer, health, close, snapshot, assertIdentityTopology };
