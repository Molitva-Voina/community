const prisma = require('../config/prisma');
const v = require('../utils/validation');
const { errors } = require('../errors/app-error');
const { page, result } = require('../utils/pagination');
const { requireGroupVisible, requirePrayerRequestModerator } = require('./access');
const { loadProfileMap, neutralProfile } = require('./public-content-policy');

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
      : v.string(body.customText, 'customText', { min: 10, max: 2000 });
  if ((topicId == null) === (customText == null)) {
    v.fail('body', 'Выберите готовую тему или напишите своё прошение');
  }
  return { topicId, customText, status: topicId ? 'OPEN' : 'PENDING' };
}

function topicDto(topic) {
  return {
    id: String(topic.id),
    code: topic.code,
    name: topic.name,
    description: topic.description ?? null,
  };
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
    where: { isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  });
  return rows.map(topicDto);
}

async function create(groupId, auth, body) {
  const input = normalizeCreate(body);
  await requireGroupVisible(prisma, groupId, auth);
  let topic = null;
  if (input.topicId) {
    topic = await prisma.prayerRequestTopic.findFirst({ where: { id: input.topicId, isActive: true } });
    if (!topic) throw errors.unprocessable('PRAYER_TOPIC_INVALID', 'Выбранная тема прошения недоступна');
  }
  const row = await prisma.prayerRequest.create({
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

async function review(groupId, requestId, auth, approved, rawReason) {
  await requirePrayerRequestModerator(prisma, groupId, auth);
  const reason = rawReason == null || rawReason === '' ? null : v.string(rawReason, 'reason', { min: 1, max: 1000 });
  if (!approved && !reason) v.fail('reason', 'Укажите причину отклонения');

  return prisma.$transaction(async (tx) => {
    const current = await tx.prayerRequest.findFirst({ where: { id: requestId, groupId } });
    if (!current) throw errors.notFound();
    if (current.status !== 'PENDING') {
      throw errors.conflict('PRAYER_REQUEST_ALREADY_REVIEWED', 'Прошение уже промодерировано');
    }
    const row = await tx.prayerRequest.update({
      where: { id: requestId },
      data: {
        status: approved ? 'OPEN' : 'REJECTED',
        moderatedByUserId: auth.actorUserId,
        moderatedAt: new Date(),
        moderationReason: reason,
      },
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
  if (row.status !== 'OPEN') throw errors.conflict('PRAYER_REQUEST_NOT_OPEN', 'Закрыть можно только открытое прошение');
  const updated = await prisma.prayerRequest.update({
    where: { id: requestId },
    data: { status: 'CLOSED', closedAt: new Date() },
    include: { topic: true, group: { select: { id: true, name: true } } },
  });
  return privateDto(updated);
}

module.exports = { listTopics, create, listOpen, listMine, listModeration, review, close, normalizeCreate };
