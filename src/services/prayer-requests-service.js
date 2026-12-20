const { randomUUID } = require('node:crypto');
const prisma = require('../config/prisma');
const v = require('../utils/validation');
const { moderateUserText } = require('../utils/user-text');
const { errors } = require('../errors/app-error');
const { page, result } = require('../utils/pagination');
const { requireGroupVisible, requireGroupMember, isOwner, requirePrayerRequestModerator } = require('./access');
const { loadProfileMap, neutralProfile } = require('./public-content-policy');

const topicManagementPermissions = ['prayer.moderation.manage', 'prayer.requests.manage', 'community.content.moderate'];

function exact(body, allowed) {
  for (const key of Object.keys(body)) if (!allowed.has(key)) v.fail(key, 'Неизвестное поле');
}

function normalizeCreate(body) {
  v.object(body);
  exact(body, new Set(['topicId', 'customText']));
  const topicId = body.topicId == null || body.topicId === '' ? null : v.id(body.topicId, 'topicId');
  const customText =
    body.customText == null || body.customText.trim?.() === ''
      ? null
      : moderateUserText(v.string(body.customText, 'customText', { min: 10, max: 2000 }), 'customText');
  if ((topicId == null) === (customText == null)) {
    v.fail('body', 'Выберите готовую тему или напишите своё прошение');
  }
  return { topicId, customText, status: topicId ? 'OPEN' : 'PENDING' };
}

function topicDto(topic, administrative = false) {
  const dto = {
    id: String(topic.id),
    code: topic.code,
    name: topic.name,
    description: topic.description ?? null,
  };
  if (administrative) {
    dto.isActive = topic.isActive;
    dto.createdAt = topic.createdAt;
    dto.updatedAt = topic.updatedAt;
  }
  return dto;
}

function assertTopicManager(auth) {
  if (
    auth?.accountStatus !== 'ACTIVE' ||
    !topicManagementPermissions.some((permission) => auth.permissions?.has('*') || auth.permissions?.has(permission))
  ) {
    throw errors.forbidden('PRAYER_TOPIC_MANAGEMENT_REQUIRED', 'Недостаточно прав для управления готовыми прошениями');
  }
}

function assertGlobalPrayerModerator(auth) {
  if (
    auth?.accountStatus !== 'ACTIVE' ||
    !topicManagementPermissions.some((permission) => auth.permissions?.has('*') || auth.permissions?.has(permission))
  ) {
    throw errors.forbidden('PRAYER_REQUEST_MODERATION_REQUIRED', 'Недостаточно прав для модерации прошений');
  }
}

function optionalDescription(value) {
  if (value == null || value === '') return null;
  return v.string(value, 'description', { max: 500 });
}

function topicCode(value) {
  if (value == null || value === '') return `moderator-${randomUUID().replaceAll('-', '').slice(0, 20)}`;
  const code = v.string(value, 'code', { min: 2, max: 64 }).toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(code)) {
    v.fail('code', 'Используйте латинские буквы, цифры, дефис или подчёркивание');
  }
  return code;
}

function normalizeTopicCreate(body) {
  v.object(body);
  exact(body, new Set(['code', 'name', 'description']));
  return {
    code: topicCode(body.code),
    name: v.string(body.name, 'name', { min: 2, max: 120 }),
    description: optionalDescription(body.description),
  };
}

function normalizeTopicUpdate(body) {
  v.object(body);
  exact(body, new Set(['name', 'description', 'isActive']));
  const data = {};
  if (body.name !== undefined) data.name = v.string(body.name, 'name', { min: 2, max: 120 });
  if (body.description !== undefined) data.description = optionalDescription(body.description);
  if (body.isActive !== undefined) data.isActive = v.boolean(body.isActive, 'isActive');
  if (!Object.keys(data).length) v.fail('body', 'Укажите хотя бы одно изменяемое поле');
  return data;
}

function publicDto(row) {
  return {
    id: String(row.id),
    group: row.group ? { id: String(row.group.id), name: row.group.name } : { id: String(row.groupId) },
    topic: row.topic ? topicDto(row.topic) : null,
    text: row.customText ?? row.topic?.name ?? '',
    status: row.status,
    createdAt: row.createdAt,
  };
}

function privateDto(row, profiles = new Map()) {
  return {
    ...publicDto(row),
    requester: profiles.get(String(row.requestedByUserId)) ?? neutralProfile(row.requestedByUserId),
    moderationReason: row.moderationReason ?? null,
    moderatedAt: row.moderatedAt ?? null,
    closedAt: row.closedAt ?? null,
  };
}

async function listTopics() {
  const rows = await prisma.prayerRequestTopic.findMany({
    where: { isActive: true, deletedAt: null },
    orderBy: { id: 'asc' },
  });
  return rows.map((row) => topicDto(row));
}

async function listTopicsForManagement(auth) {
  assertTopicManager(auth);
  const rows = await prisma.prayerRequestTopic.findMany({
    where: { deletedAt: null },
    orderBy: { id: 'asc' },
  });
  return rows.map((row) => topicDto(row, true));
}

async function createTopic(auth, body) {
  assertTopicManager(auth);
  const input = normalizeTopicCreate(body);
  const existing = await prisma.prayerRequestTopic.findUnique({ where: { code: input.code }, select: { id: true } });
  if (existing) throw errors.conflict('PRAYER_TOPIC_CODE_EXISTS', 'Тема прошения с таким кодом уже существует');
  const row = await prisma.prayerRequestTopic.create({ data: input });
  return topicDto(row, true);
}

async function updateTopic(topicId, auth, body) {
  assertTopicManager(auth);
  const current = await prisma.prayerRequestTopic.findFirst({
    where: { id: topicId, deletedAt: null },
    select: { id: true },
  });
  if (!current) throw errors.notFound('PRAYER_TOPIC_NOT_FOUND', 'Тема прошения не найдена');
  const row = await prisma.prayerRequestTopic.update({ where: { id: topicId }, data: normalizeTopicUpdate(body) });
  return topicDto(row, true);
}

async function deleteTopic(topicId, auth) {
  assertTopicManager(auth);
  const current = await prisma.prayerRequestTopic.findFirst({
    where: { id: topicId, deletedAt: null },
    select: { id: true },
  });
  if (!current) throw errors.notFound('PRAYER_TOPIC_NOT_FOUND', 'Тема прошения не найдена');
  await prisma.prayerRequestTopic.update({
    where: { id: topicId },
    data: { isActive: false, deletedAt: new Date() },
  });
  return { id: String(topicId), removedFromPool: true };
}

async function create(groupId, auth, body) {
  const input = normalizeCreate(body);
  await requireGroupVisible(prisma, groupId, auth);
  let topic = null;
  if (input.topicId) {
    topic = await prisma.prayerRequestTopic.findFirst({
      where: { id: input.topicId, isActive: true, deletedAt: null },
    });
    if (!topic) throw errors.unprocessable('PRAYER_TOPIC_INVALID', 'Выбранная тема прошения недоступна');
  }
  return prisma.$transaction(async (tx) => {
    const row = await tx.prayerRequest.create({
      data: {
        groupId,
        requestedByUserId: auth.actorUserId,
        topicId: input.topicId,
        customText: input.customText,
        status: input.status,
      },
      include: { topic: true, group: { select: { id: true, name: true } } },
    });
    return privateDto(row, new Map([[String(auth.actorUserId), neutralProfile(auth.actorUserId)]]));
  });
}

async function listOpen(groupId, auth, query) {
  await requireGroupVisible(prisma, groupId, auth);
  const paging = page(query);
  const rows = await prisma.prayerRequest.findMany({
    where: { groupId, status: 'OPEN' },
    include: { topic: true, group: { select: { id: true, name: true } } },
    orderBy: { id: 'desc' },
    take: paging.take,
    ...(paging.cursor ? { cursor: { id: paging.cursor.id }, skip: 1 } : {}),
  });
  const paged = result(rows, paging.limit);
  return { ...paged, items: paged.items.map(publicDto) };
}

async function listMine(auth, query) {
  const paging = page(query);
  const rows = await prisma.prayerRequest.findMany({
    where: { requestedByUserId: auth.actorUserId },
    include: { topic: true, group: { select: { id: true, name: true } } },
    orderBy: { id: 'desc' },
    take: paging.take,
    ...(paging.cursor ? { cursor: { id: paging.cursor.id }, skip: 1 } : {}),
  });
  const paged = result(rows, paging.limit);
  return { ...paged, items: paged.items.map((row) => privateDto(row)) };
}

async function listModeration(groupId, auth, query) {
  await requirePrayerRequestModerator(prisma, groupId, auth);
  const paging = page(query);
  const rows = await prisma.prayerRequest.findMany({
    where: { groupId, status: 'PENDING' },
    include: { topic: true, group: { select: { id: true, name: true } } },
    orderBy: { id: 'asc' },
    take: paging.take,
    ...(paging.cursor ? { cursor: { id: paging.cursor.id }, skip: 1 } : {}),
  });
  const profiles = await loadProfileMap(rows.map((row) => row.requestedByUserId));
  const paged = result(rows, paging.limit);
  return { ...paged, items: paged.items.map((row) => privateDto(row, profiles)) };
}

async function listGlobalModeration(auth, query) {
  assertGlobalPrayerModerator(auth);
  const paging = page(query);
  const rows = await prisma.prayerRequest.findMany({
    where: { status: 'PENDING' },
    include: { topic: true, group: { select: { id: true, name: true } } },
    orderBy: { id: 'asc' },
    take: paging.take,
    ...(paging.cursor ? { cursor: { id: paging.cursor.id }, skip: 1 } : {}),
  });
  const profiles = await loadProfileMap(rows.map((row) => row.requestedByUserId));
  const paged = result(rows, paging.limit);
  return { ...paged, items: paged.items.map((row) => privateDto(row, profiles)) };
}

async function review(groupId, requestId, auth, approved, rawReason) {
  await requirePrayerRequestModerator(prisma, groupId, auth);
  const reason = rawReason == null || rawReason === '' ? null : v.string(rawReason, 'reason', { min: 1, max: 1000 });
  if (!approved && !reason) v.fail('reason', 'Укажите причину отклонения');

  return prisma.$transaction(async (tx) => {
    const current = await tx.prayerRequest.findFirst({ where: { id: requestId, groupId } });
    if (!current) throw errors.notFound();
    const changed = await tx.prayerRequest.updateMany({
      where: { id: requestId, groupId, status: 'PENDING' },
      data: {
        status: approved ? 'OPEN' : 'REJECTED',
        moderatedByUserId: auth.actorUserId,
        moderatedAt: new Date(),
        moderationReason: reason,
      },
    });
    if (changed.count !== 1) throw errors.conflict('PRAYER_REQUEST_ALREADY_REVIEWED', 'Прошение уже промодерировано');
    const row = await tx.prayerRequest.findUniqueOrThrow({
      where: { id: requestId },
      include: { topic: true, group: { select: { id: true, name: true } } },
    });
    await tx.moderationEvent.create({
      data: {
        targetType: 'GROUP',
        targetId: groupId,
        actorUserId: auth.actorUserId,
        action: approved ? 'APPROVE_PRAYER_REQUEST' : 'REJECT_PRAYER_REQUEST',
        reason,
        metadata: { prayerRequestId: String(requestId), kind: 'prayer_request' },
      },
    });
    return privateDto(row);
  });
}

async function close(groupId, requestId, auth) {
  const row = await prisma.prayerRequest.findFirst({ where: { id: requestId, groupId } });
  if (!row) throw errors.notFound();
  if (row.requestedByUserId !== auth.actorUserId) {
    await requirePrayerRequestModerator(prisma, groupId, auth);
  }
  return prisma.$transaction(async (tx) => {
    const changed = await tx.prayerRequest.updateMany({
      where: { id: requestId, groupId, status: 'OPEN' },
      data: { status: 'CLOSED', closedAt: new Date() },
    });
    if (changed.count !== 1) throw errors.conflict('PRAYER_REQUEST_NOT_OPEN', 'Закрыть можно только открытое прошение');
    return privateDto(
      await tx.prayerRequest.findUniqueOrThrow({
        where: { id: requestId },
        include: { topic: true, group: { select: { id: true, name: true } } },
      }),
    );
  });
}


async function fulfill(groupId, requestId, auth) {
  return prisma.$transaction(async (tx) => {
    // Serialize with changes of owner, delegation, or membership.
    await tx.$queryRaw`SELECT id FROM community.groups WHERE id = ${groupId} FOR SHARE`;
    await tx.$queryRaw`SELECT user_id FROM community.group_members
      WHERE group_id = ${groupId} AND user_id = ${auth.actorUserId} FOR SHARE`;
    const { group, member } = await requireGroupMember(tx, groupId, auth);
    if (group.deletedAt || (!isOwner(member) && !member.canFulfillPrayerRequests)) throw errors.notFound();
    const closedAt = new Date();
    const changed = await tx.prayerRequest.updateMany({
      where: { id: requestId, groupId, status: 'OPEN' },
      data: { status: 'FULFILLED', fulfilledByUserId: auth.actorUserId, closedAt },
    });
    if (!changed.count) {
      const row = await tx.prayerRequest.findFirst({ where: { id: requestId, groupId }, select: { id: true } });
      if (!row) throw errors.notFound();
      throw errors.conflict('PRAYER_REQUEST_NOT_OPEN', 'Прошение уже обработано или ещё не опубликовано');
    }
    const request = await tx.prayerRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: { requestedByUserId: true, topic: { select: { name: true } } },
    });
    await tx.prayerFulfillmentNotice.create({
      data: {
        requestId,
        recipientUserId: request.requestedByUserId,
        groupName: group.name,
        topicName: request.topic?.name ?? 'Личное прошение',
      },
    });
    return { id: String(requestId), status: 'FULFILLED', closedAt };
  });
}

function pendingFulfillments() {
  return prisma.prayerFulfillmentNotice.findMany({ orderBy: { requestId: 'asc' }, take: 50 });
}

function acknowledgeFulfillments(body) {
  v.object(body);
  exact(body, new Set(['requestIds']));
  const ids = body.requestIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > 50) v.fail('requestIds', 'Укажите от 1 до 50 прошений');
  const requestIds = ids.map((id) => v.id(id, 'requestIds'));
  return prisma.prayerFulfillmentNotice.deleteMany({ where: { requestId: { in: requestIds } } });
}

module.exports = {
  fulfill,
  pendingFulfillments,
  acknowledgeFulfillments,
  listTopics,
  listTopicsForManagement,
  createTopic,
  updateTopic,
  deleteTopic,
  create,
  listOpen,
  listMine,
  listModeration,
  listGlobalModeration,
  review,
  close,
  normalizeCreate,
  normalizeTopicCreate,
  normalizeTopicUpdate,
  assertTopicManager,
  assertGlobalPrayerModerator,
};
