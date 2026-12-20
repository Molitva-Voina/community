const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');
const { features } = require('../config/settings');
const v = require('../utils/validation');
const { requireGroupOwner } = require('./access');

const permissionFields = {
  canPublish: true,
  canCreatePrayer: true,
  canEditSchedule: true,
  canManageSettings: true,
  canFulfillPrayerRequests: true,
};

function permissionChanges(input) {
  v.object(input);
  const fields = Object.keys(input);
  if (!fields.length) v.fail('body', 'Выберите хотя бы одно право');
  for (const key of fields) {
    if (!Object.hasOwn(permissionFields, key)) v.fail(key, 'Неизвестное право');
    if (key === 'canEditSchedule' && !features.automaticPrayerSchedules) throw errors.notFound();
    if (key === 'canFulfillPrayerRequests' && !features.prayerRequests) throw errors.notFound();
    v.boolean(input[key], key);
  }
  return input;
}

async function changePermissions(groupId, userId, auth, body) {
  const changes = permissionChanges(body);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM community.groups WHERE id = ${groupId} FOR UPDATE`;
    const { group } = await requireGroupOwner(tx, groupId, auth);
    if (group.status !== 'ACTIVE' || group.deletedAt || userId === auth.actorUserId) throw errors.notFound();
    await tx.$queryRaw`SELECT user_id FROM community.group_members
      WHERE group_id = ${groupId} AND user_id = ${userId} FOR UPDATE`;
    const where = { groupId_userId: { groupId, userId } };
    const target = await tx.groupMember.findUnique({ where });
    if (!target || target.status !== 'ACTIVE' || target.role === 'OWNER') throw errors.notFound();
    const previous = {};
    const changed = {};
    for (const [field, enabled] of Object.entries(changes)) {
      if (target[field] === enabled) continue;
      previous[field] = target[field];
      changed[field] = enabled;
    }
    if (!Object.keys(changed).length) return tx.groupMember.findUniqueOrThrow({ where, select: permissionFields });
    const updated = await tx.groupMember.update({ where, data: changed, select: permissionFields });
    await tx.groupMemberEvent.create({
      data: {
        groupId,
        memberUserId: userId,
        actorUserId: auth.actorUserId,
        action: 'PERMISSIONS_CHANGED',
        metadata: { previous, changed },
      },
    });
    return updated;
  });
}

module.exports = { changePermissions, permissionChanges };
