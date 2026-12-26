const prisma = require('../config/prisma');
const v = require('../utils/validation');
const { moderateUserText } = require('../utils/user-text');
const { errors } = require('../errors/app-error');
const { page, result } = require('../utils/pagination');
const identityClient = require('../integrations/identity-client');
const { loadProfileMap, neutralProfile } = require('./public-content-policy');

const { groupTags: catalogTags, tagFilter } = require('./catalog-tags');

const trustedAccountKinds = new Set(['CLERGY', 'CHURCH']);

function isTrustedAuthor(author) {
  return trustedAccountKinds.has(author?.accountKind) && author?.reviewStatus === 'APPROVED';
}

function exact(body, allowed) {
  for (const key of Object.keys(body)) if (!allowed.has(key)) v.fail(key, 'Неизвестное поле');
}

function normalizeCreate(body) {
  v.object(body);
  exact(body, new Set(['title', 'body', 'tagIds']));
  return {
    title: moderateUserText(v.string(body.title, 'title', { min: 5, max: 180 }), 'title'),
    body: moderateUserText(v.string(body.body, 'body', { min: 30, max: 10000 }), 'body'),
  };
}

function normalizeImport(body) {
  v.object(body);
  exact(body, new Set(['sourceFilename', 'items', 'tagIds']));
  const sourceFilename =
    body.sourceFilename == null ? null : v.string(body.sourceFilename, 'sourceFilename', { min: 1, max: 255 });
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 500) {
    v.fail('items', 'Ожидается от 1 до 500 чудотворений');
  }
  const items = body.items.map((raw, index) => {
    v.object(raw, `items[${index}]`);
    exact(raw, new Set(['title', 'body']));
    return {
      title: v.string(raw.title, `items[${index}].title`, { min: 5, max: 180 }),
      body: v.string(raw.body, `items[${index}].body`, { min: 30, max: 50000 }),
    };
  });
  const totalSize = items.reduce((sum, item) => sum + item.title.length + item.body.length, 0);
  if (totalSize > 3_000_000) throw errors.payloadTooLarge();
  return { sourceFilename, items };
}

function assertModerator(auth) {
  if (
    auth?.accountStatus !== 'ACTIVE' ||
    !(auth.permissions?.has('*') || auth.permissions?.has('community.content.moderate'))
  ) {
    throw errors.forbidden('MIRACLE_MODERATION_REQUIRED', 'Недостаточно прав для модерации свидетельств о чудесах');
  }
}

function mayDelete(auth, miracle) {
  return Boolean(
    auth?.accountStatus === 'ACTIVE' &&
      (auth.actorUserId === miracle.authorUserId ||
        auth.permissions?.has('*') ||
        auth.permissions?.has('community.content.moderate')),
  );
}

function publicDto(row, profiles = new Map()) {
  return {
    id: String(row.id),
    title: row.title,
    tagIds: row.tagIds ?? [],
    body: row.body,
    status: row.status,
    trustedAuthor: row.trustedAuthor,
    publishedByPlatform: Boolean(row.publishedByPlatform),
    authorAccountKind: row.authorAccountKind ?? null,
    author: row.publishedByPlatform
      ? { id: String(row.authorUserId), displayName: 'Молитва воина Христова', avatarUrl: null }
      : (profiles.get(String(row.authorUserId)) ?? neutralProfile(row.authorUserId)),
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
  };
}

function privateDto(row, profiles = new Map()) {
  return {
    ...publicDto(row, profiles),
    moderationReason: row.moderationReason ?? null,
    moderatedAt: row.moderatedAt ?? null,
  };
}

async function profilesFor(rows) {
  return loadProfileMap(rows.filter((row) => !row.publishedByPlatform).map((row) => row.authorUserId));
}

async function listPublic(query) {
  const paging = page(query);
  const where = { status: 'PUBLISHED', ...tagFilter(query.tagId) };
  if (query.q) {
    const q = v.string(query.q, 'q', { min: 1, max: 150 });
    const contains = { contains: q.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' };
    where.OR = [{ title: contains }, { body: contains }];
  }
  const rows = await prisma.miracle.findMany({
    where,
    orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
    take: paging.take,
    ...(paging.cursor ? { cursor: { id: paging.cursor.id }, skip: 1 } : {}),
  });
  const paged = result(rows, paging.limit);
  const profiles = await profilesFor(paged.items);
  return { ...paged, items: paged.items.map((row) => publicDto(row, profiles)) };
}

// Only the fields used for discovery. Do not fetch full stories or author profiles on the home page.
async function listCards(query) {
  const paging = page(query);
  const rows = await prisma.miracle.findMany({
    where: { status: 'PUBLISHED', ...tagFilter(query.tagId) },
    select: { id: true, title: true, tagIds: true, createdAt: true },
    orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
    take: paging.take,
    ...(paging.cursor ? { cursor: { id: paging.cursor.id }, skip: 1 } : {}),
  });
  const paged = result(rows, paging.limit);
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - 29);
  const counts = await prisma.miracleDailyRead.groupBy({
    by: ['miracleId'],
    where: { miracleId: { in: paged.items.map((row) => row.id) }, day: { gte: start } },
    _sum: { reads: true },
  });
  const reads = new Map(counts.map((row) => [row.miracleId, row._sum.reads]));
  return {
    ...paged,
    items: paged.items.map((row) => ({
      id: String(row.id),
      name: row.title,
      tagIds: row.tagIds,
      reads: reads.get(row.id) ?? 0,
    })),
  };
}

async function getPublished(miracleId) {
  const row = await prisma.miracle.findFirst({ where: { id: miracleId, status: 'PUBLISHED' } });
  if (!row) throw errors.notFound('MIRACLE_NOT_FOUND', 'Свидетельство о чуде не найдено');
  return publicDto(row, await profilesFor([row]));
}

async function recordRead(miracleId) {
  const count = await prisma.$executeRaw`
    INSERT INTO community.miracle_daily_reads (miracle_id, day)
    SELECT id, (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date FROM community.miracles
    WHERE id = ${miracleId} AND status = 'published'
    ON CONFLICT (miracle_id, day) DO UPDATE SET reads = community.miracle_daily_reads.reads + 1
  `;
  if (!count) throw errors.notFound('MIRACLE_NOT_FOUND', 'Свидетельство о чуде не найдено');
  return { recorded: true };
}

async function updateTags(miracleId, auth, body) {
  assertModerator(auth);
  v.object(body);
  exact(body, new Set(['tagIds']));
  if (body.tagIds === undefined) v.fail('tagIds', 'Укажите теги');
  const data = await catalogTags(body.tagIds);
  const changed = await prisma.miracle.updateMany({
    where: { id: miracleId, status: { in: ['PENDING', 'PUBLISHED'] } },
    data,
  });
  if (!changed.count) throw errors.notFound('MIRACLE_NOT_FOUND', 'Свидетельство о чуде не найдено');
  return { id: String(miracleId), tagIds: data.tagIds };
}

async function listMine(auth, query) {
  const paging = page(query);
  const rows = await prisma.miracle.findMany({
    where: { authorUserId: auth.actorUserId },
    orderBy: { id: 'desc' },
    take: paging.take,
    ...(paging.cursor ? { cursor: { id: paging.cursor.id }, skip: 1 } : {}),
  });
  const paged = result(rows, paging.limit);
  const profiles = await profilesFor(paged.items);
  return { ...paged, items: paged.items.map((row) => privateDto(row, profiles)) };
}

async function create(auth, body) {
  const input = normalizeCreate(body);
  Object.assign(input, await catalogTags(body.tagIds));
  const author = await identityClient.verifyUserAvailability(auth.actorUserId);
  const trustedAuthor = isTrustedAuthor(author);
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.miracle.create({
      data: {
        authorUserId: auth.actorUserId,
        ...input,
        status: trustedAuthor ? 'PUBLISHED' : 'PENDING',
        trustedAuthor,
        authorAccountKind: author.accountKind,
        publishedAt: trustedAuthor ? new Date() : null,
      },
    });
    if (trustedAuthor) {
      await tx.moderationEvent.create({
        data: {
          targetType: 'MIRACLE',
          targetId: created.id,
          actorUserId: auth.actorUserId,
          action: 'APPROVE_MIRACLE',
          reason: 'Автопубликация подтверждённого храма или священнослужителя',
          metadata: { source: 'trusted-author-auto-publish' },
        },
      });
    }
    return created;
  });
  const profile = {
    id: String(auth.actorUserId),
    displayName: author.profile?.displayName ?? 'Пользователь',
    avatarUrl: null,
  };
  return privateDto(row, new Map([[profile.id, profile]]));
}

async function listModeration(auth, query) {
  assertModerator(auth);
  const paging = page(query);
  const rows = await prisma.miracle.findMany({
    where: { status: 'PENDING' },
    orderBy: { id: 'asc' },
    take: paging.take,
    ...(paging.cursor ? { cursor: { id: paging.cursor.id }, skip: 1 } : {}),
  });
  const paged = result(rows, paging.limit);
  const profiles = await profilesFor(paged.items);
  return { ...paged, items: paged.items.map((row) => privateDto(row, profiles)) };
}

async function review(miracleId, auth, approved, rawReason) {
  assertModerator(auth);
  const reason = rawReason == null || rawReason === '' ? null : v.string(rawReason, 'reason', { min: 1, max: 1000 });
  if (!approved && !reason) v.fail('reason', 'Укажите причину отклонения');
  const row = await prisma.$transaction(async (tx) => {
    const current = await tx.miracle.findUnique({ where: { id: miracleId } });
    if (!current) throw errors.notFound('MIRACLE_NOT_FOUND', 'Свидетельство о чуде не найдено');
    if (current.status !== 'PENDING') {
      throw errors.conflict('MIRACLE_ALREADY_REVIEWED', 'Свидетельство уже рассмотрено');
    }
    const now = new Date();
    const updated = await tx.miracle.update({
      where: { id: miracleId },
      data: {
        status: approved ? 'PUBLISHED' : 'REJECTED',
        publishedAt: approved ? now : null,
        moderatedByUserId: auth.actorUserId,
        moderatedAt: now,
        moderationReason: reason,
      },
    });
    await tx.moderationEvent.create({
      data: {
        targetType: 'MIRACLE',
        targetId: miracleId,
        actorUserId: auth.actorUserId,
        action: approved ? 'APPROVE_MIRACLE' : 'REJECT_MIRACLE',
        reason,
      },
    });
    return updated;
  });
  const profiles = await profilesFor([row]);
  return privateDto(row, profiles);
}

async function importPublished(auth, body) {
  assertModerator(auth);
  const input = normalizeImport(body);
  const tags = await catalogTags(body.tagIds);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    let imported = 0;
    let skipped = 0;
    for (const item of input.items) {
      const existing = await tx.miracle.findFirst({
        where: { title: { equals: item.title, mode: 'insensitive' } },
        select: { id: true },
      });
      if (existing) {
        skipped += 1;
        continue;
      }
      const created = await tx.miracle.create({
        data: {
          authorUserId: auth.actorUserId,
          ...item,
          ...tags,
          status: 'PUBLISHED',
          trustedAuthor: false,
          publishedByPlatform: true,
          authorAccountKind: null,
          publishedAt: now,
          moderatedByUserId: auth.actorUserId,
          moderatedAt: now,
          moderationReason: input.sourceFilename
            ? `Импортировано из ${input.sourceFilename}`
            : 'Импортировано администратором',
        },
      });
      await tx.moderationEvent.create({
        data: {
          targetType: 'MIRACLE',
          targetId: created.id,
          actorUserId: auth.actorUserId,
          action: 'APPROVE_MIRACLE',
          reason: 'Пакетный импорт администратором',
          metadata: { source: 'import', sourceFilename: input.sourceFilename },
        },
      });
      imported += 1;
    }
    return { imported, skipped };
  });
}

async function remove(miracleId, auth, rawReason) {
  const reason =
    rawReason == null || rawReason === ''
      ? 'Удалено автором или модератором'
      : v.string(rawReason, 'reason', { min: 1, max: 1000 });
  await prisma.$transaction(async (tx) => {
    const current = await tx.miracle.findUnique({ where: { id: miracleId } });
    if (!current) throw errors.notFound('MIRACLE_NOT_FOUND', 'Свидетельство о чуде не найдено');
    if (!mayDelete(auth, current)) {
      throw errors.forbidden('MIRACLE_DELETE_FORBIDDEN', 'Удалить свидетельство может его автор или модератор');
    }
    await tx.moderationEvent.create({
      data: {
        targetType: 'MIRACLE',
        targetId: miracleId,
        actorUserId: auth.actorUserId,
        action: 'DELETE',
        reason,
        metadata: { previousStatus: current.status },
      },
    });
    await tx.miracle.delete({ where: { id: miracleId } });
  });
  return { id: String(miracleId), status: 'DELETED' };
}

module.exports = {
  listPublic,
  listCards,
  getPublished,
  recordRead,
  updateTags,
  listMine,
  create,
  listModeration,
  review,
  importPublished,
  remove,
  normalizeCreate,
  normalizeImport,
  assertModerator,
  mayDelete,
  isTrustedAuthor,
};
