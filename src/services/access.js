const { errors } = require('../errors/app-error');
const { hasPermission } = require('../middleware/auth');

async function groupContext(db, groupId, actorUserId) {
  const [group, member] = await Promise.all([
    db.group.findUnique({ where: { id: groupId } }),
    actorUserId ? db.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: actorUserId } } }) : null,
  ]);
  return { group, member };
}

function isActive(member) {
  return member?.status === 'ACTIVE';
}
function isOwner(member) {
  return isActive(member) && member.role === 'OWNER';
}
function isManager(member) {
  return isActive(member) && ['OWNER', 'MODERATOR'].includes(member.role);
}
function canPublish(member) {
  return isActive(member) && (member.role === 'OWNER' || member.canPublish === true);
}
function canManageSettings(member) {
  return isActive(member) && (member.role === 'OWNER' || member.canManageSettings === true);
}

async function requireGroupVisible(db, groupId, auth) {
  const activeAuth = auth?.accountStatus === 'ACTIVE' ? auth : null;
  const context = await groupContext(db, groupId, activeAuth?.actorUserId);
  const elevated = hasPermission(auth, 'community.groups.read');
  if (
    !context.group ||
    context.group.deletedAt ||
    (!elevated && context.group.status !== 'ACTIVE' && !isOwner(context.member)) ||
    (!elevated && context.group.groupType !== 'PUBLIC' && !isActive(context.member))
  ) {
    throw errors.notFound();
  }
  return context;
}

async function requireGroupMember(db, groupId, auth) {
  const context = await groupContext(db, groupId, auth.actorUserId);
  if (!context.group || context.group.status !== 'ACTIVE' || !isActive(context.member)) throw errors.notFound();
  return context;
}

async function requireGroupPublisher(db, groupId, auth) {
  const context = await groupContext(db, groupId, auth.actorUserId);
  if (!context.group || context.group.status !== 'ACTIVE') throw errors.notFound();
  if (!canPublish(context.member)) {
    throw errors.forbidden(
      'PUBLISHING_PERMISSION_REQUIRED',
      'Публиковать записи может только владелец или участник с правом публикации',
    );
  }
  return context;
}

async function requireGroupManager(db, groupId, auth, ownerOnly = false) {
  const context = await groupContext(db, groupId, auth.actorUserId);
  const allowed = ownerOnly ? isOwner(context.member) : isManager(context.member);
  const elevated =
    hasPermission(auth, 'community.members.moderate') || hasPermission(auth, 'community.groups.moderate');
  if (!context.group || (!allowed && !elevated)) throw errors.notFound();
  return context;
}

async function requireGroupOwner(db, groupId, auth) {
  const context = await groupContext(db, groupId, auth.actorUserId);
  if (!context.group || !isOwner(context.member)) throw errors.notFound();
  return context;
}

async function requireGroupSettingsManager(db, groupId, auth) {
  const context = await groupContext(db, groupId, auth.actorUserId);
  if (!context.group || context.group.status !== 'ACTIVE' || !canManageSettings(context.member)) {
    throw errors.notFound();
  }
  return context;
}

async function requireGroupScheduleEditor(db, groupId, auth) {
  const context = await requireGroupMember(db, groupId, auth);
  if (!isOwner(context.member) && !context.member.canEditSchedule) throw errors.notFound();
  return context;
}

async function requirePrayerRequestModerator(db, groupId, auth) {
  const context = await groupContext(db, groupId, auth.actorUserId);
  const elevated =
    hasPermission(auth, 'community.content.moderate') ||
    hasPermission(auth, 'prayer.moderation.manage') ||
    hasPermission(auth, 'prayer.requests.manage');
  if (!context.group || context.group.status !== 'ACTIVE' || (!canManageSettings(context.member) && !elevated)) {
    throw errors.notFound();
  }
  return context;
}

async function requireConversationMember(db, conversationId, actorUserId) {
  const member = await db.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId, userId: actorUserId } },
    include: { conversation: true },
  });
  if (!member || member.leftAt) throw errors.notFound();
  return member;
}

module.exports = {
  groupContext,
  isActive,
  isOwner,
  isManager,
  canPublish,
  canManageSettings,
  requireGroupVisible,
  requireGroupMember,
  requireGroupPublisher,
  requireGroupManager,
  requireGroupOwner,
  requireGroupSettingsManager,
  requireGroupScheduleEditor,
  requirePrayerRequestModerator,
  requireConversationMember,
};
