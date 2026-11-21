const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');
const v = require('../utils/validation');
const { page, result } = require('../utils/pagination');
const { requireConversationMember } = require('./access');
const { groupVisibilityWhere, publicPostWhere } = require('./public-content-policy');
const identityClient = require('../integrations/identity-client');
const eventPublisher = require('../integrations/event-publisher');

const TARGET_COLUMN = {
  GROUP: 'groupId',
  POST: 'postId',
  COMMENT: 'commentId',
  MESSAGE: 'messageId',
  USER: 'reportedUserId',
};
const TARGET_MODEL = { GROUP: 'group', POST: 'post', COMMENT: 'postComment', MESSAGE: 'message' };
const REPORT_STATUSES = ['OPEN', 'IN_REVIEW', 'RESOLVED', 'REJECTED'];

function cursorWhere(cursor) {
  return cursor ? { id: { lt: cursor.id } } : {};
}
function targetIdOf(report) {
  return report[TARGET_COLUMN[report.targetType]];
}

async function assertTargetVisible(targetType, targetId, auth) {
  if (targetType === 'USER') return identityClient.verifyUserAvailability(targetId);
  let target;
  if (targetType === 'GROUP')
    target = await prisma.group.findFirst({
      where: { id: targetId, ...groupVisibilityWhere(auth) },
      select: { id: true },
    });
  if (targetType === 'POST')
    target = await prisma.post.findFirst({ where: { id: targetId, ...publicPostWhere(auth) }, select: { id: true } });
  if (targetType === 'COMMENT')
    target = await prisma.postComment.findFirst({
      where: { id: targetId, status: 'PUBLISHED', deletedAt: null, post: publicPostWhere(auth) },
      select: { id: true },
    });
  if (targetType === 'MESSAGE') {
    target = await prisma.message.findUnique({ where: { id: targetId }, select: { id: true, conversationId: true } });
    if (target) await requireConversationMember(prisma, target.conversationId, auth.actorUserId);
  }
  if (!target) throw errors.notFound();
  return target;
}

async function createReport(auth, body) {
  v.object(body);
  const targetType = v.enumValue(body.targetType, 'targetType', Object.keys(TARGET_COLUMN));
  const targetId = v.id(body.targetId, 'targetId');
  await assertTargetVisible(targetType, targetId, auth);
  const column = TARGET_COLUMN[targetType];
  const open = await prisma.report.findFirst({
    where: { reporterUserId: auth.actorUserId, [column]: targetId, status: { in: ['OPEN', 'IN_REVIEW'] } },
  });
  if (open) throw errors.conflict('REPORT_ALREADY_OPEN', 'На эту цель уже существует открытая жалоба');
  const reasonCode = v.string(body.reasonCode, 'reasonCode', { min: 2, max: 64 });
  if (!/^[a-z][a-z0-9_.-]{1,63}$/.test(reasonCode))
    throw errors.unprocessable('REASON_CODE_INVALID', 'Некорректный код причины');
  return prisma.$transaction(async (tx) => {
    const report = await tx.report.create({
      data: {
        reporterUserId: auth.actorUserId,
        targetType,
        [column]: targetId,
        reasonCode,
        details: v.string(body.details, 'details', { max: 5000, optional: true }),
      },
    });
    await eventPublisher.record(tx, 'community.report.created', {
      reportId: String(report.id),
      targetType,
      targetId: String(targetId),
    });
    return report;
  });
}

async function listMyReports(actorUserId, query) {
  const pagination = page(query);
  const rows = await prisma.report.findMany({
    where: { reporterUserId: actorUserId, ...cursorWhere(pagination.cursor) },
    orderBy: { id: 'desc' },
    take: pagination.take,
  });
  return result(rows, pagination.limit);
}

async function getReport(reportId, auth, admin = false) {
  const report = await prisma.report.findUnique({
    where: { id: reportId },
    include: admin
      ? { events: { orderBy: { id: 'asc' } }, group: true, post: true, comment: true, message: true }
      : undefined,
  });
  if (!report || (!admin && report.reporterUserId !== auth.actorUserId)) throw errors.notFound();
  return report;
}

async function listModerationQueue(query) {
  const pagination = page(query);
  const where = { ...cursorWhere(pagination.cursor) };
  if (query.status) where.status = v.enumValue(query.status, 'status', REPORT_STATUSES);
  if (query.targetType) where.targetType = v.enumValue(query.targetType, 'targetType', Object.keys(TARGET_COLUMN));
  if (query.assignedToUserId) where.assignedToUserId = v.id(query.assignedToUserId, 'assignedToUserId');
  if (query.reasonCode) where.reasonCode = v.string(query.reasonCode, 'reasonCode', { min: 2, max: 64 });
  if (query.from || query.to)
    where.createdAt = {
      ...(query.from ? { gte: v.date(query.from, 'from') } : {}),
      ...(query.to ? { lte: v.date(query.to, 'to') } : {}),
    };
  const rows = await prisma.report.findMany({ where, orderBy: { id: 'desc' }, take: pagination.take });
  return result(rows, pagination.limit);
}

async function assignReport(reportId, auth, assigneeUserId) {
  const report = await prisma.report.findUnique({ where: { id: reportId } });
  if (!report || !['OPEN', 'IN_REVIEW'].includes(report.status)) throw errors.notFound();
  if (assigneeUserId) await identityClient.verifyUserAvailability(assigneeUserId);
  return prisma.report.update({ where: { id: reportId }, data: { assignedToUserId: assigneeUserId } });
}

async function startReportReview(reportId, auth) {
  const report = await prisma.report.findUnique({ where: { id: reportId } });
  if (!report || report.status !== 'OPEN') throw errors.notFound();
  const changed = await prisma.report.updateMany({
    where: { id: reportId, status: 'OPEN' },
    data: { status: 'IN_REVIEW', assignedToUserId: report.assignedToUserId ?? auth.actorUserId },
  });
  if (changed.count !== 1) throw errors.conflict('STATE_CONFLICT');
  return prisma.report.findUnique({ where: { id: reportId } });
}

function moderationData(targetType, action, actorUserId, reason) {
  const now = new Date();
  if (targetType === 'GROUP') {
    const status = {
      SUSPEND: 'SUSPENDED',
      UNSUSPEND: 'ACTIVE',
      ARCHIVE: 'ARCHIVED',
      DELETE: 'DELETED',
      RESTORE: 'ACTIVE',
    }[action];
    return {
      status,
      statusChangedByUserId: actorUserId,
      statusChangedAt: now,
      statusReason: reason,
      archivedAt: status === 'ARCHIVED' ? now : status === 'ACTIVE' ? null : undefined,
      deletedAt: status === 'DELETED' ? now : undefined,
    };
  }
  const status = action === 'HIDE' ? 'HIDDEN' : action === 'DELETE' ? 'DELETED' : 'PUBLISHED';
  return {
    status,
    statusChangedByUserId: actorUserId,
    statusChangedAt: now,
    statusReason: reason,
    deletedAt: status === 'DELETED' ? now : null,
  };
}

async function moderateTarget(targetType, targetId, action, auth, reason, reportId = null, txOverride = null) {
  targetType = v.enumValue(targetType, 'targetType', ['GROUP', 'POST', 'COMMENT', 'MESSAGE']);
  reason = v.reason(reason);
  const model = TARGET_MODEL[targetType];
  const allowedActions =
    targetType === 'GROUP' ? ['SUSPEND', 'UNSUSPEND', 'ARCHIVE', 'DELETE', 'RESTORE'] : ['HIDE', 'RESTORE', 'DELETE'];
  if (!allowedActions.includes(action)) throw errors.unprocessable('ACTION_INVALID', 'Действие неприменимо к цели');
  const run = async (tx) => {
    const target = await tx[model].findUnique({ where: { id: targetId } });
    if (!target) throw errors.notFound();
    await tx[model].update({
      where: { id: targetId },
      data: moderationData(targetType, action, auth.actorUserId, reason),
    });
    await tx.moderationEvent.create({
      data: {
        targetType,
        targetId,
        actorUserId: auth.actorUserId,
        reportId,
        action,
        reason,
        metadata: { previousStatus: target.status },
      },
    });
    await eventPublisher.record(tx, 'community.content.moderated', { targetType, targetId: String(targetId), action });
  };
  if (txOverride) await run(txOverride);
  else await prisma.$transaction(run);
}

async function finishReport(reportId, auth, resolved, body) {
  v.object(body);
  const report = await prisma.report.findUnique({ where: { id: reportId } });
  if (!report || !['OPEN', 'IN_REVIEW'].includes(report.status)) throw errors.notFound();
  const resolutionNote = v.string(body.resolutionNote, 'resolutionNote', { min: 1, max: 5000 });
  await prisma.$transaction(async (tx) => {
    if (resolved && body.action) {
      const action = v.enumValue(body.action, 'action', ['HIDE', 'RESTORE', 'SUSPEND', 'ARCHIVE', 'DELETE']);
      if (report.targetType === 'USER')
        throw errors.unprocessable('ACTION_INVALID', 'Действие над пользователем не поддерживается этим endpoint');
      await moderateTarget(report.targetType, targetIdOf(report), action, auth, resolutionNote, report.id, tx);
    }
    const changed = await tx.report.updateMany({
      where: { id: reportId, status: { in: ['OPEN', 'IN_REVIEW'] } },
      data: {
        status: resolved ? 'RESOLVED' : 'REJECTED',
        reviewedByUserId: auth.actorUserId,
        reviewedAt: new Date(),
        resolutionNote,
      },
    });
    if (changed.count !== 1) throw errors.conflict('STATE_CONFLICT');
    await tx.moderationEvent.create({
      data: {
        targetType: report.targetType,
        targetId: targetIdOf(report),
        actorUserId: auth.actorUserId,
        reportId,
        action: resolved ? 'RESOLVE_REPORT' : 'REJECT_REPORT',
        reason: resolutionNote,
      },
    });
    await eventPublisher.record(tx, resolved ? 'community.report.resolved' : 'community.report.rejected', {
      reportId: String(reportId),
    });
  });
  return prisma.report.findUnique({ where: { id: reportId } });
}

async function listModerationEvents(query) {
  const pagination = page(query);
  const where = { ...cursorWhere(pagination.cursor) };
  if (query.targetType) where.targetType = v.enumValue(query.targetType, 'targetType', Object.keys(TARGET_COLUMN));
  if (query.targetId) where.targetId = v.id(query.targetId, 'targetId');
  if (query.actorUserId) where.actorUserId = v.id(query.actorUserId, 'actorUserId');
  if (query.reportId) where.reportId = v.id(query.reportId, 'reportId');
  if (query.action)
    where.action = v.enumValue(query.action, 'action', [
      'HIDE',
      'RESTORE',
      'SUSPEND',
      'UNSUSPEND',
      'ARCHIVE',
      'DELETE',
      'BLOCK',
      'UNBLOCK',
      'REMOVE_MEMBER',
      'CHANGE_ROLE',
      'RESOLVE_REPORT',
      'REJECT_REPORT',
    ]);
  if (query.from || query.to)
    where.createdAt = {
      ...(query.from ? { gte: v.date(query.from, 'from') } : {}),
      ...(query.to ? { lte: v.date(query.to, 'to') } : {}),
    };
  const rows = await prisma.moderationEvent.findMany({ where, orderBy: { id: 'desc' }, take: pagination.take });
  return result(rows, pagination.limit);
}

async function listAdminPosts(query) {
  const pagination = page(query);
  const status = v.enumValue(query.status ?? 'HIDDEN', 'status', ['HIDDEN', 'DELETED']);
  const rows = await prisma.post.findMany({
    where: { status, ...cursorWhere(pagination.cursor) },
    orderBy: { id: 'desc' },
    take: pagination.take,
    include: { group: { select: { id: true, name: true } } },
  });
  return result(rows, pagination.limit);
}

async function listAdminGroups(query) {
  const pagination = page(query);
  const where = { ...cursorWhere(pagination.cursor) };
  if (query.status) where.status = v.enumValue(query.status, 'status', ['ACTIVE', 'SUSPENDED', 'ARCHIVED', 'DELETED']);
  if (query.q)
    where.OR = [
      { name: { contains: query.q, mode: 'insensitive' } },
      { description: { contains: query.q, mode: 'insensitive' } },
    ];
  const rows = await prisma.group.findMany({
    where,
    orderBy: { id: 'desc' },
    take: pagination.take,
    include: { members: true, _count: { select: { posts: true } } },
  });
  return result(rows, pagination.limit);
}

async function getAdminGroup(groupId) {
  const group = await prisma.group.findUnique({
    where: { id: groupId },
    include: {
      members: true,
      memberEvents: { orderBy: { id: 'desc' }, take: 100 },
      _count: { select: { posts: true, reports: true } },
    },
  });
  if (!group) throw errors.notFound();
  return group;
}

async function moderateMember(groupId, userId, auth, status, action, reason) {
  reason = v.reason(reason);
  await prisma.$transaction(async (tx) => {
    const member = await tx.groupMember.findUnique({ where: { groupId_userId: { groupId, userId } } });
    if (!member || member.role === 'OWNER') throw errors.notFound();
    await tx.groupMember.update({
      where: { groupId_userId: { groupId, userId } },
      data: {
        status,
        statusChangedByUserId: auth.actorUserId,
        statusReason: reason,
        leftAt: status === 'REMOVED' ? new Date() : null,
      },
    });
    await tx.groupMemberEvent.create({
      data: {
        groupId,
        memberUserId: userId,
        actorUserId: auth.actorUserId,
        action: status === 'BLOCKED' ? 'BLOCKED' : 'REMOVED',
        previousStatus: member.status,
        newStatus: status,
        reason,
      },
    });
    await tx.moderationEvent.create({
      data: {
        targetType: 'GROUP',
        targetId: groupId,
        actorUserId: auth.actorUserId,
        action,
        reason,
        metadata: { memberUserId: String(userId), previousStatus: member.status },
      },
    });
  });
}

module.exports = {
  TARGET_COLUMN,
  createReport,
  listMyReports,
  getReport,
  listModerationQueue,
  assignReport,
  startReportReview,
  finishReport,
  listModerationEvents,
  listAdminPosts,
  moderateTarget,
  listAdminGroups,
  getAdminGroup,
  moderateMember,
};
