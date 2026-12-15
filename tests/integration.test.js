const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { existsSync } = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const enabled = process.env.RUN_INTEGRATION_TESTS === 'true';

test(
  'only the owner delegates weekly schedules and switching off preserves the published windows',
  { skip: !enabled },
  async () => {
    const db = require('../src/config/prisma');
    const groups = require('../src/services/groups-service');
    const schedules = require('../src/services/group-schedule-service');
    const owner = { actorUserId: 900000000301n, accountStatus: 'ACTIVE', permissions: new Set(), roles: new Set() };
    const editor = { ...owner, actorUserId: 900000000302n };
    const group = await groups.createGroup(owner.actorUserId, {
      name: 'Проверка расписания',
      description: 'Еженедельная молитва прихода',
      groupType: 'PUBLIC',
    });
    const plan = { timezone: 'Europe/Moscow', windows: [{ weekday: 1, startMinute: 950, endMinute: 970 }] };
    try {
      await groups.joinGroup(group.id, editor.actorUserId);
      await assert.rejects(() => schedules.replaceGroupSchedule(group.id, editor, plan), {
        code: 'RESOURCE_NOT_FOUND',
      });
      await groups.changeMemberSchedulePermission(group.id, editor.actorUserId, owner, true);
      const saved = await schedules.replaceGroupSchedule(group.id, editor, { ...plan, autoPrayerSchedule: true });
      assert.equal((await schedules.listAutomaticPrayerSchedules(group.id))[0].windows[0].id, saved.windows[0].id);
      await assert.rejects(() => groups.changeMemberSchedulePermission(group.id, editor.actorUserId, editor, true), {
        code: 'RESOURCE_NOT_FOUND',
      });
      await assert.rejects(() => groups.updateGroupSettings(group.id, editor, { allowComments: false }), {
        code: 'RESOURCE_NOT_FOUND',
      });
      await schedules.replaceGroupSchedule(group.id, editor, { ...plan, autoPrayerSchedule: false });
      assert.deepEqual(await schedules.listAutomaticPrayerSchedules(group.id), []);
      await groups.updateGroupSettings(group.id, owner, { allowComments: false });
      const messages = await db.outboxEvent.findMany({
        where: { eventType: 'community.group.updated.v1', payload: { path: ['groupId'], equals: String(group.id) } },
      });
      assert.equal(messages.length, 3);
      for (const row of messages) {
        const envelope = require('../src/integrations/event-publisher').envelope(row);
        assert.equal(envelope.eventType, 'community.group.updated');
        assert.equal(envelope.eventVersion, 1);
        assert.deepEqual(row.payload, { groupId: String(group.id) });
        assert.deepEqual(envelope.payload, row.payload);
        for (const change of ['weekly_schedule', 'community_settings']) {
          const legacy = require('../src/integrations/event-publisher').envelope({
            ...row,
            payload: { ...row.payload, change },
          });
          assert.deepEqual(legacy.payload, row.payload);
        }
      }
      assert.deepEqual((await schedules.getGroupSchedule(group.id, null)).windows, saved.windows);
      await groups.changeMemberSchedulePermission(group.id, editor.actorUserId, owner, false);
      await assert.rejects(() => schedules.replaceGroupSchedule(group.id, editor, plan), {
        code: 'RESOURCE_NOT_FOUND',
      });
    } finally {
      await db.group.delete({ where: { id: group.id } });
      await db.$disconnect();
    }
  },
);

test('group -> member -> post -> comment transaction flow', { skip: !enabled }, async () => {
  const prisma = require('../src/config/prisma');
  const groups = require('../src/services/groups-service');
  const posts = require('../src/services/posts-service');
  const prayerRequests = require('../src/services/prayer-requests-service');
  const { success } = require('../src/utils/json');
  const owner = 900000000001n;
  const member = 900000000002n;
  const ownerAuth = { actorUserId: owner, roles: new Set(), permissions: new Set(), accountStatus: 'ACTIVE' };
  const memberAuth = { actorUserId: member, roles: new Set(), permissions: new Set(), accountStatus: 'ACTIVE' };
  const moderatorAuth = {
    actorUserId: owner,
    roles: new Set(['moderator']),
    permissions: new Set(['prayer.moderation.manage']),
    accountStatus: 'ACTIVE',
  };
  const group = await groups.createGroup(owner, {
    name: `integration-${Date.now()}`,
    description: 'Интеграционная публичная группа',
    groupType: 'PUBLIC',
  });
  let managedTopic;
  try {
    await groups.joinGroup(group.id, member);
    const post = await posts.createPost(group.id, ownerAuth, { title: 'Integration', body: 'Body' });
    const comment = await posts.createComment(post.id, memberAuth, { body: 'Comment' });
    assert.equal(comment.authorUserId, member);
    assert.equal(await prisma.groupMember.count({ where: { groupId: group.id, status: 'ACTIVE' } }), 2);
    const myGroups = await groups.listMyGroups(member, { limit: '20' });
    assert.equal(myGroups.items.find((item) => item.id === group.id)?.memberCount, 2);

    managedTopic = await prayerRequests.createTopic(moderatorAuth, {
      code: `integration-${Date.now()}`,
      name: 'Интеграционная готовая тема',
      description: 'Публикуется без ручного подтверждения',
    });
    const readyRequest = await prayerRequests.create(group.id, memberAuth, { topicId: managedTopic.id });
    assert.equal(readyRequest.status, 'OPEN');
    assert.equal(readyRequest.topic.name, 'Интеграционная готовая тема');
    await prayerRequests.updateTopic(BigInt(managedTopic.id), moderatorAuth, { isActive: false });
    assert.ok(
      (await prayerRequests.listTopicsForManagement(moderatorAuth)).some((item) => item.id === managedTopic.id),
    );
    assert.ok(!(await prayerRequests.listTopics()).some((item) => item.id === managedTopic.id));

    const pending = await prayerRequests.create(group.id, memberAuth, {
      customText: 'Интеграционное прошение, требующее решения модератора',
    });
    assert.doesNotThrow(() => JSON.stringify(success({ id: 'integration-request' }, pending)));
    const mine = await prayerRequests.listMine(memberAuth, { limit: '20' });
    assert.ok(mine.items.some((item) => item.id === pending.id));
    const approved = await prayerRequests.review(group.id, BigInt(pending.id), ownerAuth, true);
    assert.equal(approved.status, 'OPEN');

    const secondPending = await prayerRequests.create(group.id, memberAuth, {
      customText: 'Второе интеграционное прошение для проверки отклонения',
    });
    const rejected = await prayerRequests.review(
      group.id,
      BigInt(secondPending.id),
      ownerAuth,
      false,
      'Проверка полного цикла отклонения',
    );
    assert.equal(rejected.status, 'REJECTED');
  } finally {
    await prisma.group.delete({ where: { id: group.id } });
    if (managedTopic) await prisma.prayerRequestTopic.deleteMany({ where: { id: BigInt(managedTopic.id) } });
    await prisma.$disconnect();
  }
});

test('guest SQL visibility, DTO allowlist and ordered Identity inbox flow', { skip: !enabled }, async () => {
  const prisma = require('../src/config/prisma');
  const groups = require('../src/services/groups-service');
  const posts = require('../src/services/posts-service');
  const settings = require('../src/config/settings');
  const app = require('../src/app');
  const pair = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const identitySettings = require('../../identity/src/config/settings');
  Object.assign(identitySettings.outboundServiceAuth, {
    issuer: 'molitva-services',
    subject: 'identity',
    keyId: 'identity-community-contract-key',
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    ttlSeconds: 120,
    audiences: { community: 'community-internal' },
  });
  const renamedSigner = path.resolve(__dirname, '../../identity/src/services/service-token-service.js');
  const legacySigner = path.resolve(__dirname, '../../identity/src/services/service-token.service.js');
  const { serviceJwks, signServiceToken } = require(existsSync(renamedSigner) ? renamedSigner : legacySigner);
  const { resetIdentityServiceJwksCache } = require('../src/integrations/service-auth');
  const owner = 900000000101n;
  const auth = { actorUserId: owner, roles: new Set(), permissions: new Set(), accountStatus: 'ACTIVE' };
  const publicGroup = await groups.createGroup(owner, {
    name: `public-v2-${Date.now()}`,
    description: 'Публичная группа интеграционного теста',
    groupType: 'PUBLIC',
  });
  const privateGroup = await groups.createGroup(owner, {
    name: `private-v2-${Date.now()}`,
    description: 'Закрытая группа интеграционного теста',
    groupType: 'INVITE_ONLY',
  });
  try {
    const publicPost = await posts.createPost(publicGroup.id, auth, { title: 'Public', body: 'Visible' });
    const privatePost = await posts.createPost(privateGroup.id, auth, { title: 'Private', body: 'Hidden' });
    await prisma.postAttachment.create({
      data: {
        postId: publicPost.id,
        storageKey: `integration/${Date.now()}`,
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 10n,
        checksumSha256: 'a'.repeat(64),
        uploadedByUserId: owner,
      },
    });

    const feed = await posts.listFeed(null, { limit: '100' });
    assert.ok(feed.items.some((item) => item.id === publicPost.id));
    assert.ok(!feed.items.some((item) => item.id === privatePost.id));
    const dto = feed.items.find((item) => item.id === publicPost.id);
    const serialized = JSON.stringify(dto, (_key, value) => (typeof value === 'bigint' ? String(value) : value));
    for (const forbidden of ['storageKey', 'checksumSha256', 'uploadedByUserId', 'statusReason', 'deletedAt'])
      assert.equal(serialized.includes(forbidden), false);
    await assert.rejects(
      () => posts.getPost(privatePost.id, null),
      (error) => error.code === 'RESOURCE_NOT_FOUND',
    );

    const identityServer = http.createServer((req, res) => {
      if (req.url !== '/.well-known/service-jwks.json') {
        res.writeHead(404).end();
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(serviceJwks()));
    });
    await new Promise((resolve) => identityServer.listen(0, '127.0.0.1', resolve));
    Object.assign(settings.serviceAuth, {
      issuer: 'molitva-services',
      communityAudience: 'community-internal',
      identitySubject: 'identity',
      identityJwksUrl: `http://127.0.0.1:${identityServer.address().port}/.well-known/service-jwks.json`,
      ttlSeconds: 120,
    });
    resetIdentityServiceJwksCache();
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const sendIdentityEvent = (event, tokenScopes = ['community.identity.events.write']) =>
      fetch(`${base}/internal/v1/events/identity`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${signServiceToken({ audience: 'community-internal', scopes: tokenScopes })}`,
        },
        body: JSON.stringify(event, (_key, value) => {
          if (typeof value === 'bigint') return String(value);
          if (value instanceof Date) return value.toISOString();
          return value;
        }),
      });
    try {
      const blocked = {
        eventId: '550e8400-e29b-41d4-a716-446655440101',
        type: 'user.blocked',
        userId: owner,
        version: 17n,
        occurredAt: new Date('2026-09-05T10:00:00.000Z'),
      };
      const response = await sendIdentityEvent(blocked);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).data.identityStatus, 'BLOCKED');

      const unexpectedField = await sendIdentityEvent({
        ...blocked,
        eventId: '550e8400-e29b-41d4-a716-446655440105',
        data: { status: 'BLOCKED' },
      });
      assert.equal(unexpectedField.status, 422);
      assert.equal((await unexpectedField.json()).error.code, 'VALIDATION_FAILED');

      const duplicate = await sendIdentityEvent(blocked);
      assert.equal(duplicate.status, 200);
      assert.equal((await duplicate.json()).data.duplicate, true);

      const conflict = await sendIdentityEvent({ ...blocked, type: 'user.deleted' });
      assert.equal(conflict.status, 409);
      assert.equal((await conflict.json()).error.code, 'EVENT_ID_CONFLICT');

      const blockedOwner = await prisma.groupMember.findUnique({
        where: { groupId_userId: { groupId: publicGroup.id, userId: owner } },
      });
      assert.equal(blockedOwner.status, 'BLOCKED');
      assert.equal(blockedOwner.role, 'MEMBER');
      assert.equal((await prisma.group.findUnique({ where: { id: publicGroup.id } })).status, 'SUSPENDED');

      const deleted = {
        ...blocked,
        eventId: '550e8400-e29b-41d4-a716-446655440102',
        type: 'user.deleted',
        version: 18n,
        occurredAt: new Date('2026-09-05T10:01:00.000Z'),
      };
      const deletedResponse = await sendIdentityEvent(deleted);
      assert.equal(deletedResponse.status, 200);
      assert.equal((await deletedResponse.json()).data.identityStatus, 'DELETED');
      assert.equal(
        (await prisma.groupMember.findUnique({ where: { groupId_userId: { groupId: publicGroup.id, userId: owner } } }))
          .status,
        'REMOVED',
      );

      const stale = { ...blocked, eventId: '550e8400-e29b-41d4-a716-446655440103', version: 16n };
      const staleResponse = await sendIdentityEvent(stale);
      assert.equal(staleResponse.status, 200);
      assert.equal((await staleResponse.json()).data.stale, true);

      const restored = {
        ...blocked,
        eventId: '550e8400-e29b-41d4-a716-446655440104',
        type: 'user.restored',
        version: 19n,
        occurredAt: new Date('2026-09-05T10:02:00.000Z'),
      };
      const restoredResponse = await sendIdentityEvent(restored);
      assert.equal(restoredResponse.status, 200);
      assert.equal((await restoredResponse.json()).data.identityStatus, 'ACTIVE');
      const subjectState = await prisma.identitySubjectState.findUnique({ where: { userId: owner } });
      assert.equal(subjectState.lastVersion, 19n);
      assert.equal(subjectState.status, 'ACTIVE');
      assert.equal(await prisma.inboxEvent.count({ where: { source: 'identity', userId: owner } }), 4);
      assert.equal(
        (await prisma.groupMember.findUnique({ where: { groupId_userId: { groupId: publicGroup.id, userId: owner } } }))
          .status,
        'REMOVED',
      );
      assert.equal((await prisma.group.findUnique({ where: { id: publicGroup.id } })).status, 'SUSPENDED');
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await new Promise((resolve) => identityServer.close(resolve));
    }
  } finally {
    await prisma.group.deleteMany({ where: { id: { in: [publicGroup.id, privateGroup.id] } } });
    await prisma.inboxEvent.deleteMany({ where: { userId: owner } });
    await prisma.identitySubjectState.deleteMany({ where: { userId: owner } });
    await prisma.$disconnect();
  }
});

// Queue both calls behind a real lock, so the test exercises the read/write race.
async function compete(db, lock, calls) {
  const running = [];
  await db.$transaction(
    async (tx) => {
      await lock(tx);
      for (const call of calls) {
        running.push(
          call().then(
            (value) => ({ value }),
            (error) => ({ error }),
          ),
        );
        const end = Date.now() + 3000;
        for (;;) {
          await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
          const [row] = await tx.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0`;
          if (row.n >= running.length) break;
          assert.ok(Date.now() < end, 'writer did not reach lock');
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }
    },
    { timeout: 10000 },
  );
  return Promise.all(running);
}

test(
  'concurrent identity events preserve the highest version including first delivery',
  { skip: !enabled },
  async () => {
    const db = require('../src/config/prisma');
    const { handleIdentityEvent: handle } = require('../src/services/identity-events-service');
    const userId = BigInt(Date.now());
    const event = (version, type) => ({
      eventId: require('node:crypto').randomUUID(),
      userId,
      type,
      version,
      occurredAt: new Date(),
    });
    try {
      await handle(event(1n, 'user.restored'));
      const newer = event(3n, 'user.blocked');
      const [a, b] = await compete(
        db,
        (tx) => tx.$queryRaw`SELECT user_id FROM community.identity_subject_states WHERE user_id=${userId} FOR UPDATE`,
        [() => handle(newer), () => handle(event(2n, 'user.restored'))],
      );
      assert.ifError(a.error);
      assert.ifError(b.error);
      assert.equal(a.value.applied, true);
      assert.equal(b.value.stale, true);
      assert.equal((await handle(newer)).duplicate, true);
      const current = await db.identitySubjectState.findUniqueOrThrow({ where: { userId } });
      assert.equal(current.lastVersion, 3n);
      assert.equal(current.status, 'BLOCKED');
      const [older, latest] = await compete(
        db,
        (tx) => tx.$queryRaw`SELECT user_id FROM community.identity_subject_states WHERE user_id=${userId} FOR UPDATE`,
        [() => handle(event(4n, 'user.restored')), () => handle(event(5n, 'user.blocked'))],
      );
      assert.ifError(older.error);
      assert.ifError(latest.error);
      assert.equal(older.value.applied, true);
      assert.equal(latest.value.applied, true);
      assert.equal((await handle(event(4n, 'user.restored'))).stale, true);
      assert.equal((await db.identitySubjectState.findUniqueOrThrow({ where: { userId } })).lastVersion, 5n);
      await db.identitySubjectState.delete({ where: { userId } });
      await Promise.all([handle(event(4n, 'user.restored')), handle(event(5n, 'user.blocked'))]);
      assert.equal((await db.identitySubjectState.findUniqueOrThrow({ where: { userId } })).lastVersion, 5n);
    } finally {
      await db.inboxEvent.deleteMany({ where: { userId } });
      await db.identitySubjectState.deleteMany({ where: { userId } });
      await db.$disconnect();
    }
  },
);

test('one prayer request admits one decision, one audit event and one close', { skip: !enabled }, async () => {
  const db = require('../src/config/prisma');
  const groups = require('../src/services/groups-service');
  const requests = require('../src/services/prayer-requests-service');
  const auth = { actorUserId: 900000000409n, roles: new Set(), permissions: new Set(), accountStatus: 'ACTIVE' };
  const group = await groups.createGroup(auth.actorUserId, {
    name: 'Проверка решений',
    description: 'Очередь прошений',
    groupType: 'PUBLIC',
  });
  try {
    const member = { ...auth, actorUserId: auth.actorUserId + 1n };
    await groups.joinGroup(group.id, member.actorUserId);
    const { id } = await requests.create(group.id, member, { customText: 'Проверка одновременных решений' });
    const requestId = BigInt(id);
    const lock = (tx) => tx.$queryRaw`SELECT id FROM community.prayer_requests WHERE id=${requestId} FOR UPDATE`;
    const [a, b] = await compete(db, lock, [
      () => requests.review(group.id, requestId, auth, true),
      () => requests.review(group.id, requestId, auth, false, 'Отклонение'),
    ]);
    assert.ifError(a.error);
    assert.equal(b.error?.code, 'PRAYER_REQUEST_ALREADY_REVIEWED');
    assert.equal(
      await db.moderationEvent.count({
        where: {
          targetType: 'GROUP',
          targetId: group.id,
          action: { in: ['APPROVE_PRAYER_REQUEST', 'REJECT_PRAYER_REQUEST'] },
        },
      }),
      1,
    );
    const close = () => requests.close(group.id, requestId, member);
    const [c, d] = await compete(db, lock, [close, close]);
    assert.ifError(c.error);
    assert.equal(d.error?.code, 'PRAYER_REQUEST_NOT_OPEN');
    const other = await requests.create(group.id, member, { customText: 'Сначала отклонение' });
    const otherId = BigInt(other.id);
    const [rejected, approved] = await compete(
      db,
      (tx) => tx.$queryRaw`SELECT id FROM community.prayer_requests WHERE id=${otherId} FOR UPDATE`,
      [
        () => requests.review(group.id, otherId, auth, false, 'Причина'),
        () => requests.review(group.id, otherId, auth, true),
      ],
    );
    assert.ifError(rejected.error);
    assert.equal(approved.error?.code, 'PRAYER_REQUEST_ALREADY_REVIEWED');
    assert.equal((await db.prayerRequest.findUniqueOrThrow({ where: { id: otherId } })).status, 'REJECTED');
    assert.equal(
      await db.moderationEvent.count({
        where: { targetType: 'GROUP', targetId: group.id, action: 'REJECT_PRAYER_REQUEST' },
      }),
      1,
    );
  } finally {
    await db.moderationEvent.deleteMany({ where: { targetType: 'GROUP', targetId: group.id } });
    await db.group.delete({ where: { id: group.id } });
    await db.$disconnect();
  }
});

test('a concurrent cancellation cannot overwrite an approved join request', { skip: !enabled }, async () => {
  const db = require('../src/config/prisma');
  const groups = require('../src/services/groups-service');
  const auth = { actorUserId: 900000000419n, roles: new Set(), permissions: new Set(), accountStatus: 'ACTIVE' };
  const group = await groups.createGroup(auth.actorUserId, {
    name: 'Проверка отмены заявки',
    description: 'Одновременная отмена и приём',
    groupType: 'INVITE_ONLY',
  });
  const userId = auth.actorUserId + 1n;
  try {
    const { id } = await db.groupJoinRequest.create({ data: { groupId: group.id, userId } });
    const [review, cancel] = await compete(
      db,
      (tx) => tx.$queryRaw`SELECT id FROM community.group_join_requests WHERE id=${id} FOR UPDATE`,
      [() => groups.reviewJoinRequest(group.id, id, auth, true), () => groups.cancelJoinRequest(group.id, id, userId)],
    );
    assert.ifError(review.error);
    assert.equal(cancel.error?.code, 'STATE_CONFLICT');
    assert.equal((await db.groupJoinRequest.findUniqueOrThrow({ where: { id } })).status, 'APPROVED');
    assert.equal(await db.groupMember.count({ where: { groupId: group.id, userId, status: 'ACTIVE' } }), 1);
  } finally {
    await db.moderationEvent.deleteMany({ where: { targetType: 'GROUP', targetId: group.id } });
    await db.group.deleteMany({ where: { id: group.id } });
    await db.$disconnect();
  }
});

test('a stale block cannot suspend a restored owner or mutate membership', { skip: !enabled }, async () => {
  const db = require('../src/config/prisma');
  const groups = require('../src/services/groups-service');
  const { handleIdentityEvent: handle } = require('../src/services/identity-events-service');
  const userId = BigInt(Date.now());
  const group = await groups.createGroup(userId, {
    name: 'Порядок событий',
    description: 'Проверка владельца',
    groupType: 'PUBLIC',
  });
  const event = (version, type) => ({
    eventId: require('node:crypto').randomUUID(),
    userId,
    type,
    version,
    occurredAt: new Date(),
  });
  const membership = () =>
    db.groupMember.findUniqueOrThrow({ where: { groupId_userId: { groupId: group.id, userId } } });
  try {
    const before = await membership();
    await handle(event(1n, 'user.restored'));
    const [restored, stale] = await compete(
      db,
      (tx) => tx.$queryRaw`SELECT user_id FROM community.identity_subject_states WHERE user_id=${userId} FOR UPDATE`,
      [() => handle(event(3n, 'user.restored')), () => handle(event(2n, 'user.blocked'))],
    );
    assert.ifError(restored.error);
    assert.ifError(stale.error);
    assert.equal(stale.value.stale, true);
    assert.equal(stale.value.groupsSuspended, 0);
    assert.deepEqual(await membership(), before);
    assert.equal((await db.group.findUniqueOrThrow({ where: { id: group.id } })).status, 'ACTIVE');
  } finally {
    await db.inboxEvent.deleteMany({ where: { userId } });
    await db.identitySubjectState.deleteMany({ where: { userId } });
    await db.group.deleteMany({ where: { id: group.id } });
    await db.$disconnect();
  }
});

test('keyed commands commit replay before disconnect and roll back failed responses', { skip: !enabled }, async () => {
  const db = require('../src/config/prisma');
  const groups = require('../src/services/groups-service');
  const idempotency = require('../src/middleware/idempotency');
  const { randomUUID } = require('node:crypto');
  const key = randomUUID();
  const actorUserId = BigInt(Date.now());
  const groupIds = [];
  async function run(body, query = {}, destroyed = false, fail = false, requestKey = key) {
    const req = {
      method: 'POST',
      originalUrl: '/v1/groups',
      body,
      query,
      auth: { actorUserId },
      get: () => requestKey,
    };
    let sent;
    const res = {
      destroyed,
      status(status) {
        assert.equal(status, 201);
        return this;
      },
      json(data) {
        sent = data;
      },
    };
    idempotency(req, res, (err) => {
      if (err) throw err;
    });
    await req.executeCommand(async (_, reply) => {
      const group = await groups.createGroup(actorUserId, {
        name: 'Тест команд',
        description: 'Проверка',
        groupType: 'PUBLIC',
      });
      groupIds.push(group.id);
      if (fail) throw Error('response failed');
      reply.status(201).json({ id: String(group.id) });
    });
    return sent;
  }
  try {
    await run({ a: 1, b: 2 }, {}, true);
    assert.deepEqual(await run({ b: 2, a: 1 }), { id: String(groupIds[0]) });
    assert.equal(groupIds.length, 1);
    await assert.rejects(run({ a: 2 }), { code: 'IDEMPOTENCY_KEY_REUSED' });
    await assert.rejects(run({ a: 1, b: 2 }, { mode: 'other' }), { code: 'IDEMPOTENCY_KEY_REUSED' });
    await assert.rejects(run({}, {}, false, true, randomUUID()), /response failed/);
    assert.equal(await db.group.count({ where: { id: { in: groupIds } } }), 1);
    const expired = await db.idempotencyRecord.create({
      data: { actorUserId, method: 'POST', key: randomUUID(), path: '/', expiresAt: new Date(1) },
    });
    await require('../src/jobs/expiry').sweep();
    assert.equal(await db.idempotencyRecord.findUnique({ where: { id: expired.id } }), null);
    assert.deepEqual(await run({ a: 1, b: 2 }), { id: String(groupIds[0]) });
  } finally {
    await db.group.deleteMany({ where: { id: { in: groupIds } } });
    await db.idempotencyRecord.deleteMany({ where: { actorUserId } });
    await db.$disconnect();
  }
});
test('parallel member permissions record one actual transition for each flag', { skip: !enabled }, async () => {
  const db = require('../src/config/prisma');
  const groups = require('../src/services/groups-service');
  const owner = { actorUserId: BigInt(Date.now()), accountStatus: 'ACTIVE', permissions: new Set(), roles: new Set() };
  const member = owner.actorUserId + 1n;
  const group = await groups.createGroup(owner.actorUserId, {
    name: 'Проверка прав',
    description: 'Участники',
    groupType: 'PUBLIC',
  });
  try {
    await groups.joinGroup(group.id, member);
    for (const [method, action] of [
      ['Publishing', 'PUBLISH'],
      ['PrayerPermission', 'PRAYER'],
      ['SettingsPermission', 'SETTINGS'],
      ['SchedulePermission', 'SCHEDULE'],
    ]) {
      const issue = () => groups['changeMember' + method](group.id, member, owner, true);
      await Promise.all([issue(), issue()]);
      assert.equal(
        await db.groupMemberEvent.count({
          where: { groupId: group.id, memberUserId: member, action: action + '_PERMISSION_CHANGED' },
        }),
        1,
      );
    }
    await Promise.allSettled([
      groups.leaveGroup(group.id, member),
      groups.changeMemberPublishing(group.id, member, owner, false),
    ]);
    const row = await db.groupMember.findUniqueOrThrow({
      where: { groupId_userId: { groupId: group.id, userId: member } },
    });
    assert.equal(row.status, 'LEFT');
    assert.equal(row.canPublish, false);
  } finally {
    await db.group.deleteMany({ where: { id: group.id } });
    await db.$disconnect();
  }
});

test('activity cursor and message history cover 101 conversations and 201 messages', { skip: !enabled }, async (t) => {
  const db = require('../src/config/prisma');
  const service = require('../src/services/conversations-service');
  t.mock.method(require('../src/integrations/profile-cache'), 'getMany', async () => []);
  const userId = 900000001888n;
  const rows = await db.conversation.createManyAndReturn({
    data: Array.from({ length: 101 }, () => ({
      conversationType: 'DIRECT',
      createdByUserId: userId,
      updatedAt: new Date('2026-01-01'),
    })),
  });
  const ids = rows.map((r) => r.id).sort((a, b) => (a > b ? 1 : -1));
  const conversationId = ids[0];
  try {
    await db.conversationMember.createMany({ data: ids.map((id) => ({ userId, conversationId: id })) });
    await db.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date('2026-02-01') } });
    const first = await service.listUserConversations(userId, { limit: 100 }, 'DIRECT');
    const last = await service.listUserConversations(userId, { limit: 100, cursor: first.nextCursor }, 'DIRECT');
    assert.equal(first.items[0].id, conversationId);
    assert.equal(last.nextCursor, null);
    assert.equal(new Set([...first.items, ...last.items].map((r) => r.id)).size, 101);
    await db.message.createMany({
      data: Array.from({ length: 201 }, (_, i) => ({ senderUserId: userId, conversationId, body: String(i) })),
    });
    let cursor = null;
    const history = [];
    do {
      const page = await service.listMessages(conversationId, userId, { limit: 100, cursor }, 'DIRECT');
      history.push(...page.items.map((m) => m.id));
      cursor = page.nextCursor;
    } while (cursor && history.length < 300);
    assert.equal(new Set(history).size, 201);
    assert.equal(history.length, 201);
    assert.deepEqual(
      (await service.listMessages(conversationId, userId, { after: String(history[2]) }, 'DIRECT')).items.map(
        (m) => m.id,
      ),
      [history[1], history[0]],
    );
  } finally {
    await db.message.deleteMany({ where: { conversationId } });
    await db.conversation.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  }
});

for (const lateFailure of [false, true]) {
  test(
    `expired community publisher cannot overwrite a newer ${lateFailure ? 'success' : 'retry'}`,
    { skip: !enabled },
    async (t) => {
      const db = require('../src/config/prisma');
      const publisher = require('../src/integrations/event-publisher');
      const rabbit = require('../src/integrations/rabbitmq');
      const gate = Promise.withResolvers();
      const started = Promise.withResolvers();
      const row = await publisher.record(db, 'community.group.updated.v1', { groupId: '1' });
      const where = { id: row.id };
      t.after(async () => {
        gate.resolve();
        await db.outboxEvent.deleteMany({ where });
        await db.$disconnect();
      });
      let calls = 0;
      t.mock.method(rabbit, 'publishJson', async (_, type, body) => {
        if (body.eventId !== row.eventId) return;
        if (++calls === 1) {
          started.resolve();
          await gate.promise;
          if (lateFailure) throw Error('expired');
        } else if (!lateFailure) throw Error('current');
      });
      const first = (async () => {
        while (!calls && (await publisher.publishPending())) continue;
      })();
      await Promise.race([started.promise, first]);
      assert.equal(calls, 1);
      await db.outboxEvent.update({ where, data: { availableAt: new Date(0) } });
      await publisher.publishPending();
      const latest = await db.outboxEvent.findUniqueOrThrow({ where });
      gate.resolve();
      await first;
      assert.equal(calls, 2);
      assert.equal(latest.attempts, 2);
      assert.equal(latest.status, lateFailure ? 'PUBLISHED' : 'PENDING');
      assert.deepEqual(await db.outboxEvent.findUniqueOrThrow({ where }), latest);
    },
  );
}

test('expiry removes only stale keys across batches and bounds profile memory', { skip: !enabled }, async (t) => {
  const db = require('../src/config/prisma');
  const cache = require('../src/integrations/profile-cache');
  const identity = require('../src/integrations/identity-client');
  const key = 'expiry-' + Date.now();
  const actorUserId = 900000000301n;
  t.after(async () => {
    await db.rateLimitBucket.deleteMany({ where: { key } });
    await db.idempotencyRecord.deleteMany({ where: { actorUserId, key: { startsWith: key } } });
    await db.$disconnect();
  });
  const rows = Array.from({ length: 502 }, (_, i) => ({
    key,
    windowStart: new Date(i),
    expiresAt: i === 501 ? new Date(Date.now() + 60000) : new Date(0),
  }));
  await db.rateLimitBucket.createMany({ data: rows });
  await db.idempotencyRecord.createMany({
    data: rows.map(({ expiresAt }, i) => ({
      actorUserId,
      key: key + '-' + i,
      path: '/test',
      method: 'POST',
      expiresAt,
    })),
  });
  await require('../src/jobs/expiry').sweep();
  assert.equal(await db.rateLimitBucket.count({ where: { key } }), 1);
  assert.equal(await db.idempotencyRecord.count({ where: { actorUserId, key: { startsWith: key } } }), 1);
  t.mock.method(identity, 'resolvePublicProfiles', async () => []);
  await cache.getMany(Array.from({ length: 5100 }, (_, i) => i + 1));
  assert.equal(cache.size(), 5000);
  cache.prune(Date.now() + 61000);
  assert.equal(cache.size(), 0);
});

test('schedule revisions track windows, owners, rollback, disable and deletion', { skip: !enabled }, async (t) => {
  const db = require('../src/config/prisma');
  const groups = require('../src/services/groups-service');
  const schedules = require('../src/services/group-schedule-service');
  const owner = { actorUserId: 900000000405n, accountStatus: 'ACTIVE', permissions: new Set(), roles: new Set() };
  const group = await groups.createGroup(owner.actorUserId, {
    name: 'Проверка версий',
    description: 'Изменения расписания',
    groupType: 'PUBLIC',
  });
  const where = { id: group.id };
  t.after(async () => {
    await db.group.deleteMany({ where });
    await db.$disconnect();
  });
  let since = (await schedules.scheduleChanges({ since: '0' })).version;
  const delta = async () => {
    const page = await schedules.scheduleChanges({ since });
    assert.equal(page.complete, true);
    since = page.version;
    return page;
  };
  await schedules.replaceGroupSchedule(group.id, owner, {
    timezone: 'Europe/Moscow',
    autoPrayerSchedule: true,
    windows: [{ weekday: 1, startMinute: 800, endMinute: 870 }],
  });
  const full = await delta();
  assert.equal(full.items[0].groupId, group.id);
  assert.deepEqual((await delta()).items, []);
  await assert.rejects(
    db.$transaction(async (tx) => {
      await tx.group.update({ where, data: { name: 'rollback' } });
      throw Error('cancel');
    }),
    /cancel/,
  );
  assert.equal((await delta()).version, full.version);
  await db.groupScheduleWindow.update({ where: { id: full.items[0].windows[0].id }, data: { endMinute: 900 } });
  assert.equal((await delta()).items[0].windows[0].endMinute, 900);
  await groups.joinGroup(group.id, owner.actorUserId + 1n);
  assert.deepEqual((await delta()).items, []);
  await groups.transferOwnership(group.id, owner.actorUserId + 1n, owner, 'Передача владения');
  assert.equal((await delta()).items[0].ownerUserId, owner.actorUserId + 1n);
  await db.group.update({ where, data: { autoPrayerSchedule: false } });
  assert.deepEqual((await delta()).removed, [String(group.id)]);
  await db.group.update({ where, data: { autoPrayerSchedule: true } });
  assert.equal((await delta()).items.length, 1);
  await db.group.delete({ where });
  assert.deepEqual((await delta()).removed, [String(group.id)]);
});

test('all registered event contracts are persisted by real group and post commands', { skip: !enabled }, async (t) => {
  const db = require('../src/config/prisma');
  const groups = require('../src/services/groups-service');
  const posts = require('../src/services/posts-service');
  const { eventTypes, envelope } = require('../src/integrations/event-publisher');
  const auth = {
    actorUserId: 900000000416n,
    accountStatus: 'ACTIVE',
    permissions: new Set(['community.content.delete_any']),
    roles: new Set(),
  };
  const group = await groups.createGroup(auth.actorUserId, {
    name: 'Группа проверки событий',
    description: 'Контракт',
    groupType: 'PUBLIC',
  });
  t.after(() => db.$disconnect());
  const post = await posts.createPost(group.id, auth, { title: 'Запись', body: 'Контракт' });
  await posts.changePostStatus(post.id, auth, 'DELETED', 'Тест');
  await groups.changeGroupStatus(group.id, auth, 'ARCHIVED');
  await groups.changeGroupStatus(group.id, auth, 'DELETED');
  const rows = await db.outboxEvent.findMany({ where: { payload: { path: ['groupId'], equals: String(group.id) } } });
  assert.deepEqual(rows.map((row) => row.eventType).sort(), [...eventTypes].sort());
  const expected = {
    'community.group.created.v1': { groupType: 'PUBLIC' },
    'community.group.updated.v1': { status: 'ARCHIVED' },
    'community.group.deleted.v1': { status: 'DELETED' },
    'community.post.published.v1': { postId: String(post.id) },
    'community.post.deleted.v1': { postId: String(post.id) },
  };
  for (const row of rows)
    assert.deepEqual(envelope(row).payload, { groupId: String(group.id), ...expected[row.eventType] });
});
