const { randomBytes, createHash } = require('node:crypto');
const { groupTags, tagFilter } = require('./catalog-tags');
const { activityForGroups } = require('./group-activity');
const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');
const v = require('../utils/validation');
const { page, result } = require('../utils/pagination');
const {
  groupContext,
  isActive,
  isOwner,
  requireGroupManager,
  requireGroupMember,
  requireGroupOwner,
  requireGroupSettingsManager,
  requireGroupScheduleEditor,
} = require('./access');
const identityClient = require('../integrations/identity-client');
const eventPublisher = require('../integrations/event-publisher');
const attachments = require('./attachments-service');
const { hasPermission } = require('../middleware/auth');
const settings = require('../config/settings');
const { encryptInvitationToken, decryptInvitationToken } = require('../utils/invitation-token');
const { moderateUserText } = require('../utils/user-text');
const {
  PUBLIC_GROUP_SELECT,
  groupVisibilityWhere,
  isActiveAuth,
  mapGroup,
  mapMember,
  loadProfileMap,
} = require('./public-content-policy');

const GROUP_TYPES = ['PUBLIC', 'INVITE_ONLY'];
const MEMBER_ROLES = ['MEMBER', 'MODERATOR'];
const SELF_SERVICE_ACCOUNT_KINDS = new Set(['LAYPERSON', 'CHURCH', 'CLERGY']);

function communityCreationMode(auth, owner) {
  if (SELF_SERVICE_ACCOUNT_KINDS.has(owner?.accountKind)) {
    return 'USER_SELF_SERVICE';
  }
  return hasPermission(auth, 'community.groups.create') ? 'PRIVILEGED' : null;
}

async function createInitialInvitation(tx, groupId, actorUserId) {
  const token = randomBytes(32).toString('base64url');
  const invitation = await tx.groupInvitation.create({
    data: {
      groupId,
      tokenHash: createHash('sha256').update(token).digest('hex'),
      tokenCiphertext: encryptInvitationToken(token),
      legacyPermanent: true,
      invitedUserId: null,
      createdByUserId: actorUserId,
      maxUses: null,
      expiresAt: null,
    },
  });
  return {
    id: String(invitation.id),
    token,
    maxUses: invitation.maxUses,
    useCount: invitation.useCount,
    expiresAt: invitation.expiresAt,
  };
}

async function getPrayerReviewAccess(groupId, auth) {
  await requireGroupMember(prisma, groupId, auth);
  const actor = await identityClient.verifyUserAvailability(auth.actorUserId);
  const accountKind = String(actor.accountKind || '').toUpperCase();
  const reviewStatus = String(actor.reviewStatus || 'NOT_REQUIRED').toUpperCase();
  return {
    allowed:
      ['CHURCH', 'CLERGY'].includes(accountKind) &&
      reviewStatus === 'APPROVED',
    accountKind,
    reviewStatus,
  };
}

function presentInvitation(invitation, { revealLegacyToken = false, token } = {}) {
  const safe = { ...invitation };
  const tokenCiphertext = safe.tokenCiphertext;
  delete safe.tokenHash;
  delete safe.tokenCiphertext;
  const revealed =
    token ??
    (revealLegacyToken && safe.legacyPermanent && tokenCiphertext
      ? decryptInvitationToken(tokenCiphertext)
      : undefined);
  return { ...safe, ...(revealed ? { token: revealed } : {}) };
}

function cursorWhere(cursor, field = 'id') {
  return cursor ? { [field]: { lt: cursor.id } } : {};
}

// A church community can be created by an administrator on behalf of the church.
async function groupSearch(query) {
  if (!query.q) return { where: {}, select: {}, map: mapGroup };
  const q = v.string(query.q, 'q', { min: 1, max: 100 });
  let names;
  let founderSearchUnavailable = false;
  try {
    names = await identityClient.searchCommunityFounders(q);
  } catch (error) {
    if (error.code !== 'DEPENDENCY_UNAVAILABLE') throw error;
    names = new Map();
    founderSearchUnavailable = true;
  }
  const ids = [...names.keys()];
  const contains = { contains: q.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' };
  const matches = [{ name: contains }, { description: contains }];
  if (ids.length) {
    matches.push({ churchAccountUserId: { in: ids } }, { churchAccountUserId: null, createdByUserId: { in: ids } });
  }
  return {
    founderSearchUnavailable,
    where: { OR: matches },
    select: { createdByUserId: true },
    map(row, membership) {
      const group = mapGroup(row, membership);
      const founder = names.get(row.churchAccountUserId ?? row.createdByUserId);
      if (founder) group.founderName = founder;
      return group;
    },
  };
}

async function listPublicGroups(query, auth = null) {
  const pagination = page(query);
  const groupType = query.type ? v.enumValue(query.type, 'type', GROUP_TYPES) : undefined;
  const authenticated = Boolean(auth?.actorUserId && auth?.accountStatus === 'ACTIVE');
  if (!authenticated && groupType && groupType !== 'PUBLIC') return { items: [], nextCursor: null };
  const search = await groupSearch(query);
  const rows = await prisma.group.findMany({
    where: {
      status: 'ACTIVE',
      deletedAt: null,
      ...(authenticated ? (groupType ? { groupType } : {}) : { groupType: 'PUBLIC' }),
      ...tagFilter(query.tagId),
      ...cursorWhere(pagination.cursor),
      ...search.where,
    },
    orderBy: [{ id: 'desc' }],
    take: pagination.take,
    select: {
      ...PUBLIC_GROUP_SELECT,
      ...search.select,
      ...(authenticated
        ? {
            members: {
              where: { userId: auth.actorUserId },
              take: 1,
              select: {
                role: true,
                status: true,
                canPublish: true,
                canCreatePrayer: true,
                canManageSettings: true,
                canEditSchedule: true,
                canFulfillPrayerRequests: true,
              },
            },
          }
        : {}),
    },
  });
  const paged = result(rows, pagination.limit);
  const items = paged.items.map((row) => search.map(row, authenticated ? (row.members?.[0] ?? null) : undefined));
  if (query.activity === '30d') await activityForGroups(items, prisma);
  return {
    ...paged,
    founderSearchUnavailable: search.founderSearchUnavailable,
    items,
  };
}

async function listMyGroups(actorUserId, query) {
  const pagination = page(query);
  const search = await groupSearch(query);
  const rows = await prisma.groupMember.findMany({
    where: {
      userId: actorUserId,
      status: 'ACTIVE',
      group: { status: 'ACTIVE', deletedAt: null, ...tagFilter(query.tagId), ...search.where },
      ...cursorWhere(pagination.cursor, 'groupId'),
    },
    orderBy: [{ groupId: 'desc' }],
    take: pagination.take,
    select: {
      groupId: true,
      role: true,
      status: true,
      canPublish: true,
      canCreatePrayer: true,
      canManageSettings: true,
      canEditSchedule: true,
      canFulfillPrayerRequests: true,
      group: { select: { ...PUBLIC_GROUP_SELECT, ...search.select } },
    },
  });
  const normalized = rows.map((row) =>
    search.map(row.group, {
      role: row.role,
      status: row.status,
      canPublish: row.canPublish,
      canCreatePrayer: row.canCreatePrayer,
      canManageSettings: row.canManageSettings,
      canEditSchedule: row.canEditSchedule,
      canFulfillPrayerRequests: row.canFulfillPrayerRequests,
    }),
  );
  return { ...result(normalized, pagination.limit), founderSearchUnavailable: search.founderSearchUnavailable };
}

async function getGroup(groupId, auth) {
  const activeAuth = isActiveAuth(auth) ? auth : null;
  const group = await prisma.group.findFirst({
    where: { id: groupId, ...groupVisibilityWhere(activeAuth) },
    select: {
      ...PUBLIC_GROUP_SELECT,
      ...(activeAuth
        ? {
            members: {
              where: { userId: activeAuth.actorUserId },
              select: {
                role: true,
                status: true,
                canPublish: true,
                canCreatePrayer: true,
                canManageSettings: true,
                canEditSchedule: true,
                canFulfillPrayerRequests: true,
              },
              take: 1,
            },
          }
        : {}),
    },
  });
  if (!group) throw errors.notFound();
  const membership = activeAuth
    ? group.members?.[0]
      ? {
          role: group.members[0].role,
          status: group.members[0].status,
          canPublish: group.members[0].canPublish,
          canCreatePrayer: group.members[0].canCreatePrayer,
          canManageSettings: group.members[0].canManageSettings,
          canEditSchedule: group.members[0].canEditSchedule,
          canFulfillPrayerRequests: group.members[0].canFulfillPrayerRequests,
        }
      : null
    : undefined;
  return mapGroup(group, membership);
}

async function createGroup(actorUserId, body) {
  v.object(body);
  if (body.website) throw errors.unprocessable('BOT_DETECTED', 'Запрос отклонён');
  const data = {
    name: moderateUserText(v.string(body.name, 'name', { min: 1, max: 100 }), 'name'),
    description: moderateUserText(v.string(body.description, 'description', { min: 1, max: 5000 }), 'description'),
    groupType: v.enumValue(body.groupType ?? 'PUBLIC', 'groupType', GROUP_TYPES),
    allowComments: body.allowComments == null ? true : v.boolean(body.allowComments, 'allowComments'),
    createdByUserId: actorUserId,
    ...(await groupTags(body.tagIds)),
  };
  const group = await prisma.$transaction(async (tx) => {
    const created = await tx.group.create({ data });
    await tx.groupMember.create({
      data: { groupId: created.id, userId: actorUserId, role: 'OWNER', status: 'ACTIVE', joinedAt: new Date() },
    });
    await tx.groupMemberEvent.create({
      data: {
        groupId: created.id,
        memberUserId: actorUserId,
        actorUserId,
        action: 'JOINED',
        newRole: 'OWNER',
        newStatus: 'ACTIVE',
      },
    });
    await eventPublisher.record(tx, 'community.group.created.v1', {
      groupId: String(created.id),
      groupType: created.groupType,
    });
    const initialInvitation =
      created.groupType === 'INVITE_ONLY' ? await createInitialInvitation(tx, created.id, actorUserId) : null;
    return { ...created, initialInvitation };
  });
  return group;
}

async function createChurchGroup(auth, body, verifiedOwner = null) {
  v.object(body);
  if (body.website) throw errors.unprocessable('BOT_DETECTED', 'Запрос отклонён');
  const ownerUserId = v.id(body.ownerUserId, 'ownerUserId');
  const timezone = v.timezone(body.timezone);
  const owner = verifiedOwner ?? (await identityClient.verifyUserAvailability(ownerUserId));
  if (
    (verifiedOwner && String(owner.id) !== String(ownerUserId)) ||
    owner.accountKind !== 'CHURCH' ||
    owner.reviewStatus !== 'APPROVED'
  ) {
    throw errors.unprocessable(
      'CHURCH_OWNER_REQUIRED',
      'Владельцем храмового сообщества может быть только подтверждённый аккаунт храма',
    );
  }
  const existing = await prisma.group.findFirst({
    where: { churchAccountUserId: ownerUserId, deletedAt: null },
    select: { id: true },
  });
  if (existing) {
    throw errors.conflict('CHURCH_COMMUNITY_EXISTS', 'К аккаунту храма уже привязано сообщество');
  }
  const data = {
    name: moderateUserText(v.string(body.name, 'name', { min: 1, max: 100 }), 'name'),
    description: moderateUserText(v.string(body.description, 'description', { min: 1, max: 5000 }), 'description'),
    groupType: 'PUBLIC',
    allowComments: body.allowComments == null ? true : v.boolean(body.allowComments, 'allowComments'),
    createdByUserId: auth.actorUserId,
    churchAccountUserId: ownerUserId,
    ...(await groupTags(body.tagIds)),
    timezone,
  };
  return prisma.$transaction(async (tx) => {
    const created = await tx.group.create({ data });
    await tx.groupMember.create({
      data: { groupId: created.id, userId: ownerUserId, role: 'OWNER', status: 'ACTIVE', joinedAt: new Date() },
    });
    await tx.groupMemberEvent.create({
      data: {
        groupId: created.id,
        memberUserId: ownerUserId,
        actorUserId: auth.actorUserId,
        action: 'JOINED',
        newRole: 'OWNER',
        newStatus: 'ACTIVE',
        metadata: { provisioning: 'church_community' },
      },
    });
    await eventPublisher.record(tx, 'community.group.created.v1', {
      groupId: String(created.id),
      groupType: created.groupType,
    });
    return created;
  });
}

async function createCommunity(auth, body) {
  v.object(body);
  const owner = await identityClient.verifyUserAvailability(auth.actorUserId);
  const creationMode = communityCreationMode(auth, owner);
  if (!creationMode) {
    throw errors.forbidden('COMMUNITY_CREATOR_REQUIRED', 'Этот тип аккаунта не может создавать сообщества');
  }
  const created = await createGroup(auth.actorUserId, body);
  return { ...(await getGroup(created.id, auth)), initialInvitation: created.initialInvitation ?? null };
}

async function updateGroup(groupId, auth, body) {
  v.object(body);
  const { group } = await requireGroupOwner(prisma, groupId, auth);
  // A partial edit may omit tags only when this community is already tagged.
  const data = body.tagIds === undefined && group.tagIds?.length ? {} : await groupTags(body.tagIds);
  if ('name' in body) data.name = moderateUserText(v.string(body.name, 'name', { min: 1, max: 100 }), 'name');
  if ('description' in body)
    data.description =
      body.description === null
        ? null
        : moderateUserText(v.string(body.description, 'description', { min: 1, max: 5000 }), 'description');
  if ('groupType' in body) data.groupType = v.enumValue(body.groupType, 'groupType', GROUP_TYPES);
  if ('allowComments' in body) data.allowComments = v.boolean(body.allowComments, 'allowComments');
  if ('timezone' in body) {
    if (!group.churchAccountUserId) {
      throw errors.unprocessable(
        'CHURCH_COMMUNITY_REQUIRED',
        'Часовой пояс расписания доступен только сообществу храма',
      );
    }
    data.timezone = v.timezone(body.timezone);
  }
  if (!Object.keys(data).length) throw errors.badRequest('EMPTY_UPDATE', 'Нет полей для изменения');
  return prisma.$transaction(async (tx) => {
    if (data.tagIds) {
      await tx.$queryRaw`SELECT id FROM community.groups WHERE id = ${groupId} FOR UPDATE`;
      const current = await requireGroupOwner(tx, groupId, auth);
      if (current.group.status !== 'ACTIVE' || current.group.deletedAt) throw errors.notFound();
    }
    const updated = await tx.group.update({ where: { id: groupId }, data });
    if (data.timezone && data.timezone !== group.timezone) {
      await tx.moderationEvent.create({
        data: {
          targetType: 'GROUP',
          targetId: groupId,
          actorUserId: auth.actorUserId,
          action: 'CHANGE_TIMEZONE',
          reason: 'owner_update',
          metadata: { previousTimezone: group.timezone, newTimezone: data.timezone, source: 'owner' },
        },
      });
    }
    await eventPublisher.record(tx, 'community.group.updated.v1', {
      groupId: String(groupId),
    });
    return updated;
  });
}

async function updateGroupSettings(groupId, auth, body) {
  v.object(body);
  const data = {};
  if ('allowComments' in body) data.allowComments = v.boolean(body.allowComments, 'allowComments');
  if ('autoPrayerSchedule' in body) {
    if (!settings.features.automaticPrayerSchedules) throw errors.notFound('ROUTE_NOT_FOUND', 'Маршрут не найден');
    data.autoPrayerSchedule = v.boolean(body.autoPrayerSchedule, 'autoPrayerSchedule');
  }
  if (!Object.keys(data).length) throw errors.badRequest('EMPTY_UPDATE', 'Нет настроек для изменения');
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM community.groups WHERE id = ${groupId} FOR UPDATE`;
    if ('allowComments' in data) await requireGroupSettingsManager(tx, groupId, auth);
    if ('autoPrayerSchedule' in data) await requireGroupScheduleEditor(tx, groupId, auth);
    if (data.autoPrayerSchedule && !(await tx.groupScheduleWindow.count({ where: { groupId } }))) {
      throw errors.unprocessable(
        'WEEKLY_SCHEDULE_REQUIRED',
        'Для автоматического запуска добавьте хотя бы один интервал расписания',
      );
    }
    const updated = await tx.group.update({ where: { id: groupId }, data });
    await eventPublisher.record(tx, 'community.group.updated.v1', {
      groupId: String(groupId),
      change: 'community_settings',
    });
    return updated;
  });
}

async function updateGroupTimezoneByAdmin(groupId, auth, body) {
  v.object(body);
  const timezone = v.timezone(body.timezone);
  const reason = v.reason(body.reason);
  const group = await prisma.group.findUnique({ where: { id: groupId } });
  if (!group) throw errors.notFound();
  if (!group.churchAccountUserId) {
    throw errors.unprocessable('CHURCH_COMMUNITY_REQUIRED', 'Часовой пояс расписания доступен только сообществу храма');
  }
  if (group.timezone === timezone) return group;
  return prisma.$transaction(async (tx) => {
    const updated = await tx.group.update({ where: { id: groupId }, data: { timezone } });
    await tx.moderationEvent.create({
      data: {
        targetType: 'GROUP',
        targetId: groupId,
        actorUserId: auth.actorUserId,
        action: 'CHANGE_TIMEZONE',
        reason,
        metadata: { previousTimezone: group.timezone, newTimezone: timezone, source: 'admin' },
      },
    });
    await eventPublisher.record(tx, 'community.group.updated.v1', { groupId: String(groupId) });
    return updated;
  });
}

async function changeGroupStatus(groupId, auth, status, body = {}) {
  v.object(body);
  const admin = hasPermission(auth, 'community.groups.moderate');
  await requireGroupManager(prisma, groupId, auth, !admin);
  const current = await prisma.group.findUnique({ where: { id: groupId } });
  if (!current) throw errors.notFound();
  const allowed = {
    ARCHIVED: ['ACTIVE'],
    ACTIVE: ['ARCHIVED', 'SUSPENDED'],
    DELETED: ['ACTIVE', 'ARCHIVED', 'SUSPENDED'],
    SUSPENDED: ['ACTIVE'],
  };
  if (!allowed[status]?.includes(current.status))
    throw errors.conflict('STATE_CONFLICT', 'Недопустимый переход статуса группы');
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const changed = await tx.group.updateMany({
      where: { id: groupId, status: current.status },
      data: {
        status,
        statusChangedAt: now,
        statusChangedByUserId: auth.actorUserId,
        statusReason: body.reason == null ? null : v.reason(body.reason),
        archivedAt: status === 'ARCHIVED' ? now : status === 'ACTIVE' ? null : current.archivedAt,
        deletedAt: status === 'DELETED' ? now : current.deletedAt,
      },
    });
    if (changed.count !== 1) throw errors.conflict('STATE_CONFLICT');
    const updated = await tx.group.findUnique({ where: { id: groupId } });
    await eventPublisher.record(
      tx,
      status === 'DELETED' ? 'community.group.deleted.v1' : 'community.group.updated.v1',
      {
        groupId: String(groupId),
        status,
      },
    );
    if (status === 'DELETED') await attachments.markGroupObjectsForCleanup(tx, groupId, 'group_deleted');
    if (status === 'ACTIVE') await attachments.restoreGroupObjects(tx, groupId);
    return updated;
  });
}

async function getMembership(groupId, actorUserId) {
  const group = await prisma.group.findUnique({ where: { id: groupId }, select: { id: true } });
  if (!group) throw errors.notFound();
  return prisma.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: actorUserId } } });
}

async function joinGroup(groupId, actorUserId) {
  const { group, member } = await groupContext(prisma, groupId, actorUserId);
  if (!group || group.status !== 'ACTIVE') throw errors.notFound();
  if (group.groupType !== 'PUBLIC')
    throw errors.conflict('JOIN_NOT_ALLOWED', 'Для этой группы требуется заявка или приглашение');
  if (member?.status === 'BLOCKED') throw errors.forbidden('MEMBERSHIP_BLOCKED', 'Участие заблокировано');
  if (isActive(member)) return member;
  const joinedAt = new Date();
  const joined = await prisma.$transaction(async (tx) => {
    const saved = await tx.groupMember.upsert({
      where: { groupId_userId: { groupId, userId: actorUserId } },
      create: { groupId, userId: actorUserId, role: 'MEMBER', status: 'ACTIVE', joinedAt },
      update: {
        role: 'MEMBER',
        status: 'ACTIVE',
        canPublish: false,
        canCreatePrayer: false,
        canManageSettings: false,
        canEditSchedule: false,
        canFulfillPrayerRequests: false,
        joinedAt,
        leftAt: null,
        statusChangedByUserId: actorUserId,
        statusReason: null,
      },
    });
    await tx.groupMemberEvent.create({
      data: {
        groupId,
        memberUserId: actorUserId,
        actorUserId,
        action: 'JOINED',
        previousStatus: member?.status,
        newStatus: 'ACTIVE',
        newRole: 'MEMBER',
      },
    });
    await eventPublisher.record(tx, 'community.member.joined', {
      groupId: String(groupId),
      userId: String(actorUserId),
    });
    return saved;
  });
  return joined;
}

async function leaveGroup(groupId, actorUserId) {
  const { group, member } = await groupContext(prisma, groupId, actorUserId);
  if (!group || !isActive(member)) throw errors.notFound();
  if (member.role === 'OWNER') throw errors.conflict('OWNER_CANNOT_LEAVE', 'Сначала передайте владение группой');
  await prisma.$transaction(async (tx) => {
    await tx.groupMember.update({
      where: { groupId_userId: { groupId, userId: actorUserId } },
      data: {
        status: 'LEFT',
        canPublish: false,
        canCreatePrayer: false,
        canManageSettings: false,
        canEditSchedule: false,
        canFulfillPrayerRequests: false,
        leftAt: new Date(),
        statusChangedByUserId: actorUserId,
      },
    });
    await tx.groupMemberEvent.create({
      data: {
        groupId,
        memberUserId: actorUserId,
        actorUserId,
        action: 'LEFT',
        previousStatus: 'ACTIVE',
        newStatus: 'LEFT',
      },
    });
    await eventPublisher.record(tx, 'community.member.left', { groupId: String(groupId), userId: String(actorUserId) });
  });
}

async function listMembers(groupId, auth, query) {
  const { group, member } = await groupContext(prisma, groupId, auth.actorUserId);
  if (!group || group.status !== 'ACTIVE' || (group.groupType !== 'PUBLIC' && !isActive(member)))
    throw errors.notFound();
  const pagination = page(query);
  const rows = await prisma.groupMember.findMany({
    where: { groupId, status: 'ACTIVE', ...cursorWhere(pagination.cursor, 'userId') },
    orderBy: { userId: 'desc' },
    take: pagination.take,
    select: {
      userId: true,
      role: true,
      canPublish: true,
      canCreatePrayer: true,
      canManageSettings: true,
      canEditSchedule: true,
      canFulfillPrayerRequests: true,
    },
  });
  const cursorRows = rows.map((row) => ({ ...row, id: row.userId }));
  const paged = result(cursorRows, pagination.limit);
  const profiles = await loadProfileMap(paged.items.map((row) => row.userId));
  return { ...paged, items: paged.items.map((row) => mapMember(row, profiles)) };
}

async function listMemberEvents(groupId, auth, query) {
  await requireGroupManager(prisma, groupId, auth);
  const pagination = page(query);
  const rows = await prisma.groupMemberEvent.findMany({
    where: { groupId, ...cursorWhere(pagination.cursor) },
    orderBy: { id: 'desc' },
    take: pagination.take,
  });
  return result(rows, pagination.limit);
}

async function changeMemberRole(groupId, targetUserId, auth, role, reason) {
  await requireGroupManager(prisma, groupId, auth, true);
  role = v.enumValue(role, 'role', MEMBER_ROLES);
  const target = await prisma.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: targetUserId } } });
  if (!isActive(target) || target.role === 'OWNER') throw errors.notFound();
  if (target.role === role) return target;
  const updated = await prisma.$transaction(async (tx) => {
    const value = await tx.groupMember.update({
      where: { groupId_userId: { groupId, userId: targetUserId } },
      data: { role },
    });
    await tx.groupMemberEvent.create({
      data: {
        groupId,
        memberUserId: targetUserId,
        actorUserId: auth.actorUserId,
        action: 'ROLE_CHANGED',
        previousRole: target.role,
        newRole: role,
        reason,
      },
    });
    await eventPublisher.record(tx, 'community.member.role_changed', {
      groupId: String(groupId),
      userId: String(targetUserId),
      role,
    });
    return value;
  });
  return updated;
}

async function changeMemberPublishing(groupId, targetUserId, auth, canPublish) {
  await requireGroupOwner(prisma, groupId, auth);
  canPublish = v.boolean(canPublish, 'canPublish');
  const target = await prisma.groupMember.findUnique({
    where: { groupId_userId: { groupId, userId: targetUserId } },
  });
  if (!isActive(target) || target.role === 'OWNER') throw errors.notFound();
  if (target.canPublish === canPublish) return target;
  return prisma.$transaction(async (tx) => {
    const updated = await tx.groupMember.update({
      where: { groupId_userId: { groupId, userId: targetUserId } },
      data: { canPublish },
    });
    await tx.groupMemberEvent.create({
      data: {
        groupId,
        memberUserId: targetUserId,
        actorUserId: auth.actorUserId,
        action: 'PUBLISH_PERMISSION_CHANGED',
        previousRole: target.role,
        newRole: target.role,
        metadata: { previousCanPublish: target.canPublish, canPublish },
      },
    });
    await eventPublisher.record(tx, 'community.member.publish_permission_changed.v1', {
      groupId: String(groupId),
      userId: String(targetUserId),
      canPublish,
    });
    return updated;
  });
}

async function changeMemberPrayerPermission(groupId, targetUserId, auth, canCreatePrayer) {
  await requireGroupOwner(prisma, groupId, auth);
  canCreatePrayer = v.boolean(canCreatePrayer, 'canCreatePrayer');
  const target = await prisma.groupMember.findUnique({
    where: { groupId_userId: { groupId, userId: targetUserId } },
  });
  if (!isActive(target) || target.role === 'OWNER') throw errors.notFound();
  if (target.canCreatePrayer === canCreatePrayer) return target;
  return prisma.$transaction(async (tx) => {
    const updated = await tx.groupMember.update({
      where: { groupId_userId: { groupId, userId: targetUserId } },
      data: { canCreatePrayer },
    });
    await tx.groupMemberEvent.create({
      data: {
        groupId,
        memberUserId: targetUserId,
        actorUserId: auth.actorUserId,
        action: 'PRAYER_PERMISSION_CHANGED',
        previousRole: target.role,
        newRole: target.role,
        metadata: { previousCanCreatePrayer: target.canCreatePrayer, canCreatePrayer },
      },
    });
    await eventPublisher.record(tx, 'community.member.prayer_permission_changed.v1', {
      groupId: String(groupId),
      userId: String(targetUserId),
      canCreatePrayer,
    });
    return updated;
  });
}

async function changeMemberSettingsPermission(groupId, targetUserId, auth, canManageSettings) {
  await requireGroupOwner(prisma, groupId, auth);
  canManageSettings = v.boolean(canManageSettings, 'canManageSettings');
  const target = await prisma.groupMember.findUnique({
    where: { groupId_userId: { groupId, userId: targetUserId } },
  });
  if (!isActive(target) || target.role === 'OWNER') throw errors.notFound();
  if (target.canManageSettings === canManageSettings) return target;
  return prisma.$transaction(async (tx) => {
    const updated = await tx.groupMember.update({
      where: { groupId_userId: { groupId, userId: targetUserId } },
      data: { canManageSettings },
    });
    await tx.groupMemberEvent.create({
      data: {
        groupId,
        memberUserId: targetUserId,
        actorUserId: auth.actorUserId,
        action: 'SETTINGS_PERMISSION_CHANGED',
        previousRole: target.role,
        newRole: target.role,
        metadata: { previousCanManageSettings: target.canManageSettings, canManageSettings },
      },
    });
    await eventPublisher.record(tx, 'community.member.settings_permission_changed.v1', {
      groupId: String(groupId),
      userId: String(targetUserId),
      canManageSettings,
    });
    return updated;
  });
}

async function changeMemberSchedulePermission(groupId, targetUserId, auth, canEditSchedule) {
  canEditSchedule = v.boolean(canEditSchedule, 'canEditSchedule');
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM community.groups WHERE id = ${groupId} FOR UPDATE`;
    await requireGroupOwner(tx, groupId, auth);
    const changed = await tx.groupMember.updateMany({
      where: { groupId, userId: targetUserId, status: 'ACTIVE', role: { not: 'OWNER' } },
      data: { canEditSchedule },
    });
    if (!changed.count) throw errors.notFound();
    await tx.groupMemberEvent.create({
      data: {
        groupId,
        memberUserId: targetUserId,
        actorUserId: auth.actorUserId,
        action: 'SCHEDULE_PERMISSION_CHANGED',
        metadata: { canEditSchedule },
      },
    });
    return { canEditSchedule };
  });
}

async function changeMemberStatus(groupId, targetUserId, auth, status, reason) {
  const { member: actor } = await requireGroupManager(prisma, groupId, auth);
  const target = await prisma.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: targetUserId } } });
  if (!target || target.role === 'OWNER' || targetUserId === auth.actorUserId) throw errors.notFound();
  if (actor?.role === 'MODERATOR' && target.role !== 'MEMBER') throw errors.forbidden();
  const actionMap = { BLOCKED: 'BLOCKED', ACTIVE: 'UNBLOCKED', REMOVED: 'REMOVED' };
  if (!actionMap[status]) throw errors.badRequest('STATUS_INVALID', 'Недопустимый статус участника');
  const updated = await prisma.$transaction(async (tx) => {
    const value = await tx.groupMember.update({
      where: { groupId_userId: { groupId, userId: targetUserId } },
      data: {
        status,
        ...(['BLOCKED', 'REMOVED'].includes(status)
          ? { canPublish: false, canCreatePrayer: false, canManageSettings: false, canEditSchedule: false, canFulfillPrayerRequests: false }
          : {}),
        statusChangedByUserId: auth.actorUserId,
        statusReason: reason,
        leftAt: status === 'REMOVED' ? new Date() : null,
      },
    });
    await tx.groupMemberEvent.create({
      data: {
        groupId,
        memberUserId: targetUserId,
        actorUserId: auth.actorUserId,
        action: actionMap[status],
        previousStatus: target.status,
        newStatus: status,
        reason,
      },
    });
    await eventPublisher.record(tx, 'community.member.status_changed', {
      groupId: String(groupId),
      userId: String(targetUserId),
      status,
    });
    return value;
  });
  return updated;
}

async function transferOwnership(groupId, targetUserId, auth, reason) {
  const { member: owner } = await requireGroupManager(prisma, groupId, auth, true);
  if (!isOwner(owner) || targetUserId === auth.actorUserId) throw errors.forbidden();
  const group = await prisma.group.findUnique({ where: { id: groupId }, select: { churchAccountUserId: true } });
  if (group?.churchAccountUserId) {
    throw errors.conflict(
      'CHURCH_COMMUNITY_OWNERSHIP_FIXED',
      'Владелец сообщества храма меняется только через административное переподключение аккаунта',
    );
  }
  const target = await prisma.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: targetUserId } } });
  if (!isActive(target))
    throw errors.unprocessable('TARGET_NOT_ACTIVE_MEMBER', 'Новый владелец должен быть активным участником');
  await prisma.$transaction(async (tx) => {
    const changed = await tx.groupMember.updateMany({
      where: { groupId, userId: auth.actorUserId, role: 'OWNER', status: 'ACTIVE' },
      data: {
        role: 'MODERATOR',
        canPublish: false,
        canCreatePrayer: false,
        canManageSettings: false,
        canEditSchedule: false,
        canFulfillPrayerRequests: false,
      },
    });
    if (changed.count !== 1) throw errors.conflict('STATE_CONFLICT');
    await tx.groupMember.update({
      where: { groupId_userId: { groupId, userId: targetUserId } },
      data: {
        role: 'OWNER',
        canPublish: false,
        canCreatePrayer: false,
        canManageSettings: false,
        canEditSchedule: false,
        canFulfillPrayerRequests: false,
      },
    });
    await tx.groupMemberEvent.create({
      data: {
        groupId,
        memberUserId: targetUserId,
        actorUserId: auth.actorUserId,
        action: 'OWNERSHIP_TRANSFERRED',
        previousRole: target.role,
        newRole: 'OWNER',
        reason,
        metadata: { previousOwnerUserId: String(auth.actorUserId) },
      },
    });
    await eventPublisher.record(tx, 'community.member.role_changed', {
      groupId: String(groupId),
      userId: String(targetUserId),
      role: 'OWNER',
    });
  });
}

async function createJoinRequest(groupId, actorUserId, body) {
  v.object(body);
  const { group, member } = await groupContext(prisma, groupId, actorUserId);
  if (!group || group.status !== 'ACTIVE') throw errors.notFound();
  if (group.groupType !== 'PRIVATE')
    throw errors.conflict('JOIN_REQUEST_NOT_ALLOWED', 'Заявка доступна только для закрытой группы');
  if (isActive(member) || member?.status === 'BLOCKED')
    throw errors.conflict('MEMBERSHIP_CONFLICT', 'Текущее состояние участия не позволяет создать заявку');
  const pending = await prisma.groupJoinRequest.findFirst({
    where: { groupId, userId: actorUserId, status: 'PENDING' },
  });
  if (pending) return pending;
  return prisma.groupJoinRequest.create({
    data: {
      groupId,
      userId: actorUserId,
      requestMessage: v.string(body.requestMessage, 'requestMessage', { max: 1000, optional: true }),
    },
  });
}

async function listJoinRequests(groupId, auth, query) {
  await requireGroupManager(prisma, groupId, auth);
  const pagination = page(query);
  const status = query.status
    ? v.enumValue(query.status, 'status', ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'])
    : 'PENDING';
  const rows = await prisma.groupJoinRequest.findMany({
    where: { groupId, status, ...cursorWhere(pagination.cursor) },
    orderBy: { id: 'desc' },
    take: pagination.take,
  });
  return result(rows, pagination.limit);
}

async function listMyJoinRequests(actorUserId, query) {
  const pagination = page(query);
  const rows = await prisma.groupJoinRequest.findMany({
    where: { userId: actorUserId, ...cursorWhere(pagination.cursor) },
    orderBy: { id: 'desc' },
    take: pagination.take,
    include: { group: true },
  });
  return result(rows, pagination.limit);
}

async function cancelJoinRequest(groupId, requestId, actorUserId) {
  const request = await prisma.groupJoinRequest.findFirst({
    where: { id: requestId, groupId, userId: actorUserId, status: 'PENDING' },
  });
  if (!request) throw errors.notFound();
  return prisma.groupJoinRequest.update({ where: { id: requestId }, data: { status: 'CANCELLED' } });
}

async function reviewJoinRequest(groupId, requestId, auth, approved, reason) {
  await requireGroupManager(prisma, groupId, auth);
  const request = await prisma.groupJoinRequest.findFirst({ where: { id: requestId, groupId, status: 'PENDING' } });
  if (!request) throw errors.notFound();
  return prisma.$transaction(async (tx) => {
    const changed = await tx.groupJoinRequest.updateMany({
      where: { id: requestId, status: 'PENDING' },
      data: {
        status: approved ? 'APPROVED' : 'REJECTED',
        reviewedByUserId: auth.actorUserId,
        reviewedAt: new Date(),
        reviewReason: reason,
      },
    });
    if (changed.count !== 1) throw errors.conflict('STATE_CONFLICT');
    const reviewed = await tx.groupJoinRequest.findUnique({ where: { id: requestId } });
    if (approved) {
      const existing = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: request.userId } },
      });
      if (existing?.status === 'BLOCKED') throw errors.conflict('MEMBERSHIP_BLOCKED', 'Участник заблокирован');
      await tx.groupMember.upsert({
        where: { groupId_userId: { groupId, userId: request.userId } },
        create: { groupId, userId: request.userId, status: 'ACTIVE', role: 'MEMBER', joinedAt: new Date() },
        update: {
          status: 'ACTIVE',
          role: 'MEMBER',
          canPublish: false,
          canCreatePrayer: false,
          canManageSettings: false,
          canEditSchedule: false,
          canFulfillPrayerRequests: false,
          joinedAt: new Date(),
          leftAt: null,
        },
      });
      await tx.groupMemberEvent.create({
        data: {
          groupId,
          memberUserId: request.userId,
          actorUserId: auth.actorUserId,
          action: 'JOINED',
          previousStatus: existing?.status,
          newStatus: 'ACTIVE',
          newRole: 'MEMBER',
        },
      });
      await eventPublisher.record(tx, 'community.member.joined', {
        groupId: String(groupId),
        userId: String(request.userId),
      });
    }
    return reviewed;
  });
}

async function listInvitations(groupId, auth, query) {
  await requireGroupManager(prisma, groupId, auth);
  const pagination = page(query);
  const rows = await prisma.groupInvitation.findMany({
    where: { groupId, ...cursorWhere(pagination.cursor) },
    orderBy: { id: 'desc' },
    take: pagination.take,
  });
  const paged = result(rows, pagination.limit);
  return { ...paged, items: paged.items.map((row) => presentInvitation(row, { revealLegacyToken: true })) };
}

async function createInvitation(groupId, auth, body) {
  v.object(body);
  await requireGroupManager(prisma, groupId, auth);
  const invitedUserId = body.invitedUserId == null ? null : v.id(body.invitedUserId, 'invitedUserId');
  if (invitedUserId) await identityClient.verifyUserAvailability(invitedUserId);
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const invitation = await prisma.groupInvitation.create({
    data: {
      groupId,
      tokenHash,
      invitedUserId,
      createdByUserId: auth.actorUserId,
      maxUses: v.integer(body.maxUses, 'maxUses', { min: 1, max: 10000, optional: true }),
      expiresAt: v.date(body.expiresAt, 'expiresAt', true),
    },
  });
  return presentInvitation(invitation, { token });
}

async function revokeInvitation(groupId, invitationId, auth) {
  await requireGroupManager(prisma, groupId, auth);
  const invitation = await prisma.groupInvitation.findFirst({ where: { id: invitationId, groupId, revokedAt: null } });
  if (!invitation) throw errors.notFound();
  const revoked = await prisma.groupInvitation.update({
    where: { id: invitationId },
    data: { revokedAt: new Date(), revokedByUserId: auth.actorUserId },
  });
  return presentInvitation(revoked);
}

async function acceptInvitation(actorUserId, token) {
  token = v.string(token, 'token', { min: 20, max: 500 });
  const tokenHash = createHash('sha256').update(token).digest('hex');
  return prisma.$transaction(async (tx) => {
    const locked =
      await tx.$queryRaw`SELECT id FROM community.group_invitations WHERE token_hash = ${tokenHash} FOR UPDATE`;
    if (!locked.length) throw errors.notFound('INVITATION_NOT_FOUND', 'Приглашение не найдено');
    const invitation = await tx.groupInvitation.findUnique({ where: { id: locked[0].id }, include: { group: true } });
    if (
      invitation.revokedAt ||
      invitation.group.status !== 'ACTIVE' ||
      (invitation.expiresAt && invitation.expiresAt <= new Date()) ||
      (invitation.maxUses != null && invitation.useCount >= invitation.maxUses) ||
      (invitation.invitedUserId && invitation.invitedUserId !== actorUserId)
    ) {
      throw errors.conflict('INVITATION_INVALID', 'Приглашение недействительно');
    }
    const member = await tx.groupMember.findUnique({
      where: { groupId_userId: { groupId: invitation.groupId, userId: actorUserId } },
    });
    if (member?.status === 'BLOCKED') throw errors.forbidden('MEMBERSHIP_BLOCKED', 'Участие заблокировано');
    await tx.groupInvitation.update({ where: { id: invitation.id }, data: { useCount: { increment: 1 } } });
    const saved = await tx.groupMember.upsert({
      where: { groupId_userId: { groupId: invitation.groupId, userId: actorUserId } },
      create: {
        groupId: invitation.groupId,
        userId: actorUserId,
        status: 'ACTIVE',
        role: 'MEMBER',
        joinedAt: new Date(),
        invitedByUserId: invitation.createdByUserId,
      },
      update: {
        status: 'ACTIVE',
        role: 'MEMBER',
        canPublish: false,
        canCreatePrayer: false,
        canManageSettings: false,
        canEditSchedule: false,
        canFulfillPrayerRequests: false,
        joinedAt: new Date(),
        leftAt: null,
        invitedByUserId: invitation.createdByUserId,
      },
    });
    await tx.groupMemberEvent.create({
      data: {
        groupId: invitation.groupId,
        memberUserId: actorUserId,
        actorUserId,
        action: 'JOINED',
        previousStatus: member?.status,
        newStatus: 'ACTIVE',
        newRole: 'MEMBER',
        metadata: { invitationId: String(invitation.id) },
      },
    });
    await eventPublisher.record(tx, 'community.member.joined', {
      groupId: String(invitation.groupId),
      userId: String(actorUserId),
    });
    return saved;
  });
}

module.exports = {
  listPublicGroups,
  listMyGroups,
  getGroup,
  communityCreationMode,
  createCommunity,
  createGroup,
  createChurchGroup,
  updateGroup,
  updateGroupSettings,
  updateGroupTimezoneByAdmin,
  changeGroupStatus,
  getMembership,
  getPrayerReviewAccess,
  joinGroup,
  leaveGroup,
  listMembers,
  listMemberEvents,
  changeMemberRole,
  changeMemberPublishing,
  changeMemberPrayerPermission,
  changeMemberSettingsPermission,
  changeMemberSchedulePermission,
  changeMemberStatus,
  transferOwnership,
  createJoinRequest,
  listJoinRequests,
  listMyJoinRequests,
  cancelJoinRequest,
  reviewJoinRequest,
  listInvitations,
  createInvitation,
  revokeInvitation,
  acceptInvitation,
};
