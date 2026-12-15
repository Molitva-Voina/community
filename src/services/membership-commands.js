const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');
const v = require('../utils/validation');
const { groupContext, isActive, isOwner, requireGroupManager, requireGroupOwner } = require('./access');
const MEMBER_ROLES = ['MEMBER', 'MODERATOR'];
function lockGroup(tx, groupId) {
  return tx.$queryRaw`SELECT id FROM community.groups WHERE id = ${groupId} FOR UPDATE`;
}
async function leaveGroup(groupId, actorUserId) {
  await prisma.$transaction(async (tx) => {
    await lockGroup(tx, groupId);
    const { group, member } = await groupContext(tx, groupId, actorUserId);
    if (!group || !isActive(member)) throw errors.notFound();
    if (member.role === 'OWNER') throw errors.conflict('OWNER_CANNOT_LEAVE', 'Сначала передайте владение группой');

    await tx.groupMember.update({
      where: { groupId_userId: { groupId, userId: actorUserId } },
      data: {
        status: 'LEFT',
        canPublish: false,
        canCreatePrayer: false,
        canManageSettings: false,
        canEditSchedule: false,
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
  });
}

async function changeMemberRole(groupId, targetUserId, auth, role, reason) {
  const updated = await prisma.$transaction(async (tx) => {
    await lockGroup(tx, groupId);
    await requireGroupManager(tx, groupId, auth, true);
    role = v.enumValue(role, 'role', MEMBER_ROLES);
    const target = await tx.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: targetUserId } } });
    if (!isActive(target) || target.role === 'OWNER') throw errors.notFound();
    if (target.role === role) return target;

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
    return value;
  });
  return updated;
}

function changePermission(groupId, targetUserId, auth, field, value, action) {
  const enabled = v.boolean(value, field);
  return prisma.$transaction(async (tx) => {
    await lockGroup(tx, groupId);
    await requireGroupOwner(tx, groupId, auth);
    const where = { groupId_userId: { groupId, userId: targetUserId } };
    const target = await tx.groupMember.findUnique({ where });
    if (!isActive(target) || target.role === 'OWNER') throw errors.notFound();
    const result = field === 'canEditSchedule' ? { [field]: enabled } : target;
    if (target[field] === enabled) return result;
    const updated = await tx.groupMember.update({
      where: { ...where, status: 'ACTIVE', role: { not: 'OWNER' } },
      data: { [field]: enabled },
    });
    const previous = 'previous' + field[0].toUpperCase() + field.slice(1);
    await tx.groupMemberEvent.create({
      data: {
        groupId,
        memberUserId: targetUserId,
        actorUserId: auth.actorUserId,
        action,
        previousRole: target.role,
        newRole: target.role,
        metadata: { [previous]: target[field], [field]: enabled },
      },
    });
    return field === 'canEditSchedule' ? result : updated;
  });
}
function changeMemberPublishing(groupId, targetUserId, auth, canPublish) {
  return changePermission(groupId, targetUserId, auth, 'canPublish', canPublish, 'PUBLISH_PERMISSION_CHANGED');
}
function changeMemberPrayerPermission(groupId, targetUserId, auth, canCreatePrayer) {
  return changePermission(groupId, targetUserId, auth, 'canCreatePrayer', canCreatePrayer, 'PRAYER_PERMISSION_CHANGED');
}
function changeMemberSettingsPermission(groupId, targetUserId, auth, canManageSettings) {
  return changePermission(
    groupId,
    targetUserId,
    auth,
    'canManageSettings',
    canManageSettings,
    'SETTINGS_PERMISSION_CHANGED',
  );
}
function changeMemberSchedulePermission(groupId, targetUserId, auth, canEditSchedule) {
  return changePermission(
    groupId,
    targetUserId,
    auth,
    'canEditSchedule',
    canEditSchedule,
    'SCHEDULE_PERMISSION_CHANGED',
  );
}
async function changeMemberStatus(groupId, targetUserId, auth, status, reason) {
  const updated = await prisma.$transaction(async (tx) => {
    await lockGroup(tx, groupId);
    const { member: actor } = await requireGroupManager(tx, groupId, auth);
    const target = await tx.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: targetUserId } } });
    if (!target || target.role === 'OWNER' || targetUserId === auth.actorUserId) throw errors.notFound();
    if (actor?.role === 'MODERATOR' && target.role !== 'MEMBER') throw errors.forbidden();
    const actionMap = { BLOCKED: 'BLOCKED', ACTIVE: 'UNBLOCKED', REMOVED: 'REMOVED' };
    if (!actionMap[status]) throw errors.badRequest('STATUS_INVALID', 'Недопустимый статус участника');

    const value = await tx.groupMember.update({
      where: { groupId_userId: { groupId, userId: targetUserId } },
      data: {
        status,
        ...(['BLOCKED', 'REMOVED'].includes(status)
          ? { canPublish: false, canCreatePrayer: false, canManageSettings: false, canEditSchedule: false }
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
    return value;
  });
  return updated;
}

async function transferOwnership(groupId, targetUserId, auth, reason) {
  await prisma.$transaction(async (tx) => {
    await lockGroup(tx, groupId);
    const { member: owner } = await requireGroupManager(tx, groupId, auth, true);
    if (!isOwner(owner) || targetUserId === auth.actorUserId) throw errors.forbidden();
    const group = await tx.group.findUnique({ where: { id: groupId }, select: { churchAccountUserId: true } });
    if (group?.churchAccountUserId) {
      throw errors.conflict(
        'CHURCH_COMMUNITY_OWNERSHIP_FIXED',
        'Владелец сообщества храма меняется только через административное переподключение аккаунта',
      );
    }
    const target = await tx.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: targetUserId } } });
    if (!isActive(target))
      throw errors.unprocessable('TARGET_NOT_ACTIVE_MEMBER', 'Новый владелец должен быть активным участником');

    const changed = await tx.groupMember.updateMany({
      where: { groupId, userId: auth.actorUserId, role: 'OWNER', status: 'ACTIVE' },
      data: {
        role: 'MODERATOR',
        canPublish: false,
        canCreatePrayer: false,
        canManageSettings: false,
        canEditSchedule: false,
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
  });
}

module.exports = {
  leaveGroup,
  changeMemberRole,
  changeMemberPublishing,
  changeMemberPrayerPermission,
  changeMemberSettingsPermission,
  changeMemberSchedulePermission,
  changeMemberStatus,
  transferOwnership,
};
