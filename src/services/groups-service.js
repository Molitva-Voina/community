const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');
const v = require('../utils/validation');
const {
  groupContext,
  isActive,
  requireGroupManager,
  requireGroupOwner,
  requireGroupSettingsManager,
  requireGroupScheduleEditor,
} = require('./access');
const identityClient = require('../integrations/identity-client');
const eventPublisher = require('../integrations/event-publisher');
const attachments = require('./attachments-service');
const { hasPermission } = require('../middleware/auth');
const settings = require('../config/settings');
const { moderateUserText } = require('../utils/user-text');
const {
  leaveGroup,
  changeMemberRole,
  changeMemberPublishing,
  changeMemberPrayerPermission,
  changeMemberSettingsPermission,
  changeMemberSchedulePermission,
  changeMemberStatus,
  transferOwnership,
} = require('./membership-commands');
const {
  getPrayerReviewAccess,
  listPublicGroups,
  listMyGroups,
  getGroup,
  getMembership,
  listMembers,
  listMemberEvents,
} = require('./group-queries');
const {
  createInitialInvitation,
  listInvitations,
  createInvitation,
  revokeInvitation,
  acceptInvitation,
} = require('./group-invitations');
const {
  createJoinRequest,
  listJoinRequests,
  listMyJoinRequests,
  cancelJoinRequest,
  reviewJoinRequest,
} = require('./join-requests');

const { GROUP_TYPES } = require('./public-content-policy');
const SELF_SERVICE_ACCOUNT_KINDS = new Set(['LAYPERSON', 'CHURCH', 'CLERGY']);

function communityCreationMode(auth, owner) {
  if (SELF_SERVICE_ACCOUNT_KINDS.has(owner?.accountKind)) {
    return 'USER_SELF_SERVICE';
  }
  return hasPermission(auth, 'community.groups.create') ? 'PRIVILEGED' : null;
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
  const data = {};
  if ('name' in body) data.name = moderateUserText(v.string(body.name, 'name', { min: 1, max: 100 }), 'name');
  if ('description' in body)
    data.description = moderateUserText(
      v.string(body.description, 'description', { min: 1, max: 5000 }),
      'description',
    );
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

async function joinGroup(groupId, actorUserId) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM community.groups WHERE id = ${groupId} FOR UPDATE`;
    const { group, member } = await groupContext(tx, groupId, actorUserId);
    if (!group || group.status !== 'ACTIVE') throw errors.notFound();
    if (group.groupType !== 'PUBLIC')
      throw errors.conflict('JOIN_NOT_ALLOWED', 'Для этой группы требуется заявка или приглашение');
    if (member?.status === 'BLOCKED') throw errors.forbidden('MEMBERSHIP_BLOCKED', 'Участие заблокировано');
    if (isActive(member)) return member;
    const joinedAt = new Date();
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
