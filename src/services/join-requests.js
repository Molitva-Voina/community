const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');
const v = require('../utils/validation');
const { page, result, cursorWhere } = require('../utils/pagination');
const { groupContext, isActive, requireGroupManager } = require('./access');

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
  return prisma.$transaction(async (tx) => {
    const changed = await tx.groupJoinRequest.updateMany({
      where: { id: requestId, groupId, userId: actorUserId, status: 'PENDING' },
      data: { status: 'CANCELLED' },
    });
    if (changed.count !== 1) throw errors.conflict('STATE_CONFLICT');
    return tx.groupJoinRequest.findUniqueOrThrow({ where: { id: requestId } });
  });
}

async function reviewJoinRequest(groupId, requestId, auth, approved, reason) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM community.groups WHERE id = ${groupId} FOR UPDATE`;
    await requireGroupManager(tx, groupId, auth);
    const request = await tx.groupJoinRequest.findFirst({ where: { id: requestId, groupId, status: 'PENDING' } });
    if (!request) throw errors.notFound();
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
      if (isActive(existing)) throw errors.conflict('MEMBERSHIP_CONFLICT', 'Пользователь уже состоит в группе');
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
    }
    return reviewed;
  });
}

module.exports = { createJoinRequest, listJoinRequests, listMyJoinRequests, cancelJoinRequest, reviewJoinRequest };
