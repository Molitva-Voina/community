const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const amqp = require('amqplib');
const sharp = require('sharp');

const enabled = process.env.RUN_INTEGRATION_TESTS === 'true';

test.beforeEach((t) => {
  const request = global.fetch;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (new URL(url).pathname === '/api/v1/library/tags')
      return global.Response.json({ data: [1, 2, 3, 4, 5, 21].map((id) => ({ id })) });
    return request(url, options);
  });
});
const auth = (actorUserId) => ({
  actorUserId,
  roles: new Set(),
  permissions: new Set(),
  accountStatus: 'ACTIVE',
});
const checksum = (value) => createHash('sha256').update(value).digest('hex');

async function waitFor(predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await predicate();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Condition was not met in ${timeoutMs}ms: ${String(last)}`);
}

test('v8 MinIO upload, ClamAV, ACL and durable cleanup flow', { skip: !enabled }, async () => {
  const prisma = require('../src/config/prisma');
  const groups = require('../src/services/groups-service');
  const posts = require('../src/services/posts-service');
  const attachments = require('../src/services/attachments-service');
  const cleanup = require('../src/services/storage-cleanup-worker');
  const storage = require('../src/integrations/storage-client');
  const eventPublisher = require('../src/integrations/event-publisher');
  const owner = BigInt(`91${String(Date.now()).slice(-10)}`);
  const ownerAuth = auth(owner);
  await storage.ensureBucket();
  const group = await groups.createGroup(owner, {
    tagIds: [1],
    name: `storage-v8-${Date.now()}`,
    description: 'Интеграционная группа проверки файлов',
    groupType: 'PUBLIC',
  });
  try {
    const post = await posts.createPost(group.id, ownerAuth, { title: 'Storage v8', body: 'safe body' });
    const image = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 10, g: 100, b: 200 } },
    })
      .png()
      .toBuffer();
    const prepared = await attachments.preparePostAttachment(post.id, ownerAuth, {
      originalName: 'image.png',
      mimeType: 'image/png',
      sizeBytes: image.length,
      checksumSha256: checksum(image),
    });
    assert.equal('storageKey' in prepared, false);
    assert.match(prepared.uploadSessionId, /^[0-9a-f-]{36}$/i);
    await assert.rejects(
      () => attachments.confirmPostAttachment(post.id, auth(owner + 1n), { uploadSessionId: prepared.uploadSessionId }),
      (error) => error.code === 'RESOURCE_NOT_FOUND',
    );
    const uploaded = await fetch(prepared.uploadUrl, { method: 'PUT', headers: prepared.headers, body: image });
    assert.ok(uploaded.ok, `MinIO PUT failed with ${uploaded.status}: ${await uploaded.text()}`);
    const attachment = await attachments.confirmPostAttachment(post.id, ownerAuth, {
      uploadSessionId: prepared.uploadSessionId,
      sortOrder: 1,
    });
    assert.ok(attachment.storedObjectId);
    const stored = await prisma.storedObject.findUnique({ where: { id: attachment.storedObjectId } });
    assert.equal(stored.status, 'AVAILABLE');
    assert.equal(stored.scanStatus, 'CLEAN');
    assert.match(stored.objectKey, new RegExp(`^objects/post-attachment/${prepared.uploadSessionId}\\.png$`));

    const download = await attachments.postAttachmentDownload(post.id, attachment.id, null);
    assert.equal(new URL(download.url).origin, new URL(process.env.COMMUNITY_S3_PUBLIC_ENDPOINT).origin);
    assert.deepEqual(Buffer.from(await (await fetch(download.url)).arrayBuffer()), image);

    const eicar = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*', 'ascii');
    const infected = await attachments.preparePostAttachment(post.id, ownerAuth, {
      originalName: 'eicar.txt',
      mimeType: 'text/plain',
      sizeBytes: eicar.length,
      checksumSha256: checksum(eicar),
    });
    const infectedPut = await fetch(infected.uploadUrl, {
      method: 'PUT',
      headers: infected.headers,
      body: eicar,
    });
    assert.ok(infectedPut.ok);
    await assert.rejects(
      () => attachments.confirmPostAttachment(post.id, ownerAuth, { uploadSessionId: infected.uploadSessionId }),
      (error) => error.code === 'MALWARE_DETECTED',
    );
    assert.equal(
      (await prisma.uploadSession.findUnique({ where: { id: infected.uploadSessionId } })).status,
      'REJECTED',
    );

    const avatarJpeg = await sharp(image).jpeg().toBuffer();
    const avatarUpload = await attachments.prepareGroupAsset(group.id, ownerAuth, 'avatar', {
      originalName: 'avatar.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: avatarJpeg.length,
      checksumSha256: checksum(avatarJpeg),
    });
    const avatarPut = await fetch(avatarUpload.uploadUrl, {
      method: 'PUT',
      headers: avatarUpload.headers,
      body: avatarJpeg,
    });
    assert.ok(avatarPut.ok);
    await attachments.confirmGroupAsset(group.id, ownerAuth, 'avatar', {
      uploadSessionId: avatarUpload.uploadSessionId,
    });
    const avatarObject = await prisma.storedObject.findUnique({
      where: { uploadSessionId: avatarUpload.uploadSessionId },
    });
    assert.equal(avatarObject.mimeType, 'image/webp');
    const normalized = await storage.readObject(avatarObject.objectKey, 2 * 1024 * 1024);
    const metadata = await sharp(normalized).metadata();
    assert.equal(metadata.width, 512);
    assert.equal(metadata.height, 512);
    assert.equal(metadata.exif, undefined);

    await attachments.deletePostAttachment(post.id, attachment.id, ownerAuth);
    await cleanup.runOnce();
    assert.equal((await prisma.storedObject.findUnique({ where: { id: stored.id } })).status, 'DELETED');

    for (let pass = 0; pass < 5; pass += 1) {
      if ((await eventPublisher.publishPending()) === 0) break;
    }
    assert.equal(
      await prisma.outboxEvent.count({
        where: {
          eventType: { in: ['community.group.created.v1', 'community.post.published.v1'] },
          status: 'PENDING',
          payload: { path: ['groupId'], equals: String(group.id) },
        },
      }),
      0,
    );
  } finally {
    await prisma.group.delete({ where: { id: group.id } }).catch(() => {});
    await prisma.storageCleanupJob.deleteMany({ where: { storedObject: { ownerUserId: owner } } });
    const objects = await prisma.storedObject.findMany({ where: { ownerUserId: owner } });
    for (const object of objects) await storage.deleteObject(object.objectKey).catch(() => {});
    await prisma.storedObject.deleteMany({ where: { ownerUserId: owner } });
    await prisma.uploadSession.deleteMany({ where: { ownerUserId: owner } });
    await prisma.outboxEvent.deleteMany({
      where: { payload: { path: ['groupId'], equals: String(group.id) } },
    });
    await prisma.$disconnect();
  }
});

test('v8 RabbitMQ consumer ACKs a duplicate once and dead-letters poison', { skip: !enabled }, async () => {
  const prisma = require('../src/config/prisma');
  const consumer = require('../src/integrations/identity-event-consumer');
  const rabbitmq = require('../src/integrations/rabbitmq');
  const owner = BigInt(`92${String(Date.now()).slice(-10)}`);
  const identityUrl = process.env.RABBITMQ_IDENTITY_TEST_URL;
  const adminUrl = process.env.RABBITMQ_ADMIN_TEST_URL;
  assert.ok(identityUrl, 'RABBITMQ_IDENTITY_TEST_URL is required');
  assert.ok(adminUrl, 'RABBITMQ_ADMIN_TEST_URL is required');
  const controller = consumer.start();
  const identityConnection = await amqp.connect(identityUrl);
  const identityChannel = await identityConnection.createConfirmChannel();
  const adminConnection = await amqp.connect(adminUrl);
  const adminChannel = await adminConnection.createChannel();
  const beforeDlq = (await adminChannel.checkQueue('community.identity-events.dlq')).messageCount;
  try {
    await waitFor(() => rabbitmq.snapshot().consumerReady);
    const eventId = randomUUID();
    const envelope = {
      eventId,
      eventType: 'identity.account.blocked',
      eventVersion: 1,
      occurredAt: new Date().toISOString(),
      producer: 'identity',
      correlationId: eventId,
      causationId: null,
      payload: { userId: String(owner), status: 'BLOCKED', authorizationVersion: '1' },
    };
    for (let count = 0; count < 2; count += 1) {
      identityChannel.publish('molitva.events', 'identity.account.blocked.v1', Buffer.from(JSON.stringify(envelope)), {
        persistent: true,
        contentType: 'application/json',
        messageId: eventId,
      });
      await identityChannel.waitForConfirms();
    }
    await waitFor(async () => (await prisma.inboxEvent.count({ where: { eventId } })) === 1);
    assert.equal((await prisma.identitySubjectState.findUnique({ where: { userId: owner } })).status, 'BLOCKED');

    const poison = { ...envelope, eventId: randomUUID(), payload: { ...envelope.payload, token: 'forbidden' } };
    identityChannel.publish('molitva.events', 'identity.account.blocked.v1', Buffer.from(JSON.stringify(poison)), {
      persistent: true,
      contentType: 'application/json',
      messageId: poison.eventId,
    });
    await identityChannel.waitForConfirms();
    await waitFor(
      async () => (await adminChannel.checkQueue('community.identity-events.dlq')).messageCount > beforeDlq,
    );
  } finally {
    await controller.close();
    await rabbitmq.close();
    await identityChannel.close().catch(() => {});
    await identityConnection.close().catch(() => {});
    await adminChannel.close().catch(() => {});
    await adminConnection.close().catch(() => {});
    await prisma.inboxEvent.deleteMany({ where: { userId: owner } });
    await prisma.identitySubjectState.deleteMany({ where: { userId: owner } });
    await prisma.$disconnect();
  }
});
