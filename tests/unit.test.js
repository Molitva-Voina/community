const test = require('node:test');
const assert = require('node:assert/strict');
const { canonicalUserPair, canTransitionSupport } = require('../src/domain/rules');
const { hasPermission } = require('../src/middleware/auth');
const { toJsonSafe } = require('../src/utils/json');
const { page, result, decodeCursor } = require('../src/utils/pagination');
const v = require('../src/utils/validation');
const { TARGET_COLUMN } = require('../src/services/moderation-service');
const policy = require('../src/services/public-content-policy');
const rateLimit = require('../src/middleware/rate-limit');
const { validateClaims, requireActiveUser } = require('../src/middleware/auth');
const settings = require('../src/config/settings');
const { eventHash } = require('../src/services/identity-events-service');
const { bearerToken } = require('../src/middleware/identity-callback-auth');
const { assertSafePayload, envelope } = require('../src/integrations/event-publisher');
const { parseEnvelope } = require('../src/integrations/identity-event-consumer');
const { detectMime, uploadInput } = require('../src/services/attachments-service');
const { communityCreationMode } = require('../src/services/groups-service');
const {
  canManageSettings,
  canPublish,
  requireGroupManager,
  requireGroupOwner,
  requireGroupPublisher,
  requireGroupSettingsManager,
  requirePrayerRequestModerator,
} = require('../src/services/access');
const {
  assertGlobalPrayerModerator,
  assertTopicManager,
  normalizeCreate,
  normalizeTopicCreate,
  normalizeTopicUpdate,
} = require('../src/services/prayer-requests-service');
const {
  assertModerator: assertMiracleModerator,
  isTrustedAuthor,
  mayDelete: mayDeleteMiracle,
  normalizeCreate: normalizeMiracleCreate,
  normalizeImport: normalizeMiracleImport,
} = require('../src/services/miracles-service');

test('canonical direct pair is independent of user order', () => {
  assert.deepEqual(canonicalUserPair(9n, 2n), { userLowId: 2n, userHighId: 9n });
  assert.deepEqual(canonicalUserPair(2n, 9n), { userLowId: 2n, userHighId: 9n });
  assert.equal(canonicalUserPair(2n, 2n), null);
});

test('support transition matrix follows the specification', () => {
  assert.equal(canTransitionSupport('OPEN', 'IN_PROGRESS'), true);
  assert.equal(canTransitionSupport('OPEN', 'CLOSED'), false);
  assert.equal(canTransitionSupport('CLOSED', 'OPEN'), true);
  assert.equal(canTransitionSupport('RESOLVED', 'WAITING_USER'), false);
});

test('miracles can be deleted only by their author or an active content moderator', () => {
  const miracle = { authorUserId: 7n };
  const active = (actorUserId, permissions = []) => ({
    actorUserId,
    accountStatus: 'ACTIVE',
    permissions: new Set(permissions),
  });
  assert.equal(mayDeleteMiracle(active(7n), miracle), true);
  assert.equal(mayDeleteMiracle(active(8n, ['community.content.moderate']), miracle), true);
  assert.equal(mayDeleteMiracle(active(9n, ['*']), miracle), true);
  assert.equal(mayDeleteMiracle(active(8n), miracle), false);
  assert.equal(mayDeleteMiracle({ ...active(7n), accountStatus: 'BLOCKED' }, miracle), false);
});

test('permission matrix requires active status and never trusts a role name', () => {
  const auth = (roles, permissions, accountStatus = 'ACTIVE') => ({
    roles: new Set(roles),
    permissions: new Set(permissions),
    accountStatus,
  });
  assert.equal(hasPermission(auth([], ['community.groups.read']), 'community.groups.read'), true);
  assert.equal(hasPermission(auth([], ['*']), 'anything'), true);
  assert.equal(hasPermission(auth(['admin'], []), 'anything'), false);
  assert.equal(hasPermission(auth([], ['*'], 'BLOCKED'), 'anything'), false);
  assert.equal(hasPermission(auth(['user'], []), 'community.groups.read'), false);
});

test('all active legacy account kinds or an explicit permission can create communities', () => {
  const auth = (permissions = []) => ({
    accountStatus: 'ACTIVE',
    permissions: new Set(permissions),
  });
  assert.equal(communityCreationMode(auth(), { accountKind: 'CHURCH', reviewStatus: 'APPROVED' }), 'USER_SELF_SERVICE');
  assert.equal(communityCreationMode(auth(), { accountKind: 'CLERGY', reviewStatus: 'APPROVED' }), 'USER_SELF_SERVICE');
  assert.equal(communityCreationMode(auth(), { accountKind: 'CLERGY', reviewStatus: 'PENDING' }), 'USER_SELF_SERVICE');
  assert.equal(
    communityCreationMode(auth(), { accountKind: 'LAYPERSON', reviewStatus: 'APPROVED' }),
    'USER_SELF_SERVICE',
  );
  assert.equal(
    communityCreationMode(auth(['community.groups.create']), {
      accountKind: 'LAYPERSON',
      reviewStatus: 'APPROVED',
    }),
    'USER_SELF_SERVICE',
  );
});

test('global moderation permission grants management independently of membership', async () => {
  const group = { id: 7n, status: 'ACTIVE' };
  const db = {
    group: { findUnique: async () => group },
    groupMember: { findUnique: async () => null },
  };
  const auth = {
    actorUserId: 42n,
    accountStatus: 'ACTIVE',
    permissions: new Set(['community.groups.moderate']),
  };
  assert.deepEqual(await requireGroupManager(db, 7n, auth, true), { group, member: null });
});

test('weekly schedule ownership cannot be bypassed by global permissions', async () => {
  const group = { id: 7n, status: 'ACTIVE' };
  const db = {
    group: { findUnique: async () => group },
    groupMember: { findUnique: async () => null },
  };
  const auth = {
    actorUserId: 42n,
    accountStatus: 'ACTIVE',
    permissions: new Set(['*', 'community.groups.moderate']),
  };
  await assert.rejects(
    () => requireGroupOwner(db, 7n, auth),
    (error) => error.statusCode === 404,
  );
});

test('active community owner can manage the weekly schedule', async () => {
  const group = { id: 7n, status: 'ACTIVE' };
  const member = { groupId: 7n, userId: 42n, role: 'OWNER', status: 'ACTIVE' };
  const db = {
    group: { findUnique: async () => group },
    groupMember: { findUnique: async () => member },
  };
  const auth = {
    actorUserId: 42n,
    accountStatus: 'ACTIVE',
    permissions: new Set(),
  };
  assert.deepEqual(await requireGroupOwner(db, 7n, auth), { group, member });
});

test('an active trusted member can manage settings without becoming owner', async () => {
  assert.equal(canManageSettings({ role: 'MEMBER', status: 'ACTIVE', canManageSettings: true }), true);
  assert.equal(canManageSettings({ role: 'MEMBER', status: 'LEFT', canManageSettings: true }), false);
  const group = { id: 7n, status: 'ACTIVE' };
  const member = { role: 'MEMBER', status: 'ACTIVE', canManageSettings: true };
  const db = {
    group: { findUnique: async () => group },
    groupMember: { findUnique: async () => member },
  };
  assert.deepEqual(await requireGroupSettingsManager(db, 7n, { actorUserId: 42n }), { group, member });
});

test('an active trusted member can moderate prayer requests', async () => {
  const group = { id: 7n, status: 'ACTIVE' };
  const member = { role: 'MEMBER', status: 'ACTIVE', canManageSettings: true };
  const db = {
    group: { findUnique: async () => group },
    groupMember: { findUnique: async () => member },
  };
  assert.deepEqual(await requirePrayerRequestModerator(db, 7n, { actorUserId: 42n, permissions: new Set() }), {
    group,
    member,
  });
});

test('prepared prayer request opens immediately while custom text requires moderation', () => {
  assert.deepEqual(normalizeCreate({ topicId: '12' }), { topicId: 12n, customText: null, status: 'OPEN' });
  assert.deepEqual(normalizeCreate({ customText: 'Помолитесь, пожалуйста, о моей семье' }), {
    topicId: null,
    customText: 'Помолитесь, пожалуйста, о моей семье',
    status: 'PENDING',
  });
  assert.throws(() => normalizeCreate({ topicId: '12', customText: 'Двойное заполнение недопустимо' }));
  assert.throws(() => normalizeCreate({}));
});

test('moderators can extend and maintain the approved prayer request topics', () => {
  const moderator = {
    accountStatus: 'ACTIVE',
    permissions: new Set(['prayer.moderation.manage']),
  };
  assert.doesNotThrow(() => assertTopicManager(moderator));
  assert.doesNotThrow(() => assertGlobalPrayerModerator(moderator));
  assert.throws(
    () => assertTopicManager({ accountStatus: 'ACTIVE', permissions: new Set() }),
    (error) => error.code === 'PRAYER_TOPIC_MANAGEMENT_REQUIRED',
  );
  assert.deepEqual(
    normalizeTopicCreate({ code: 'family_support', name: 'О поддержке семьи', description: '  Просьба о помощи  ' }),
    {
      code: 'family_support',
      name: 'О поддержке семьи',
      description: 'Просьба о помощи',
    },
  );
  assert.match(normalizeTopicCreate({ name: 'Новая тема' }).code, /^moderator-[a-f0-9]{20}$/);
  assert.deepEqual(normalizeTopicUpdate({ isActive: false }), { isActive: false });
  assert.throws(() => normalizeTopicCreate({ name: 'Новая тема', sortOrder: 25 }));
  assert.throws(() => normalizeTopicUpdate({ sortOrder: 25 }));
  assert.throws(() => normalizeTopicCreate({ code: 'невалидный код', name: 'Новая тема' }));
  assert.throws(() => normalizeTopicUpdate({}));
});

test('miracles distinguish trusted religious authors from moderated users', () => {
  assert.equal(isTrustedAuthor({ accountKind: 'CHURCH', reviewStatus: 'APPROVED' }), true);
  assert.equal(isTrustedAuthor({ accountKind: 'CLERGY', reviewStatus: 'APPROVED' }), true);
  assert.equal(isTrustedAuthor({ accountKind: 'CLERGY', reviewStatus: 'PENDING' }), false);
  assert.equal(isTrustedAuthor({ accountKind: 'LAYPERSON', reviewStatus: 'NOT_REQUIRED' }), false);
  assert.deepEqual(
    normalizeMiracleCreate({
      title: 'Помощь в трудный час',
      body: 'Господь помог нашей семье пройти это испытание вместе.',
    }),
    { title: 'Помощь в трудный час', body: 'Господь помог нашей семье пройти это испытание вместе.' },
  );
  assert.doesNotThrow(() =>
    assertMiracleModerator({ accountStatus: 'ACTIVE', permissions: new Set(['community.content.moderate']) }),
  );
  assert.throws(
    () => assertMiracleModerator({ accountStatus: 'ACTIVE', permissions: new Set() }),
    (error) => error.code === 'MIRACLE_MODERATION_REQUIRED',
  );
});

test('miracle JSON import validates a bounded editorial batch', () => {
  assert.deepEqual(
    normalizeMiracleImport({
      sourceFilename: 'miracles.json',
      items: [{ title: 'Спасение во время боя', body: 'После молитвы бойцы смогли выйти из окружения невредимыми.' }],
    }),
    {
      sourceFilename: 'miracles.json',
      items: [{ title: 'Спасение во время боя', body: 'После молитвы бойцы смогли выйти из окружения невредимыми.' }],
    },
  );
  assert.throws(() => normalizeMiracleImport({ items: [] }));
  assert.throws(() => normalizeMiracleImport({ items: [{ title: 'Мало', body: 'Слишком коротко' }] }));
  assert.doesNotThrow(() => normalizeMiracleImport({
    items: Array.from({ length: 325 }, (_, index) => ({
      title: `Свидетельство номер ${index + 1}`,
      body: 'Подготовленный редакцией текст свидетельства о чудесной помощи в годы войны.',
    })),
  }));
});

test('only an active owner or explicitly appointed author can publish', async () => {
  assert.equal(canPublish({ role: 'OWNER', status: 'ACTIVE', canPublish: false }), true);
  assert.equal(canPublish({ role: 'MEMBER', status: 'ACTIVE', canPublish: true }), true);
  assert.equal(canPublish({ role: 'MEMBER', status: 'ACTIVE', canPublish: false }), false);
  assert.equal(canPublish({ role: 'MEMBER', status: 'LEFT', canPublish: true }), false);

  const group = { id: 7n, status: 'ACTIVE' };
  const member = { groupId: 7n, userId: 42n, role: 'MEMBER', status: 'ACTIVE', canPublish: false };
  const db = {
    group: { findUnique: async () => group },
    groupMember: { findUnique: async () => member },
  };
  await assert.rejects(
    () => requireGroupPublisher(db, 7n, { actorUserId: 42n }),
    (error) => error.statusCode === 403 && error.code === 'PUBLISHING_PERMISSION_REQUIRED',
  );
  member.canPublish = true;
  assert.deepEqual(await requireGroupPublisher(db, 7n, { actorUserId: 42n }), { group, member });
});

test('access claims require account status and fixed token field formats', () => {
  const now = Math.floor(Date.now() / 1000);
  assert.doesNotThrow(() => validateClaims({ sub: '42', exp: now + 60, status: 'ACTIVE', sid: 'session-42', sv: 1 }));
  assert.throws(
    () => validateClaims({ sub: '42', exp: now + 60 }),
    (error) => error.code === 'AUTH_INVALID',
  );
  assert.throws(
    () => validateClaims({ sub: '42', exp: now + 60, status: 'ACTIVE', sv: -1 }),
    (error) => error.code === 'AUTH_INVALID',
  );
});

test('protected middleware rejects non-active account before resource access', async () => {
  const error = await new Promise((resolve) => requireActiveUser({ auth: { accountStatus: 'BLOCKED' } }, {}, resolve));
  assert.equal(error.statusCode, 403);
  assert.equal(error.code, 'USER_NOT_ACTIVE');
});

test('guest visibility is centralized and inactive users receive guest scope', () => {
  assert.deepEqual(policy.groupVisibilityWhere(null), policy.PUBLIC_GROUP_WHERE);
  assert.deepEqual(
    policy.groupVisibilityWhere({ actorUserId: 7n, accountStatus: 'BLOCKED', permissions: new Set(['*']) }),
    policy.PUBLIC_GROUP_WHERE,
  );
  assert.deepEqual(policy.publicPostWhere(null).group, policy.PUBLIC_GROUP_WHERE);
  assert.equal(policy.publicCommentWhere(8n, null).post.group.status, 'ACTIVE');
});

test('public DTO mappers expose exact allowlisted keys recursively', () => {
  const date = new Date('2026-01-01T00:00:00.000Z');
  const mapped = policy.mapPost({
    id: 1n,
    groupId: 2n,
    authorUserId: 3n,
    title: 'T',
    body: 'B',
    commentsHidden: false,
    createdAt: date,
    updatedAt: date,
    editedAt: null,
    statusReason: 'secret',
    group: { id: 2n, name: 'G', statusReason: 'secret' },
    _count: { comments: 1, likes: 2 },
    attachments: [
      {
        id: 4n,
        originalName: 'a.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 5n,
        sortOrder: 0,
        storageKey: 'secret',
        checksumSha256: 'secret',
      },
    ],
  });
  assert.deepEqual(
    Object.keys(mapped).sort(),
    [
      'attachments',
      'author',
      'body',
      'commentCount',
      'commentsHidden',
      'commentsAllowed',
      'createdAt',
      'editedAt',
      'group',
      'id',
      'likeCount',
      'likedByMe',
      'title',
      'updatedAt',
    ].sort(),
  );
  assert.equal(mapped.commentsHidden, false);
  assert.equal(mapped.commentsAllowed, true);
  assert.equal(mapped.likeCount, 2);
  assert.equal(mapped.likedByMe, false);
  assert.equal(policy.mapPost({ ...mapped, group: { id: 2n, name: 'G' }, commentsHidden: true }).commentCount, 0);
  assert.deepEqual(
    Object.keys(mapped.attachments[0]).sort(),
    ['id', 'mimeType', 'originalName', 'sizeBytes', 'sortOrder', 'url'].sort(),
  );
  assert.equal(
    JSON.stringify(mapped, (_key, value) => (typeof value === 'bigint' ? String(value) : value)).includes('secret'),
    false,
  );
});

test('private prayer request fallback profile is exported and JSON-safe', () => {
  assert.deepEqual(policy.neutralProfile(42n), {
    id: '42',
    displayName: 'Пользователь',
    avatarUrl: null,
  });
  assert.doesNotThrow(() => JSON.stringify(toJsonSafe(policy.neutralProfile(42n))));
});

test('rate limit separates guest reads, search and authenticated reads', () => {
  assert.equal(rateLimit.classify({ method: 'GET', path: '/feed', auth: null, query: {} }), 'public-read');
  assert.equal(rateLimit.classify({ method: 'GET', path: '/groups', auth: null, query: { q: 'молитва' } }), 'search');
  assert.equal(rateLimit.classify({ method: 'GET', path: '/groups/1/members', auth: null, query: {} }), 'public-read');
  assert.equal(
    rateLimit.classify({ method: 'GET', path: '/feed', auth: { accountStatus: 'ACTIVE' }, query: {} }),
    'authenticated-read',
  );
  assert.equal(rateLimit.classify({ method: 'POST', path: '/groups', auth: null, query: {} }), null);
  assert.equal(
    rateLimit.classify({ method: 'POST', path: '/groups', auth: { accountStatus: 'ACTIVE' }, query: {} }),
    'community-create',
  );
  assert.equal(
    rateLimit.classify({ method: 'POST', path: '/posts/1/comments', auth: { accountStatus: 'ACTIVE' }, query: {} }),
    'comment',
  );
});

test('guest rate limit uses browser session plus a broad IP bucket', () => {
  const headers = { 'x-guest-session-id': '755d0b4a-2c2f-4ad4-8c15-a17f78b97240' };
  const req = { method: 'GET', path: '/feed', auth: null, query: {}, ip: '192.0.2.4', headers };
  assert.deepEqual(rateLimit.descriptors(req, 'public-read'), [
    { key: 'public-read:g:755d0b4a-2c2f-4ad4-8c15-a17f78b97240', limit: 90 },
    { key: 'public-read:ip:192.0.2.4', limit: 600 },
  ]);
  assert.deepEqual(rateLimit.descriptors(req, 'search'), [
    { key: 'public-read:g:755d0b4a-2c2f-4ad4-8c15-a17f78b97240', limit: 90 },
    { key: 'search:g:755d0b4a-2c2f-4ad4-8c15-a17f78b97240', limit: 20 },
    { key: 'public-read:ip:192.0.2.4', limit: 600 },
  ]);
});

test('guest read limiter returns 429 with Retry-After', async () => {
  const previous = { backend: settings.rateLimit.backend, max: settings.rateLimit.maxPublicReads };
  settings.rateLimit.backend = 'memory';
  settings.rateLimit.maxPublicReads = 1;
  const req = { method: 'GET', path: '/feed', auth: null, query: {}, ip: '192.0.2.77', socket: {} };
  const headers = {};
  const res = {
    set: (name, value) => {
      headers[name] = value;
    },
  };
  const invoke = () => new Promise((resolve) => rateLimit(req, res, (error) => resolve(error)));
  try {
    assert.equal(await invoke(), undefined);
    const error = await invoke();
    assert.equal(error.statusCode, 429);
    assert.equal(error.code, 'PUBLIC_READ_RATE_LIMIT_EXCEEDED');
    assert.ok(Number(headers['Retry-After']) >= 1);
  } finally {
    settings.rateLimit.backend = previous.backend;
    settings.rateLimit.maxPublicReads = previous.max;
  }
});

test('Identity event hash is stable and covers versioned envelope fields', () => {
  const base = {
    eventId: '550e8400-e29b-41d4-a716-446655440000',
    type: 'user.blocked',
    userId: 42n,
    version: 17n,
    occurredAt: new Date('2026-09-05T10:00:00.000Z'),
  };
  assert.equal(eventHash(base), eventHash({ ...base }));
  assert.notEqual(eventHash(base), eventHash({ ...base, version: 18n }));
  assert.notEqual(eventHash(base), eventHash({ ...base, type: 'user.deleted' }));
});

test('Identity callback accepts only a single strict Bearer credential', () => {
  const req = (authorization) => ({ get: (name) => (name === 'authorization' ? authorization : undefined) });
  assert.equal(bearerToken(req('Bearer header.payload.signature')), 'header.payload.signature');
  assert.equal(bearerToken(req('bearer header.payload.signature')), 'header.payload.signature');
  assert.equal(bearerToken(req('Basic token')), null);
  assert.equal(bearerToken(req('Bearer one two')), null);
  assert.equal(bearerToken(req(undefined)), null);
});

test('BigInt is serialized as a JSON string and hashes are hidden', () => {
  assert.deepEqual(toJsonSafe({ id: 12n, tokenHash: 'secret' }), { id: '12' });
});

test('pagination validates limits and round-trips its cursor', () => {
  assert.equal(page({}).limit, 20);
  assert.throws(
    () => page({ limit: '101' }),
    (error) => error.code === 'LIMIT_INVALID',
  );
  const rows = [
    { id: 3n, createdAt: new Date('2026-01-01') },
    { id: 2n, createdAt: new Date('2026-01-01') },
  ];
  const value = result(rows, 1);
  assert.equal(value.items.length, 1);
  assert.equal(decodeCursor(value.nextCursor).id, 3n);
});

test('validation enforces IDs, enums, text lengths and service fields', () => {
  assert.equal(v.id('123'), 123n);
  assert.throws(
    () => v.id('0'),
    (error) => error.code === 'VALIDATION_FAILED',
  );
  assert.throws(
    () => v.string(' ', 'name', { min: 1, max: 100 }),
    (error) => error.statusCode === 422,
  );
  assert.throws(
    () => v.enumValue('WRONG', 'type', ['PUBLIC']),
    (error) => error.statusCode === 422,
  );
  assert.throws(
    () => v.object({ actorUserId: '7' }),
    (error) => error.statusCode === 422,
  );
  assert.equal(v.checksum('a'.repeat(64)), 'a'.repeat(64));
  assert.equal(v.timezone('Europe/Moscow'), 'Europe/Moscow');
  assert.throws(
    () => v.timezone('+03:00'),
    (error) => error.code === 'VALIDATION_FAILED',
  );
});

test('public group DTO exposes schedule timezone without leaking church account ID', () => {
  const date = new Date('2026-09-16T00:00:00.000Z');
  const mapped = policy.mapGroup({
    id: 7n,
    name: 'Храм',
    description: null,
    groupType: 'PUBLIC',
    timezone: 'Europe/Moscow',
    churchAccountUserId: 42n,
    createdAt: date,
    updatedAt: date,
    _count: { members: 1, posts: 0 },
  });
  assert.equal(mapped.timezone, 'Europe/Moscow');
  assert.equal(mapped.isChurchCommunity, true);
  assert.equal('churchAccountUserId' in mapped, false);
});

test('report targets map to exactly one storage column', () => {
  assert.deepEqual(TARGET_COLUMN, {
    GROUP: 'groupId',
    POST: 'postId',
    COMMENT: 'commentId',
    MESSAGE: 'messageId',
    USER: 'reportedUserId',
  });
});

test('upload contract rejects client-selected keys and sniffs actual file type', () => {
  assert.throws(
    () =>
      uploadInput(
        {
          originalName: 'photo.png',
          mimeType: 'image/png',
          sizeBytes: 8,
          checksumSha256: 'a'.repeat(64),
          storageKey: 'foreign-bucket/object',
        },
        'post-attachment',
      ),
    (error) => error.code === 'CLIENT_STORAGE_LOCATION_FORBIDDEN',
  );
  assert.equal(detectMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(detectMime(Buffer.from('plain text', 'utf8')), 'text/plain');
});

test('Community event envelope is versioned and rejects private payload fields', () => {
  const value = envelope({
    eventId: '550e8400-e29b-41d4-a716-446655440000',
    eventType: 'community.post.published.v1',
    payload: { postId: '7', groupId: '3' },
    createdAt: new Date('2026-09-08T00:00:00.000Z'),
    correlationId: 'request-id',
    causationId: null,
  });
  assert.equal(value.eventType, 'community.post.published');
  assert.equal(value.eventVersion, 1);
  assert.throws(() => assertSafePayload({ messageText: 'private' }), /Unsafe event payload field/);
  assert.throws(() => assertSafePayload({ uploadUrl: 'https://signed.invalid' }), /Unsafe event payload field/);
});

test('Identity RabbitMQ envelope maps only the allowlisted v1 routing key', () => {
  const content = Buffer.from(
    JSON.stringify({
      eventId: '550e8400-e29b-41d4-a716-446655440000',
      eventType: 'identity.account.blocked',
      eventVersion: 1,
      occurredAt: '2026-09-08T00:00:00.000Z',
      producer: 'identity',
      correlationId: 'request-id',
      causationId: null,
      payload: { userId: '42', status: 'BLOCKED', authorizationVersion: '8' },
    }),
  );
  const event = parseEnvelope(content, 'identity.account.blocked.v1');
  assert.equal(event.type, 'user.blocked');
  assert.equal(event.userId, 42n);
  assert.throws(() => parseEnvelope(content, 'identity.account.deleted.v1'), /routing key/);
});

test('community tags require up to five unique dictionary ids and never accept arbitrary input', async (t) => {
  const { groupTags, tagFilter } = require('../src/services/catalog-tags');
  const lookup = t.mock.method(global, 'fetch', async () =>
    global.Response.json({ data: [1, 2, 3, 4, 5].map((id) => ({ id })) }),
  );
  await assert.rejects(groupTags(), { code: 'VALIDATION_FAILED' });
  await assert.rejects(groupTags([]), { code: 'VALIDATION_FAILED' });
  for (const input of [null, 'tag', [0], [1, 1], ['1'], [1, 2, 3, 4, 5, 6]])
    await assert.rejects(groupTags(input), { code: 'VALIDATION_FAILED' });
  assert.equal(lookup.mock.calls.length, 0);
  assert.deepEqual(await groupTags([1, 2, 3, 4, 5]), { tagIds: [1, 2, 3, 4, 5] });
  await assert.rejects(groupTags([9]), { code: 'VALIDATION_FAILED' });
  assert.deepEqual(tagFilter('1'), { tagIds: { has: 1 } });
  for (const id of ['', '0', '-1', '2147483648', ['1']]) assert.throws(() => tagFilter(id));
});

function mockQueries(t, queries) {
  const prisma = require('../src/config/prisma');
  for (const [model, methods] of Object.entries(queries)) {
    const original = prisma[model].findMany;
    t.after(() => { prisma[model].findMany = original; });
    prisma[model].findMany = methods.findMany;
  }
}

test('community search applies founder ownership, visibility and membership before pagination', async (t) => {
  const identity = require('../src/integrations/identity-client');
  const groups = require('../src/services/groups-service');
  const { encodeCursor } = require('../src/utils/pagination');
  const matching = new Map([[21n, 'Храм Покрова'], [22n, 'Отец Покровский']]);
  t.mock.method(identity, 'searchCommunityFounders', async (q) => {
    assert.equal(q, 'Покров');
    return matching;
  });
  const expectedMatch = [
    { name: { contains: 'Покров', mode: 'insensitive' } },
    { description: { contains: 'Покров', mode: 'insensitive' } },
    { churchAccountUserId: { in: [21n, 22n] } },
    { churchAccountUserId: null, createdByUserId: { in: [21n, 22n] } },
  ];
  const tx = {
    group: {
      async findMany({ where, take, select }) {
        assert.equal(where.groupType, 'PUBLIC');
        assert.equal(where.status, 'ACTIVE');
        assert.equal(where.deletedAt, null);
        assert.equal(where.id.lt, 10n);
        assert.deepEqual(where.tagIds, { has: 4 });
        assert.deepEqual(where.OR, expectedMatch);
        assert.ok(select.churchAccountUserId && select.createdByUserId);
        assert.equal(take, 3);
        return [
          { id: 8n, churchAccountUserId: 21n, createdByUserId: 22n, coverStoredObjectId: 123n },
          { id: 7n, churchAccountUserId: 25n, createdByUserId: 22n },
          { id: 6n, churchAccountUserId: null, createdByUserId: 22n },
        ];
      },
    },
    groupMember: {
      async findMany({ where }) {
        assert.equal(where.userId, 5n);
        assert.equal(where.status, 'ACTIVE');
        assert.equal(where.groupId.lt, 10n);
        assert.deepEqual(where.group, { status: 'ACTIVE', deletedAt: null, tagIds: { has: 4 }, OR: expectedMatch });
        return [{ canFulfillPrayerRequests: true, group: { id: 6n, churchAccountUserId: null, createdByUserId: 22n, tagIds: [4] } }];
      },
    },
  };
  const query = { q: 'Покров', tagId: '4', limit: 2, cursor: encodeCursor({ id: 10n }) };
  mockQueries(t, tx);
  const catalog = await groups.listPublicGroups(query);
  assert.equal(decodeCursor(catalog.nextCursor).id, 7n);
  assert.equal(catalog.items[0].founderName, 'Храм Покрова');
  assert.equal(catalog.items[1].founderName, undefined);
  assert.equal(catalog.items[0].createdByUserId, undefined);
  assert.equal(catalog.items[0].churchAccountUserId, undefined);
  assert.equal(catalog.items[0].hasCover, true);
  assert.equal(catalog.items[0].coverStoredObjectId, undefined);
  assert.equal(catalog.items[1].hasCover, false);
  const own = await groups.listMyGroups(5n, query);
  assert.equal(own.items[0].membership.canFulfillPrayerRequests, true);
  assert.deepEqual(own.items[0].tagIds, [4]);
  assert.equal(own.items[0].founderName, 'Отец Покровский');
});

test('when Identity is down, community name and description still work with a partial-result flag', async (t) => {
  const identity = require('../src/integrations/identity-client');
  const groups = require('../src/services/groups-service');
  const { errors } = require('../src/errors/app-error');
  t.mock.method(identity, 'searchCommunityFounders', async () => {
    throw errors.unavailable('DEPENDENCY_UNAVAILABLE');
  });
  const tx = { group: { findMany: async ({ where }) => {
    assert.equal(where.OR.length, 2);
    assert.equal(where.OR[0].name.contains, 'Мир');
    return [{ id: 5n, name: 'Мир' }];
  } } };
  mockQueries(t, tx);
  const result = await groups.listPublicGroups({ q: 'Мир' });
  assert.equal(result.founderSearchUnavailable, true);
  assert.equal(result.items[0].name, 'Мир');
});

test('miracle search is restricted to published stories and retains the cursor', async (t) => {
  const { encodeCursor } = require('../src/utils/pagination');
  const { listPublic } = require('../src/services/miracles-service');
  const tx = { miracle: { findMany: async ({ where, cursor, skip }) => {
    const contains = { contains: 'Мир\\_', mode: 'insensitive' };
    assert.deepEqual(where, { status: 'PUBLISHED', OR: [{ title: contains }, { body: contains }] });
    assert.equal(cursor.id, 9n);
    assert.equal(skip, 1);
    return [];
  } } };
  mockQueries(t, tx);
  await listPublic({ q: 'Мир_', cursor: encodeCursor({ id: 9n }) });
});
