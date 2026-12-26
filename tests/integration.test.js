const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { existsSync } = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const enabled = process.env.RUN_INTEGRATION_TESTS === 'true';

test.beforeEach((t) => {
  const request = global.fetch;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (new URL(url).pathname === '/api/v1/library/tags')
      return global.Response.json({ data: [1, 2, 3, 4, 5, 21].map((id) => ({ id })) });
    return request(url, options);
  });
});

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
      tagIds: [1],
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
    tagIds: [1],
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
    tagIds: [1],
    name: `public-v2-${Date.now()}`,
    description: 'Публичная группа интеграционного теста',
    groupType: 'PUBLIC',
  });
  const privateGroup = await groups.createGroup(owner, {
    tagIds: [1],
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

test(
  'only the owner can set group tags, and published and personal lists filter by them',
  { skip: !enabled },
  async (t) => {
    const db = require('../src/config/prisma');
    const groups = require('../src/services/groups-service');
    const owner = { actorUserId: 900000000401n, accountStatus: 'ACTIVE', permissions: new Set(), roles: new Set() };
    const member = { ...owner, actorUserId: 900000000402n };
    t.mock.method(global, 'fetch', async () => global.Response.json({ data: [1, 2, 3, 4, 5].map((id) => ({ id })) }));
    const group = await groups.createGroup(owner.actorUserId, {
      name: 'Тест тегов',
      description: 'Тест каталога',
      tagIds: [1],
    });
    try {
      await groups.joinGroup(group.id, member.actorUserId);
      await groups.changeMemberSettingsPermission(group.id, member.actorUserId, owner, true);
      await assert.rejects(groups.updateGroup(group.id, member, { tagIds: [2] }), { code: 'RESOURCE_NOT_FOUND' });
      await assert.rejects(groups.updateGroup(group.id, owner, { tagIds: [9] }), { code: 'VALIDATION_FAILED' });
      await groups.updateGroup(group.id, owner, { tagIds: [1, 2, 3, 4, 5] });
      const hasGroup = (result) => result.items.some((item) => item.id === group.id);
      assert.equal(hasGroup(await groups.listPublicGroups({ tagId: '5' })), true);
      assert.equal(hasGroup(await groups.listMyGroups(member.actorUserId, { tagId: '5' })), true);
      assert.deepEqual((await groups.getGroup(group.id, null)).tagIds, [1, 2, 3, 4, 5]);
      await assert.rejects(groups.updateGroup(group.id, owner, { tagIds: [] }), { code: 'VALIDATION_FAILED' });
      await groups.updateGroup(group.id, owner, { name: 'Группа с тегами' });
      await db.group.update({ where: { id: group.id }, data: { tagIds: [] } });
      await assert.rejects(groups.updateGroup(group.id, owner, { name: 'Нет тегов' }), { code: 'VALIDATION_FAILED' });
      await groups.updateGroup(group.id, owner, { tagIds: [1] });
      assert.equal(hasGroup(await groups.listPublicGroups({ tagId: '5' })), false);
    } finally {
      await db.group.delete({ where: { id: group.id } });
      await db.$disconnect();
    }
  },
);

test(
  'owners can delegate fulfillment independently, with one notice across competing actions',
  { skip: !enabled },
  async () => {
    const db = require('../src/config/prisma');
    const groups = require('../src/services/groups-service');
    const requests = require('../src/services/prayer-requests-service');
    const { changePermissions } = require('../src/services/member-permissions');
    const actor = (actorUserId) => ({ actorUserId, accountStatus: 'ACTIVE', permissions: new Set(), roles: new Set() });
    const owner = actor(900000000401n);
    const editor = actor(900000000402n);
    const author = actor(900000000403n);
    const group = await groups.createGroup(owner.actorUserId, {
      tagIds: [1],
      name: 'Храм Покрова',
      description: 'Проверка делегирования полномочий',
      groupType: 'PUBLIC',
    });
    const gid = group.id;
    const topic = await db.prayerRequestTopic.create({ data: { name: 'О здравии', code: 'test-fulfill-' + gid } });
    const submit = async () => BigInt((await requests.create(gid, author, { topicId: String(topic.id) })).id);
    const denied = { code: 'RESOURCE_NOT_FOUND' };
    const delegation = { canFulfillPrayerRequests: true };
    const update = (data) => changePermissions(gid, editor.actorUserId, owner, data);
    try {
      await groups.joinGroup(gid, editor.actorUserId);
      await groups.joinGroup(gid, author.actorUserId);
      const id = await submit();
      await assert.rejects(() => requests.fulfill(gid, id, author), denied);
      await assert.rejects(() => changePermissions(gid, owner.actorUserId, owner, delegation), denied);
      await assert.rejects(() => changePermissions(gid, editor.actorUserId, editor, delegation), denied);
      await assert.rejects(() => update({ ...delegation, role: 'OWNER' }), { code: 'VALIDATION_FAILED' });
      await assert.rejects(() => update({ canFulfillPrayerRequests: 'false' }), { code: 'VALIDATION_FAILED' });
      const flags = { canManageSettings: true, canCreatePrayer: true, canPublish: true, canEditSchedule: true };
      assert.deepEqual(await update(flags), { ...flags, canFulfillPrayerRequests: false });
      await assert.rejects(() => requests.fulfill(gid, id, editor), denied);
      await assert.rejects(() => requests.fulfill(gid, id, { ...author, permissions: new Set(['*']) }), denied);
      assert.deepEqual(await update(delegation), { ...flags, ...delegation });
      assert.equal((await groups.getMembership(gid, editor.actorUserId)).canFulfillPrayerRequests, true);
      await assert.rejects(() => requests.fulfill(gid, id + 10000000n, editor), denied);
      const outcomes = await Promise.allSettled([requests.fulfill(gid, id, editor), requests.fulfill(gid, id, owner)]);
      assert.equal(outcomes.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(outcomes.find((r) => r.status === 'rejected').reason.code, 'PRAYER_REQUEST_NOT_OPEN');
      assert.deepEqual(outcomes.find((r) => r.status === 'fulfilled').value, {
        id: String(id),
        status: 'FULFILLED',
        closedAt: (await db.prayerRequest.findUnique({ where: { id } })).closedAt,
      });
      await assert.rejects(() => requests.close(gid, id, author), { code: 'PRAYER_REQUEST_NOT_OPEN' });
      assert.equal((await requests.listOpen(gid, author, {})).items.length, 0);
      assert.equal((await requests.listMine(author, {})).items[0].status, 'FULFILLED');
      const pending = await requests.pendingFulfillments();
      assert.deepEqual(
        pending.filter((item) => item.requestId === id),
        [
          {
            requestId: id,
            recipientUserId: author.actorUserId,
            groupName: group.name,
            topicName: topic.name,
          },
        ],
      );
      assert.deepEqual(await requests.acknowledgeFulfillments({ requestIds: [String(id)] }), { count: 1 });
      assert.deepEqual(await requests.acknowledgeFulfillments({ requestIds: [String(id)] }), { count: 0 });
      const custom = BigInt((await requests.create(gid, author, { customText: 'Прошу помолиться о моей семье' })).id);
      await assert.rejects(() => requests.fulfill(gid, custom, editor), { code: 'PRAYER_REQUEST_NOT_OPEN' });
      await requests.review(gid, custom, owner, true);
      await requests.fulfill(gid, custom, editor);
      assert.equal(
        (await db.prayerFulfillmentNotice.findUnique({ where: { requestId: custom } })).topicName,
        'Личное прошение',
      );
      await update({ canFulfillPrayerRequests: false });
      const next = await submit();
      await assert.rejects(() => requests.fulfill(gid, next, editor), denied);
      await requests.fulfill(gid, next, owner);
      const closed = await submit();
      await requests.close(gid, closed, author);
      await assert.rejects(() => requests.fulfill(gid, closed, owner), { code: 'PRAYER_REQUEST_NOT_OPEN' });
      assert.equal(await db.prayerFulfillmentNotice.count({ where: { requestId: closed } }), 0);
      await update(delegation);
      await groups.leaveGroup(gid, editor.actorUserId);
      await groups.joinGroup(gid, editor.actorUserId);
      assert.equal((await groups.getMembership(gid, editor.actorUserId)).canFulfillPrayerRequests, false);
    } finally {
      await db.prayerFulfillmentNotice.deleteMany({ where: { recipientUserId: author.actorUserId } });
      await db.group.delete({ where: { id: gid } });
      await db.prayerRequestTopic.delete({ where: { id: topic.id } });
      await db.$disconnect();
    }
  },
);

test(
  'miracles use catalog tags, moderator rights, public cards and anonymous 30-day totals',
  { skip: !enabled },
  async (t) => {
    const db = require('../src/config/prisma');
    const service = require('../src/services/miracles-service');
    const id = 900000000601n;
    const author = { actorUserId: id, accountStatus: 'ACTIVE', permissions: new Set() };
    const editor = { ...author, actorUserId: id + 1n, permissions: new Set(['community.content.moderate']) };
    const title = 'История проверки ' + Date.now();
    const body = 'Здесь хранится текст опубликованного свидетельства.';
    const identity = require('../src/integrations/identity-client');
    t.mock.method(identity, 'resolvePublicProfiles', async () => []);
    t.mock.method(identity, 'verifyUserAvailability', async () => ({ accountKind: 'LAYPERSON' }));
    t.mock.method(global, 'fetch', async () =>
      global.Response.json({ data: [1, 2, 3, 4, 5, 21].map((id) => ({ id })) }),
    );
    try {
      await assert.rejects(service.create(author, { title, body }), { code: 'VALIDATION_FAILED' });
      await assert.rejects(service.importPublished(editor, { items: [{ title, body }] }), {
        code: 'VALIDATION_FAILED',
      });
      const pending = await service.create(author, { title, body, tagIds: [1, 2, 3, 4, 5] });
      assert.equal(pending.status, 'PENDING');
      assert.deepEqual(pending.tagIds, [1, 2, 3, 4, 5]);
      const story = BigInt(pending.id);
      const listed = async () =>
        (await service.listCards({ tagId: '21' })).items.find((card) => card.id === pending.id);
      await assert.rejects(service.updateTags(story, author, { tagIds: [21] }), {
        code: 'MIRACLE_MODERATION_REQUIRED',
      });
      for (const tagIds of [[1, 2, 3, 4, 5, 21], [1, 1], [66], ['1'], null, undefined]) {
        await assert.rejects(service.updateTags(story, editor, { tagIds }), { code: 'VALIDATION_FAILED' });
      }
      await service.updateTags(story, editor, { tagIds: [21] });
      assert.equal(await listed(), undefined);
      await assert.rejects(service.getPublished(story), { code: 'MIRACLE_NOT_FOUND' });
      await assert.rejects(service.recordRead(story), { code: 'MIRACLE_NOT_FOUND' });
      await service.review(story, editor, true);
      assert.deepEqual((await service.getPublished(story)).tagIds, [21]);
      assert.deepEqual(
        (await service.listPublic({ q: title, tagId: '21' })).items.map((m) => m.id),
        [pending.id],
      );
      assert.equal((await service.listPublic({ q: title, tagId: '3' })).items.length, 0);
      await db.miracleDailyRead.create({
        data: { miracleId: story, day: new Date(Date.now() - 31 * 86400000), reads: 100 },
      });
      await Promise.all([service.recordRead(story), service.recordRead(story)]);
      assert.deepEqual(await listed(), { id: pending.id, name: title, tagIds: [21], reads: 2 });
      await assert.rejects(service.updateTags(story, editor, { tagIds: [] }), { code: 'VALIDATION_FAILED' });
      await service.updateTags(story, editor, { tagIds: [1] });
      assert.equal(await listed(), undefined);
      assert.deepEqual((await service.getPublished(story)).tagIds, [1]);
      const imported = await service.importPublished(editor, {
        items: [{ title: title + ' сборник', body }],
        tagIds: [4],
      });
      assert.equal(imported.imported, 1);
      const items = (await service.listPublic({ q: title, tagId: '4' })).items;
      assert.equal(items.length, 1);
      assert.equal(items[0].author.displayName, 'Молитва воина Христова');
      await service.remove(story, author);
      assert.equal(await db.miracleDailyRead.count({ where: { miracleId: story } }), 0);
    } finally {
      await db.miracle.deleteMany({ where: { title: { startsWith: title } } });
      await db.$disconnect();
    }
  },
);
