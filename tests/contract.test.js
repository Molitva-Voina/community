const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { generateKeyPairSync, sign } = require('node:crypto');
const settings = require('../src/config/settings');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('every active legacy account can create a two-type community', () => {
  const groupsRoute = read('src/api/routes/groups.js');
  const groupsService = read('src/services/groups-service.js');
  const adminRoute = read('src/api/routes/admin.js');
  const postsService = read('src/services/posts-service.js');
  const groupModel = read('src/api/models/group.prisma');

  assert.match(groupsRoute, /groups\.createCommunity\(req\.auth, req\.body\)/);
  assert.match(groupsService, /new Set\(\['LAYPERSON', 'CHURCH', 'CLERGY'\]\)/);
  assert.match(read('src/services/public-content-policy.js'), /const GROUP_TYPES = \['PUBLIC', 'INVITE_ONLY'\]/);
  assert.match(groupsService, /community\.groups\.create/);
  assert.match(groupsService, /COMMUNITY_CREATOR_REQUIRED/);
  assert.match(groupsService, /const created = await createGroup\(auth\.actorUserId, body\)/);
  assert.doesNotMatch(groupsService, /ensureChurchCommunity/);
  const ordinaryCreation = groupsService.slice(
    groupsService.indexOf('async function createGroup'),
    groupsService.indexOf('async function createChurchGroup'),
  );
  assert.doesNotMatch(ordinaryCreation, /churchAccountUserId/);
  assert.match(groupsService, /churchAccountUserId: ownerUserId/);
  assert.match(adminRoute, /community\.groups\.create/);
  assert.match(adminRoute, /community\.groups\.moderate/);
  assert.match(adminRoute, /community\.members\.moderate/);
  assert.match(adminRoute, /community\.content\.moderate/);
  assert.match(postsService, /changeCommentStatus[\s\S]*isOwner\(context\.member\).*community\.content\.delete_any/s);
  assert.match(
    postsService,
    /changePostStatus[\s\S]*const canDelete = hasPermission\(auth, 'community\.content\.delete_any'\)/,
  );
  assert.match(
    postsService,
    /const canModerate = canDelete \|\| hasPermission\(auth, 'community\.content\.moderate'\)/,
  );
  assert.match(postsService, /status === 'DELETED' && !canDelete/);
  assert.match(groupModel, /churchAccountUserId\s+BigInt\?\s+@unique/);
});

test('my communities contain only active memberships in active groups', () => {
  const groupsService = read('src/services/group-queries.js');
  const listMyGroups = groupsService.slice(
    groupsService.indexOf('async function listMyGroups'),
    groupsService.indexOf('async function getGroup'),
  );

  assert.match(listMyGroups, /status: 'ACTIVE'/);
  assert.match(listMyGroups, /group: \{ status: 'ACTIVE', deletedAt: null, \.\.\.search\.where \}/);
});

test('legacy closed-community invite remains retrievable without exposing stored secrets', () => {
  const service = read('src/services/group-invitations.js');
  const model = read('src/api/models/group-invitation.prisma');
  const openapi = read('src/docs/openapi.js');

  assert.match(service, /legacyPermanent: true/);
  assert.match(service, /tokenCiphertext: encryptInvitationToken\(token\)/);
  assert.match(service, /delete safe\.tokenHash/);
  assert.match(service, /delete safe\.tokenCiphertext/);
  assert.match(model, /legacyPermanent\s+Boolean\s+@default\(false\)/);
  assert.match(openapi, /GroupInvitation:[\s\S]*Повторно возвращается только для постоянной PHP invite-ссылки/);
});

test('target community posts require ownership while delegation remains internal', () => {
  const access = read('src/services/access.js');
  const postsService = read('src/services/posts-service.js');
  const groupsService = read('src/services/membership-commands.js');
  const groupsRoute = read('src/api/routes/groups.js');
  const memberModel = read('src/api/models/group-member.prisma');

  assert.match(access, /member\.role === 'OWNER' \|\| member\.canPublish === true/);
  assert.match(access, /PUBLISHING_PERMISSION_REQUIRED/);
  assert.match(postsService, /requireGroupOwner\(prisma, groupId, auth\)/);
  assert.match(groupsService, /function changeMemberPublishing/);
  assert.match(groupsService, /function changePermission[\s\S]*requireGroupOwner\(tx, groupId, auth\)/);
  assert.match(groupsRoute, /members\/:userId\/publishing/);
  assert.match(memberModel, /canPublish\s+Boolean\s+@default\(false\)/);
});

test('community owners can delegate prayer creation independently from post publishing', () => {
  const groupsService = read('src/services/membership-commands.js');
  const groupsRoute = read('src/api/routes/groups.js');
  const memberModel = read('src/api/models/group-member.prisma');

  assert.match(groupsService, /function changeMemberPrayerPermission/);
  assert.match(groupsService, /function changePermission[\s\S]*requireGroupOwner\(tx, groupId, auth\)/);
  assert.match(groupsRoute, /members\/:userId\/prayer-permission/);
  assert.match(memberModel, /canCreatePrayer\s+Boolean\s+@default\(false\)/);
});

test('community owners can delegate settings while profile and images remain owner-only', () => {
  const access = read('src/services/access.js');
  const service = read('src/services/groups-service.js');
  const route = read('src/api/routes/groups.js');
  const memberModel = read('src/api/models/group-member.prisma');

  assert.match(access, /member\.role === 'OWNER' \|\| member\.canManageSettings === true/);
  assert.match(service, /async function updateGroupSettings[\s\S]*requireGroupSettingsManager/);
  const commands = read('src/services/membership-commands.js');
  assert.match(commands, /function changePermission[\s\S]*requireGroupOwner\(tx, groupId, auth\)/);
  assert.match(commands, /function changeMemberSettingsPermission[\s\S]*return changePermission\(/);
  assert.match(route, /members\/:userId\/settings-permission/);
  assert.match(memberModel, /canManageSettings\s+Boolean\s+@default\(false\)/);
});

test('approved prayer topics support safe pool removal and miracles have a moderated publication contract', () => {
  const prayerModel = read('src/api/models/prayer-request.prisma');
  const miracleModel = read('src/api/models/miracle.prisma');
  const migration = read('src/api/models/migrations/20261001160000_miracles_and_prayer_topic_deletion/migration.sql');
  const restoreMigration = read(
    'src/api/models/migrations/20261001180000_restore_default_prayer_request_topics/migration.sql',
  );
  const groupsRoute = read('src/api/routes/groups.js');
  const miracleRoute = read('src/api/routes/miracles.js');
  const miracleService = read('src/services/miracles-service.js');

  assert.match(prayerModel, /deletedAt\s+DateTime\?/);
  assert.match(restoreMigration, /ON CONFLICT \("code"\) DO UPDATE SET/);
  assert.match(restoreMigration, /"deleted_at" = NULL/);
  assert.match(restoreMigration, /'thanksgiving', 'Благодарственная молитва'/);
  assert.match(groupsRoute, /deleteTopic/);
  assert.match(groupsRoute, /admin\/prayer-requests\/moderation/);
  assert.match(miracleModel, /model Miracle/);
  assert.match(migration, /CREATE TABLE "community"\."miracles"/);
  assert.match(miracleRoute, /admin\/miracles\/:miracleId\/\$\{suffix\}/);
  assert.match(miracleRoute, /delete\([\s\S]*\/miracles\/:miracleId[\s\S]*miracles\.remove/);
  assert.match(miracleService, /status: 'PENDING'/);
  assert.match(miracleService, /trustedAuthor: false/);
  assert.match(miracleService, /action: approved \? 'APPROVE_MIRACLE' : 'REJECT_MIRACLE'/);
  assert.match(miracleService, /action: 'DELETE'/);
});

test('post likes are unique per user and exposed through an authenticated endpoint', () => {
  const postsRoute = read('src/api/routes/posts.js');
  const postsService = read('src/services/posts-service.js');
  const postModel = read('src/api/models/post.prisma');
  const likeModel = read('src/api/models/post-like.prisma');

  assert.match(postsRoute, /put\([\s\S]*\/posts\/:postId\/like[\s\S]*authenticate/);
  assert.match(postsService, /postLike\.upsert/);
  assert.match(postsService, /postLike\.deleteMany/);
  assert.match(postsService, /publicPostWhere\(auth\)/);
  assert.match(postModel, /likes\s+PostLike\[\]/);
  assert.match(likeModel, /@@id\(\[postId, userId\]\)/);
});

test('only the community owner can change its profile and images', () => {
  const groupsRoute = read('src/api/routes/groups.js');
  const groupsService = read('src/services/groups-service.js');
  const attachmentsService = read('src/services/attachments-service.js');

  assert.match(groupsRoute, /groups\.updateGroup\(v\.id\(req\.params\.groupId, 'groupId'\), req\.auth, req\.body\)/);
  assert.match(groupsService, /async function updateGroup[\s\S]*requireGroupOwner\(prisma, groupId, auth\)/);
  assert.match(attachmentsService, /async function prepareGroupAsset[\s\S]*requireGroupOwner\(prisma, groupId, auth\)/);
  assert.match(attachmentsService, /async function confirmGroupAsset[\s\S]*requireGroupOwner\(prisma, groupId, auth\)/);
  assert.match(attachmentsService, /async function deleteGroupAsset[\s\S]*requireGroupOwner\(prisma, groupId, auth\)/);
});

test('post comment visibility requires contextual ownership or content moderation permission', () => {
  const postsRoute = read('src/api/routes/posts.js');
  const postsService = read('src/services/posts-service.js');
  const postModel = read('src/api/models/post.prisma');

  assert.match(postsRoute, /posts\/:postId\/comments-visibility/);
  assert.match(postsService, /async function setPostCommentsHidden/);
  assert.match(postsService, /isOwner\(context\.member\) \|\| hasPermission\(auth, 'community\.content\.moderate'\)/);
  assert.match(postsService, /post\.commentsHidden/);
  assert.match(postModel, /commentsHidden\s+Boolean\s+@default\(false\)/);
});

test('prayer schedule timezone contract is validated, public and audited', () => {
  const groupModel = read('src/api/models/group.prisma');
  const enums = read('src/api/models/enums.prisma');
  const migration = read('src/api/models/migrations/20260916000000_prayer_schedule_timezone/migration.sql');
  const groupsService = read('src/services/groups-service.js');
  const adminRoute = read('src/api/routes/admin.js');
  const publicPolicy = read('src/services/public-content-policy.js');

  assert.match(groupModel, /timezone\s+String\?\s+@db\.VarChar\(255\)/);
  assert.match(enums, /CHANGE_TIMEZONE\s+@map\("change_timezone"\)/);
  assert.match(migration, /CHECK \("church_account_user_id" IS NULL OR "timezone" IS NOT NULL\) NOT VALID/);
  assert.match(groupsService, /v\.timezone\(body\.timezone\)/);
  assert.match(groupsService, /action: 'CHANGE_TIMEZONE'/);
  assert.match(adminRoute, /\/admin\/groups\/:groupId\/timezone/);
  assert.match(publicPolicy, /timezone: row\.timezone \?\? null/);
  assert.doesNotMatch(publicPolicy, /churchAccountUserId:\s*row\.churchAccountUserId/);
});

test('community weekly schedule is independent from prayer sessions and controlled by designated schedule editors', () => {
  const model = read('src/api/models/group-schedule-window.prisma');
  const migration = read('src/api/models/migrations/20260918000000_weekly_group_schedule/migration.sql');
  const route = read('src/api/routes/groups.js');
  const service = read('src/services/group-schedule-service.js');
  const access = read('src/services/access.js');
  const openapi = read('src/docs/openapi.js');

  assert.match(model, /model GroupScheduleWindow/);
  assert.match(model, /weekday\s+Int/);
  assert.match(model, /startMinute\s+Int/);
  assert.match(model, /endMinute\s+Int/);
  assert.match(migration, /end_minute" > "start_minute/);
  assert.match(route, /\/groups\/:groupId\/schedule/);
  assert.match(route, /replaceGroupSchedule/);
  assert.match(service, /requireGroupScheduleEditor\(prisma, groupId, auth\)/);
  assert.match(access, /async function requireGroupScheduleEditor/);
  assert.match(service, /Временные диапазоны одного дня не должны пересекаться/);
  assert.doesNotMatch(service, /prayerSession/);
  assert.match(openapi, /GroupWeeklyScheduleReplaceRequest/);
  assert.match(openapi, /put', '\/v1\/groups\/\{groupId\}\/schedule'/);
});

test('automatic prayer schedule is an explicit group setting exposed to the Prayer worker', () => {
  const groupModel = read('src/api/models/group.prisma');
  const route = read('src/api/routes/groups.js');
  const schedule = read('src/services/group-schedule-service.js');
  assert.match(groupModel, /autoPrayerSchedule\s+Boolean\s+@default\(false\)/);
  assert.match(read('src/api/routes/internal.js'), /automatic-prayer-schedules/);
  assert.doesNotMatch(route, /router.get\(\s*'\/automatic-prayer-schedules'/);
  assert.match(schedule, /async function listAutomaticPrayerSchedules/);
  assert.match(schedule, /autoPrayerSchedule: true/);
});

test('weekly schedule normalizes ranges and rejects overlaps', () => {
  const { normalizeSchedule } = require('../src/services/group-schedule-service');
  const normalized = normalizeSchedule({
    timezone: 'Europe/Moscow',
    windows: [
      { weekday: 3, startMinute: 1080, endMinute: 1140, label: ' Вечерняя молитва ' },
      { weekday: 1, startMinute: 540, endMinute: 600 },
    ],
  });

  assert.equal(normalized.timezone, 'Europe/Moscow');
  assert.deepEqual(normalized.windows, [
    { weekday: 1, startMinute: 540, endMinute: 600, label: null },
    { weekday: 3, startMinute: 1080, endMinute: 1140, label: 'Вечерняя молитва' },
  ]);
  assert.throws(
    () =>
      normalizeSchedule({
        timezone: 'Europe/Moscow',
        windows: [
          { weekday: 5, startMinute: 600, endMinute: 720 },
          { weekday: 5, startMinute: 700, endMinute: 780 },
        ],
      }),
    (error) => error.code === 'VALIDATION_FAILED',
  );
});

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('JWT/JWKS contract verifies signature, claims and BigInt subject', async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  Object.assign(jwk, { kid: 'test-key', use: 'sig', alg: 'RS256' });
  const server = await listen((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  t.after(() => server.close());
  settings.auth.accessJwksUrl = `http://127.0.0.1:${server.address().port}/jwks`;
  settings.auth.issuer = 'identity-test';
  settings.auth.audience = 'community-test';
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: '42',
      iss: 'identity-test',
      aud: 'community-test',
      exp: Math.floor(Date.now() / 1000) + 60,
      status: 'ACTIVE',
      sid: 'session-42',
      sv: 1,
      permissions: ['community.groups.read'],
    }),
  ).toString('base64url');
  const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
  const { verifyToken } = require('../src/middleware/auth');
  assert.equal((await verifyToken(`${header}.${payload}.${signature}`)).sub, '42');
});

test('Community S3 contract presigns only a server-provided private object key', async () => {
  Object.assign(settings.storage, {
    internalEndpoint: 'http://community-minio:9000',
    publicEndpoint: 'https://community-files.invalid',
    bucket: 'community-private',
    region: 'us-east-1',
    accessKeyId: 'community-access',
    secretAccessKey: 'community-secret',
    forcePathStyle: true,
    uploadTtlSeconds: 900,
  });
  const storage = require('../src/integrations/storage-client');
  storage.resetClientsForTest();
  const upload = await storage.createUploadUrl({
    objectKey: 'tmp/42/550e8400-e29b-41d4-a716-446655440000',
    mimeType: 'image/png',
    checksumSha256: 'a'.repeat(64),
    category: 'post-attachment',
  });
  const url = new URL(upload.uploadUrl);
  assert.equal(url.origin, 'https://community-files.invalid');
  assert.match(url.pathname, /community-private\/tmp\/42\/550e8400-e29b-41d4-a716-446655440000$/);
  assert.equal(url.searchParams.get('x-amz-meta-sha256'), 'a'.repeat(64));
  assert.equal(upload.headers['content-type'], 'image/png');
  assert.equal('storageKey' in upload, false);
});

test('production service JWT contracts use scoped issuer, audience and subject', async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  Object.assign(jwk, { kid: 'service-key', use: 'sig', alg: 'RS256' });
  const server = await listen((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  t.after(() => server.close());
  Object.assign(settings.serviceAuth, {
    issuer: 'molitva-services',
    identityAudience: 'identity-internal',
    communityAudience: 'community-internal',
    communitySubject: 'community',
    identitySubject: 'identity',
    privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    keyId: 'service-key',
    identityJwksUrl: `http://127.0.0.1:${server.address().port}/jwks`,
    ttlSeconds: 120,
  });
  const { getIdentityServiceToken, serviceJwks } = require('../src/integrations/service-token');
  const outbound = getIdentityServiceToken(['identity.users.context.read']);
  const outboundClaims = JSON.parse(Buffer.from(outbound.split('.')[1], 'base64url').toString('utf8'));
  assert.equal(outboundClaims.sub, 'community');
  assert.equal(outboundClaims.aud, 'identity-internal');
  assert.equal(outboundClaims.scope, 'identity.users.context.read');
  assert.ok(outboundClaims.jti);
  assert.equal(serviceJwks().keys[0].kid, 'service-key');

  const introspection = getIdentityServiceToken(['identity.auth.introspect']);
  const introspectionClaims = JSON.parse(Buffer.from(introspection.split('.')[1], 'base64url').toString('utf8'));
  assert.equal(introspectionClaims.scope, 'identity.auth.introspect');
  assert.notEqual(introspection, outbound);

  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'service-key' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: 'molitva-services',
      aud: 'community-internal',
      sub: 'identity',
      iat: now,
      exp: now + 60,
      jti: '550e8400-e29b-41d4-a716-446655440000',
      scope: 'community.identity.events.write',
    }),
  ).toString('base64url');
  const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
  const { verifyIdentityServiceToken } = require('../src/integrations/service-auth');
  const verified = await verifyIdentityServiceToken(`${header}.${payload}.${signature}`);
  assert.equal(verified.sub, 'identity');
  assert.deepEqual(verified.scopes, ['community.identity.events.write']);
});
