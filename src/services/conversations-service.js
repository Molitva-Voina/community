const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');
const v = require('../utils/validation');
const { moderateUserText } = require('../utils/user-text');
const { page, result, encodeCursor } = require('../utils/pagination');
const { requireConversationMember } = require('./access');
const { hasPermission } = require('../middleware/auth');
const identityClient = require('../integrations/identity-client');
const attachmentsService = require('./attachments-service');
const { canonicalUserPair, supportTransitions, canTransitionSupport } = require('../domain/rules');
const profileCache = require('../integrations/profile-cache');

const SUPPORT_TRANSITIONS = supportTransitions;

async function withMemberProfiles(conversations) {
  const rows = Array.isArray(conversations) ? conversations : [conversations];
  const userIds = rows.flatMap((conversation) => conversation?.members?.map((member) => member.userId) ?? []);
  const profiles = new Map((await profileCache.getMany(userIds)).map((profile) => [String(profile.id), profile]));
  const hydrate = (conversation) =>
    conversation
      ? {
          ...conversation,
          members: conversation.members?.map((member) => ({
            ...member,
            user: profiles.get(String(member.userId)) ?? {
              id: String(member.userId),
              displayName: 'Пользователь',
              avatarUrl: null,
            },
          })),
        }
      : conversation;
  return Array.isArray(conversations) ? conversations.map(hydrate) : hydrate(conversations);
}

function cursorWhere(cursor) {
  return cursor ? { id: { lt: cursor.id } } : {};
}

async function listUserConversations(actorUserId, query, type) {
  const pagination = page(query);
  const { cursor, take, limit } = pagination;
  if (cursor && !Number.isFinite(cursor.at?.getTime()))
    throw errors.badRequest('CURSOR_INVALID', 'Некорректный cursor');
  // Match JS Date precision even for rows created by PostgreSQL with microseconds.
  const keys = await prisma.$queryRaw`
    SELECT c.id, date_trunc('milliseconds', c.updated_at) AS at
    FROM community.conversation_members m JOIN community.conversations c ON c.id=m.conversation_id
    WHERE m.user_id=${actorUserId} AND m.left_at IS NULL
      AND (${type ?? null}::text IS NULL OR upper(c.conversation_type::text)=${type ?? null})
      AND (${cursor?.at ?? null}::timestamptz IS NULL OR
        (date_trunc('milliseconds',c.updated_at),c.id) < (${cursor?.at ?? null}::timestamptz,${cursor?.id ?? null}::bigint))
    ORDER BY at DESC,c.id DESC LIMIT ${take}`;
  const rows = await prisma.conversation.findMany({
    where: {
      id: { in: keys.slice(0, limit).map((row) => row.id) },
      members: { some: { userId: actorUserId, leftAt: null } },
    },
    include: {
      members: true,
      directPair: true,
      messages: { where: { status: 'PUBLISHED' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 },
    },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ordered = keys.map((row) => byId.get(row.id)).filter(Boolean);
  return {
    items: await withMemberProfiles(ordered),
    nextCursor: keys.length > limit ? encodeCursor({ id: keys[limit - 1].id, updatedAt: keys[limit - 1].at }) : null,
  };
}

async function getConversation(conversationId, actorUserId, type) {
  const member = await requireConversationMember(prisma, conversationId, actorUserId);
  if (type && member.conversation.conversationType !== type) throw errors.notFound();
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: { members: true, directPair: true, statusEvents: { orderBy: { id: 'desc' }, take: 50 } },
  });
  return withMemberProfiles(conversation);
}

async function getOrCreateDirectConversation(actorUserId, otherUserId) {
  const pair = canonicalUserPair(actorUserId, otherUserId);
  if (!pair) throw errors.unprocessable('SELF_CONVERSATION_FORBIDDEN', 'Нельзя создать диалог с самим собой');
  const { userLowId, userHighId } = pair;
  const existing = await prisma.directConversationPair.findUnique({
    where: { userLowId_userHighId: { userLowId, userHighId } },
    include: { conversation: { include: { members: true } } },
  });
  if (existing) return { conversation: existing.conversation, created: false };
  await identityClient.verifyUserAvailability(otherUserId);
  try {
    const conversation = await prisma.$transaction(async (tx) => {
      const created = await tx.conversation.create({
        data: { conversationType: 'DIRECT', createdByUserId: actorUserId },
      });
      await tx.directConversationPair.create({ data: { conversationId: created.id, userLowId, userHighId } });
      await tx.conversationMember.createMany({
        data: [
          { conversationId: created.id, userId: actorUserId },
          { conversationId: created.id, userId: otherUserId },
        ],
      });
      return tx.conversation.findUnique({ where: { id: created.id }, include: { members: true, directPair: true } });
    });
    return { conversation, created: true };
  } catch (error) {
    if (error.code !== 'P2002') throw error;
    const raced = await prisma.directConversationPair.findUnique({
      where: { userLowId_userHighId: { userLowId, userHighId } },
      include: { conversation: { include: { members: true } } },
    });
    if (!raced) throw errors.conflict('STATE_CONFLICT');
    return { conversation: raced.conversation, created: false };
  }
}

async function listMessages(conversationId, actorUserId, query, type) {
  const member = await requireConversationMember(prisma, conversationId, actorUserId);
  if (type && member.conversation.conversationType !== type) throw errors.notFound();
  const pagination = page(query);
  const after = query.after ? v.id(query.after, 'after') : null;
  const rows = await prisma.message.findMany({
    where: { conversationId, ...(after ? { id: { gt: after } } : cursorWhere(pagination.cursor)) },
    orderBy: after ? { id: 'asc' } : { id: 'desc' },
    take: pagination.take,
    include: { attachments: true },
  });
  return result(rows, pagination.limit);
}

async function sendMessage(conversationId, auth, body, options = {}) {
  v.object(body);
  const member = options.agent
    ? await prisma.conversation.findUnique({ where: { id: conversationId } })
    : (await requireConversationMember(prisma, conversationId, auth.actorUserId)).conversation;
  if (!member || (options.type && member.conversationType !== options.type) || member.status === 'CLOSED')
    throw errors.notFound();
  const text = moderateUserText(v.string(body.body, 'body', { min: 1, max: 10000 }), 'body');
  const message = await prisma.$transaction(async (tx) => {
    if (options.agent) {
      await tx.conversationMember.upsert({
        where: { conversationId_userId: { conversationId, userId: auth.actorUserId } },
        create: { conversationId, userId: auth.actorUserId, role: 'SUPPORT_AGENT' },
        update: { role: 'SUPPORT_AGENT', leftAt: null },
      });
    }
    const created = await tx.message.create({ data: { conversationId, senderUserId: auth.actorUserId, body: text } });
    await tx.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
    return created;
  });
  return message;
}

async function editMessage(messageId, auth, body) {
  v.object(body);
  const message = await prisma.message.findUnique({ where: { id: messageId } });
  if (!message || message.senderUserId !== auth.actorUserId || message.status !== 'PUBLISHED') throw errors.notFound();
  await requireConversationMember(prisma, message.conversationId, auth.actorUserId);
  return prisma.message.update({
    where: { id: messageId },
    data: { body: moderateUserText(v.string(body.body, 'body', { min: 1, max: 10000 }), 'body'), editedAt: new Date() },
  });
}

async function changeMessageStatus(messageId, auth, status, reason) {
  const message = await prisma.message.findUnique({ where: { id: messageId } });
  if (!message) throw errors.notFound();
  const elevated = hasPermission(auth, 'community.messages.moderate');
  if (status === 'DELETED' && message.senderUserId !== auth.actorUserId && !elevated) throw errors.notFound();
  if (status === 'PUBLISHED' && !elevated) throw errors.notFound();
  if (!elevated) await requireConversationMember(prisma, message.conversationId, auth.actorUserId);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const updated = await tx.message.update({
      where: { id: messageId },
      data: {
        status,
        statusChangedByUserId: auth.actorUserId,
        statusChangedAt: now,
        statusReason: reason,
        deletedAt: status === 'DELETED' ? now : null,
      },
    });
    if (status === 'DELETED') {
      await attachmentsService.markResourceObjectsForCleanup(tx, 'MESSAGE', messageId, 'message_deleted');
    }
    if (status === 'PUBLISHED') await attachmentsService.restoreResourceObjects(tx, 'MESSAGE', messageId);
    return updated;
  });
}

async function markConversationRead(conversationId, actorUserId) {
  await requireConversationMember(prisma, conversationId, actorUserId);
  return prisma.$transaction(async (tx) => {
    const member = await tx.conversationMember.update({
      where: { conversationId_userId: { conversationId, userId: actorUserId } },
      data: { lastReadAt: new Date() },
    });
    return member;
  });
}

async function muteConversation(conversationId, actorUserId, mutedUntil) {
  await requireConversationMember(prisma, conversationId, actorUserId);
  return prisma.conversationMember.update({
    where: { conversationId_userId: { conversationId, userId: actorUserId } },
    data: { mutedUntil },
  });
}

async function createSupportConversation(auth, body) {
  v.object(body);
  const title = moderateUserText(v.string(body.title, 'title', { min: 1, max: 200 }), 'title');
  const initialBody = moderateUserText(v.string(body.body, 'body', { min: 1, max: 10000 }), 'body');
  const conversation = await prisma.$transaction(async (tx) => {
    const created = await tx.conversation.create({
      data: { conversationType: 'SUPPORT', createdByUserId: auth.actorUserId, title },
    });
    await tx.conversationMember.create({ data: { conversationId: created.id, userId: auth.actorUserId } });
    await tx.message.create({
      data: { conversationId: created.id, senderUserId: auth.actorUserId, body: initialBody },
    });
    await tx.conversationStatusEvent.create({
      data: { conversationId: created.id, actorUserId: auth.actorUserId, newStatus: 'OPEN', reason: 'created' },
    });
    return created;
  });
  return conversation;
}

async function userTransitionSupport(conversationId, auth, reopen, reason) {
  const member = await requireConversationMember(prisma, conversationId, auth.actorUserId);
  const conversation = member.conversation;
  if (conversation.conversationType !== 'SUPPORT' || conversation.createdByUserId !== auth.actorUserId)
    throw errors.notFound();
  const next = reopen ? 'OPEN' : 'CLOSED';
  if (reopen ? conversation.status !== 'CLOSED' : conversation.status === 'CLOSED')
    throw errors.conflict('STATE_CONFLICT');
  return applySupportTransition(
    conversation,
    auth.actorUserId,
    next,
    reason ?? (reopen ? 'user_reopened' : 'user_closed'),
  );
}

async function applySupportTransition(conversation, actorUserId, nextStatus, reason) {
  if (!canTransitionSupport(conversation.status, nextStatus))
    throw errors.conflict('STATE_CONFLICT', 'Недопустимый переход статуса обращения');
  if (conversation.status === 'CLOSED' && nextStatus === 'OPEN' && !reason)
    throw errors.unprocessable('REASON_REQUIRED', 'Для переоткрытия требуется причина');
  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    const changed = await tx.conversation.updateMany({
      where: { id: conversation.id, status: conversation.status },
      data: {
        status: nextStatus,
        closedAt: nextStatus === 'CLOSED' ? now : null,
        closedByUserId: nextStatus === 'CLOSED' ? actorUserId : null,
        closeReason: nextStatus === 'CLOSED' ? reason : null,
      },
    });
    if (changed.count !== 1) throw errors.conflict('STATE_CONFLICT');
    const value = await tx.conversation.findUnique({ where: { id: conversation.id } });
    await tx.conversationStatusEvent.create({
      data: {
        conversationId: conversation.id,
        actorUserId,
        previousStatus: conversation.status,
        newStatus: nextStatus,
        previousAssigneeId: conversation.assignedToUserId,
        newAssigneeId: conversation.assignedToUserId,
        reason,
      },
    });
    return value;
  });
  return updated;
}

async function listSupportQueue(query) {
  const pagination = page(query);
  const where = { conversationType: 'SUPPORT', ...cursorWhere(pagination.cursor) };
  if (query.status) where.status = v.enumValue(query.status, 'status', Object.keys(SUPPORT_TRANSITIONS));
  if (query.assignedToUserId) where.assignedToUserId = v.id(query.assignedToUserId, 'assignedToUserId');
  if (query.userId) where.createdByUserId = v.id(query.userId, 'userId');
  if (query.q) where.title = { contains: v.string(query.q, 'q', { min: 1, max: 200 }), mode: 'insensitive' };
  if (query.from || query.to)
    where.createdAt = {
      ...(query.from ? { gte: v.date(query.from, 'from') } : {}),
      ...(query.to ? { lte: v.date(query.to, 'to') } : {}),
    };
  const rows = await prisma.conversation.findMany({
    where,
    orderBy: { id: 'desc' },
    take: pagination.take,
    include: { members: true, messages: { orderBy: { id: 'desc' }, take: 1 } },
  });
  return result(await withMemberProfiles(rows), pagination.limit);
}

async function getSupportForAdmin(conversationId) {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, conversationType: 'SUPPORT' },
    include: {
      members: true,
      messages: { orderBy: { id: 'asc' }, include: { attachments: true } },
      statusEvents: { orderBy: { id: 'asc' } },
    },
  });
  if (!conversation) throw errors.notFound();
  return withMemberProfiles(conversation);
}

async function assignSupportConversation(conversationId, auth, assigneeUserId) {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, conversationType: 'SUPPORT' },
  });
  if (!conversation) throw errors.notFound();
  await identityClient.verifyUserAvailability(assigneeUserId);
  const updated = await prisma.$transaction(async (tx) => {
    const value = await tx.conversation.update({
      where: { id: conversationId },
      data: { assignedToUserId: assigneeUserId },
    });
    await tx.conversationMember.upsert({
      where: { conversationId_userId: { conversationId, userId: assigneeUserId } },
      create: { conversationId, userId: assigneeUserId, role: 'SUPPORT_AGENT' },
      update: { role: 'SUPPORT_AGENT', leftAt: null },
    });
    await tx.conversationStatusEvent.create({
      data: {
        conversationId,
        actorUserId: auth.actorUserId,
        previousStatus: conversation.status,
        newStatus: conversation.status,
        previousAssigneeId: conversation.assignedToUserId,
        newAssigneeId: assigneeUserId,
        reason: 'assigned',
      },
    });
    return value;
  });
  return updated;
}

async function transitionSupportConversation(conversationId, auth, nextStatus, reason) {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, conversationType: 'SUPPORT' },
  });
  if (!conversation) throw errors.notFound();
  return applySupportTransition(conversation, auth.actorUserId, nextStatus, reason);
}

module.exports = {
  SUPPORT_TRANSITIONS,
  listUserConversations,
  getConversation,
  getOrCreateDirectConversation,
  listMessages,
  sendMessage,
  editMessage,
  changeMessageStatus,
  markConversationRead,
  muteConversation,
  createSupportConversation,
  userTransitionSupport,
  listSupportQueue,
  getSupportForAdmin,
  assignSupportConversation,
  transitionSupportConversation,
};
