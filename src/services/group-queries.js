const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');
const v = require('../utils/validation');
const { page, result, cursorWhere } = require('../utils/pagination');
const { groupContext, isActive, requireGroupManager, requireGroupMember } = require('./access');
const identityClient = require('../integrations/identity-client');
const {
  GROUP_TYPES,
  PUBLIC_GROUP_SELECT,
  groupVisibilityWhere,
  isActiveAuth,
  mapGroup,
  mapMember,
  loadProfileMap,
} = require('./public-content-policy');

async function getPrayerReviewAccess(groupId, auth) {
  await requireGroupMember(prisma, groupId, auth);
  const actor = await identityClient.verifyUserAvailability(auth.actorUserId);
  const accountKind = String(actor.accountKind || '').toUpperCase();
  const reviewStatus = String(actor.reviewStatus || 'NOT_REQUIRED').toUpperCase();
  return {
    allowed: ['CHURCH', 'CLERGY'].includes(accountKind) && reviewStatus === 'APPROVED',
    accountKind,
    reviewStatus,
  };
}

// A church community can be created by an administrator on behalf of the church.
async function groupSearch(query) {
  if (!query.q) return { where: {}, select: {}, map: mapGroup };
  const q = v.string(query.q, 'q', { min: 1, max: 100 });
  let names;
  let founderSearchUnavailable = false;
  try {
    names = await identityClient.searchCommunityFounders(q);
  } catch (error) {
    if (error.code !== 'DEPENDENCY_UNAVAILABLE') throw error;
    names = new Map();
    founderSearchUnavailable = true;
  }
  const ids = [...names.keys()];
  const contains = { contains: q.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' };
  const matches = [{ name: contains }, { description: contains }];
  if (ids.length) {
    matches.push({ churchAccountUserId: { in: ids } }, { churchAccountUserId: null, createdByUserId: { in: ids } });
  }
  return {
    founderSearchUnavailable,
    where: { OR: matches },
    select: { createdByUserId: true },
    map(row, membership) {
      const group = mapGroup(row, membership);
      const founder = names.get(row.churchAccountUserId ?? row.createdByUserId);
      if (founder) group.founderName = founder;
      return group;
    },
  };
}

async function listPublicGroups(query, auth = null) {
  const pagination = page(query);
  const groupType = query.type ? v.enumValue(query.type, 'type', GROUP_TYPES) : undefined;
  const authenticated = Boolean(auth?.actorUserId && auth?.accountStatus === 'ACTIVE');
  if (!authenticated && groupType && groupType !== 'PUBLIC') return { items: [], nextCursor: null };
  const search = await groupSearch(query);
  const rows = await prisma.group.findMany({
    where: {
      status: 'ACTIVE',
      deletedAt: null,
      ...(authenticated ? (groupType ? { groupType } : {}) : { groupType: 'PUBLIC' }),
      ...cursorWhere(pagination.cursor),
      ...search.where,
    },
    orderBy: [{ id: 'desc' }],
    take: pagination.take,
    select: {
      ...PUBLIC_GROUP_SELECT,
      ...search.select,
      ...(authenticated
        ? {
            members: {
              where: { userId: auth.actorUserId },
              take: 1,
              select: {
                role: true,
                status: true,
                canPublish: true,
                canCreatePrayer: true,
                canManageSettings: true,
                canEditSchedule: true,
              },
            },
          }
        : {}),
    },
  });
  const paged = result(rows, pagination.limit);
  return {
    ...paged,
    founderSearchUnavailable: search.founderSearchUnavailable,
    items: paged.items.map((row) => search.map(row, authenticated ? (row.members?.[0] ?? null) : undefined)),
  };
}

async function listMyGroups(actorUserId, query) {
  const pagination = page(query);
  const search = await groupSearch(query);
  const rows = await prisma.groupMember.findMany({
    where: {
      userId: actorUserId,
      status: 'ACTIVE',
      group: { status: 'ACTIVE', deletedAt: null, ...search.where },
      ...cursorWhere(pagination.cursor, 'groupId'),
    },
    orderBy: [{ groupId: 'desc' }],
    take: pagination.take,
    select: {
      groupId: true,
      role: true,
      status: true,
      canPublish: true,
      canCreatePrayer: true,
      canManageSettings: true,
      canEditSchedule: true,
      group: { select: { ...PUBLIC_GROUP_SELECT, ...search.select } },
    },
  });
  const normalized = rows.map((row) =>
    search.map(row.group, {
      role: row.role,
      status: row.status,
      canPublish: row.canPublish,
      canCreatePrayer: row.canCreatePrayer,
      canManageSettings: row.canManageSettings,
      canEditSchedule: row.canEditSchedule,
    }),
  );
  return { ...result(normalized, pagination.limit), founderSearchUnavailable: search.founderSearchUnavailable };
}

async function getGroup(groupId, auth) {
  const activeAuth = isActiveAuth(auth) ? auth : null;
  const group = await prisma.group.findFirst({
    where: { id: groupId, ...groupVisibilityWhere(activeAuth) },
    select: {
      ...PUBLIC_GROUP_SELECT,
      ...(activeAuth
        ? {
            members: {
              where: { userId: activeAuth.actorUserId },
              select: {
                role: true,
                status: true,
                canPublish: true,
                canCreatePrayer: true,
                canManageSettings: true,
                canEditSchedule: true,
              },
              take: 1,
            },
          }
        : {}),
    },
  });
  if (!group) throw errors.notFound();
  const membership = activeAuth
    ? group.members?.[0]
      ? {
          role: group.members[0].role,
          status: group.members[0].status,
          canPublish: group.members[0].canPublish,
          canCreatePrayer: group.members[0].canCreatePrayer,
          canManageSettings: group.members[0].canManageSettings,
          canEditSchedule: group.members[0].canEditSchedule,
        }
      : null
    : undefined;
  return mapGroup(group, membership);
}

async function getMembership(groupId, actorUserId) {
  const group = await prisma.group.findUnique({ where: { id: groupId }, select: { id: true } });
  if (!group) throw errors.notFound();
  return prisma.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: actorUserId } } });
}

async function listMembers(groupId, auth, query) {
  const { group, member } = await groupContext(prisma, groupId, auth.actorUserId);
  if (!group || group.status !== 'ACTIVE' || (group.groupType !== 'PUBLIC' && !isActive(member)))
    throw errors.notFound();
  const pagination = page(query);
  const rows = await prisma.groupMember.findMany({
    where: { groupId, status: 'ACTIVE', ...cursorWhere(pagination.cursor, 'userId') },
    orderBy: { userId: 'desc' },
    take: pagination.take,
    select: {
      userId: true,
      role: true,
      canPublish: true,
      canCreatePrayer: true,
      canManageSettings: true,
      canEditSchedule: true,
    },
  });
  const cursorRows = rows.map((row) => ({ ...row, id: row.userId }));
  const paged = result(cursorRows, pagination.limit);
  const profiles = await loadProfileMap(paged.items.map((row) => row.userId));
  return { ...paged, items: paged.items.map((row) => mapMember(row, profiles)) };
}

async function listMemberEvents(groupId, auth, query) {
  await requireGroupManager(prisma, groupId, auth);
  const pagination = page(query);
  const rows = await prisma.groupMemberEvent.findMany({
    where: { groupId, ...cursorWhere(pagination.cursor) },
    orderBy: { id: 'desc' },
    take: pagination.take,
  });
  return result(rows, pagination.limit);
}

module.exports = {
  getPrayerReviewAccess,
  listPublicGroups,
  listMyGroups,
  getGroup,
  getMembership,
  listMembers,
  listMemberEvents,
};
