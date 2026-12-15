const prisma = require('../config/prisma');
const v = require('../utils/validation');
const { requireGroupVisible, requireGroupScheduleEditor } = require('./access');
const eventPublisher = require('../integrations/event-publisher');

const settings = require('../config/settings');
const { requestJson } = require('../integrations/http');
const { errors } = require('../errors/app-error');

const MAX_WINDOWS = 35;
const DEFAULT_TIMEZONE = 'Europe/Moscow';

function assertExact(value, allowed, path) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) v.fail(`${path}.${key}`, 'Неизвестное поле');
  }
}

function normalizeSchedule(body) {
  v.object(body);
  assertExact(body, new Set(['timezone', 'windows', 'autoPrayerSchedule']), 'body');
  const timezone = v.timezone(body.timezone ?? DEFAULT_TIMEZONE);
  if (!Array.isArray(body.windows)) v.fail('windows', 'Ожидается массив временных диапазонов');
  if (body.windows.length > MAX_WINDOWS) v.fail('windows', `Допускается не более ${MAX_WINDOWS} диапазонов`);

  const windows = body.windows.map((raw, index) => {
    const path = `windows.${index}`;
    v.object(raw, path);
    assertExact(raw, new Set(['weekday', 'startMinute', 'endMinute', 'label', 'prayerTextId']), path);
    const weekday = v.integer(raw.weekday, `${path}.weekday`, { min: 1, max: 7 });
    const startMinute = v.integer(raw.startMinute, `${path}.startMinute`, { min: 0, max: 1439 });
    const endMinute = v.integer(raw.endMinute, `${path}.endMinute`, { min: 1, max: 1440 });
    if (endMinute <= startMinute) v.fail(`${path}.endMinute`, 'Окончание должно быть позже начала');
    const prayerTextId = raw.prayerTextId == null ? raw.prayerTextId : v.id(raw.prayerTextId, path + '.prayerTextId');
    if (prayerTextId > 9223372036854775807n) v.fail(path + '.prayerTextId', 'Недопустимый ID');
    return {
      ...(prayerTextId !== undefined ? { prayerTextId } : {}),
      weekday,
      startMinute,
      endMinute,
      label: raw.label == null || raw.label === '' ? null : v.string(raw.label, `${path}.label`, { max: 100 }),
    };
  });

  windows.sort((left, right) => left.weekday - right.weekday || left.startMinute - right.startMinute);
  for (let index = 1; index < windows.length; index += 1) {
    const previous = windows[index - 1];
    const current = windows[index];
    if (current.weekday === previous.weekday && current.startMinute < previous.endMinute) {
      v.fail(`windows.${index}`, 'Временные диапазоны одного дня не должны пересекаться');
    }
  }
  return { timezone, windows, autoPrayerSchedule: v.boolean(body.autoPrayerSchedule, 'autoPrayerSchedule', true) };
}

function present(groupId, timezone, windows) {
  return {
    groupId,
    timezone: timezone ?? DEFAULT_TIMEZONE,
    windows: windows.map((window) => ({
      id: window.id,
      weekday: window.weekday,
      startMinute: window.startMinute,
      endMinute: window.endMinute,
      label: window.label ?? null,
      prayerTextId: window.prayerTextId ?? null,
      prayerName: window.prayerName ?? null,
    })),
  };
}

async function getGroupSchedule(groupId, auth) {
  const { group } = await requireGroupVisible(prisma, groupId, auth);
  const windows = await prisma.groupScheduleWindow.findMany({
    where: { groupId },
    orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }, { id: 'asc' }],
  });
  return present(groupId, group.timezone, windows);
}

async function replaceGroupSchedule(groupId, auth, body) {
  const normalized = normalizeSchedule(body);
  await requireGroupScheduleEditor(prisma, groupId, auth);
  if (normalized.autoPrayerSchedule && !normalized.windows.length) {
    throw errors.unprocessable('WEEKLY_SCHEDULE_REQUIRED', 'Добавьте время молитвы перед включением расписания');
  }
  const saved = await prisma.groupScheduleWindow.findMany({
    where: { groupId, prayerTextId: { not: null } },
    select: { prayerTextId: true, prayerName: true },
  });
  const names = new Map(saved.filter((row) => row.prayerName).map((row) => [row.prayerTextId, row.prayerName]));
  for (const id of new Set(normalized.windows.map((window) => window.prayerTextId).filter(Boolean))) {
    if (names.has(id)) continue;
    const response = await requestJson(
      new URL('/api/v1/prayers/' + id, settings.contentBaseUrl),
      {},
      5000,
      'Каталог молитв',
    );
    if (!response?.data?.name || !response.data.body) v.fail('prayerTextId', 'Опубликованная молитва не найдена');
    names.set(id, response.data.name);
  }
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM community.groups WHERE id = ${groupId} FOR UPDATE`;
    await requireGroupScheduleEditor(tx, groupId, auth);
    await tx.group.update({
      where: { id: groupId },
      data: {
        timezone: normalized.timezone,
        autoPrayerSchedule: normalized.windows.length ? normalized.autoPrayerSchedule : false,
      },
    });
    const previous = await tx.groupScheduleWindow.findMany({ where: { groupId } });
    const keep = [];
    const insert = [];
    for (const window of normalized.windows) {
      const old = previous.find((row) => row.weekday === window.weekday && row.startMinute === window.startMinute);
      const prayerTextId = window.prayerTextId === undefined ? (old?.prayerTextId ?? null) : window.prayerTextId;
      const prayerName = names.get(prayerTextId) ?? (prayerTextId ? old?.prayerName : null);
      if (
        old &&
        old.endMinute === window.endMinute &&
        old.label === window.label &&
        old.prayerTextId === prayerTextId &&
        old.prayerName === prayerName
      ) {
        keep.push(old.id);
      } else {
        insert.push({ groupId, ...window, prayerTextId, prayerName });
      }
    }
    await tx.groupScheduleWindow.deleteMany({ where: { groupId, id: { notIn: keep } } });
    if (insert.length) await tx.groupScheduleWindow.createMany({ data: insert });
    await eventPublisher.record(tx, 'community.group.updated.v1', {
      groupId: String(groupId),
    });
    const windows = await tx.groupScheduleWindow.findMany({
      where: { groupId },
      orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }, { id: 'asc' }],
    });
    return present(groupId, normalized.timezone, windows);
  });
}

async function listAutomaticPrayerSchedules(groupId, page = null, db = prisma) {
  const groups = await db.group.findMany({
    where: {
      id: groupId ?? (page?.after ? { gt: page.after } : undefined),
      status: 'ACTIVE',
      deletedAt: null,
      autoPrayerSchedule: true,
    },
    orderBy: { id: 'asc' },
    ...(page ? { take: 101 } : {}),
    select: {
      id: true,
      name: true,
      groupType: true,
      timezone: true,
      members: {
        where: { role: 'OWNER', status: 'ACTIVE' },
        select: { userId: true },
        take: 1,
      },
      scheduleWindows: {
        orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          weekday: true,
          startMinute: true,
          endMinute: true,
          label: true,
          prayerTextId: true,
          prayerName: true,
        },
      },
    },
  });
  const items = (page ? groups.slice(0, 100) : groups).flatMap((group) => {
    const owner = group.members[0];
    if (!owner || !group.scheduleWindows.length) return [];
    return [
      {
        groupId: group.id,
        groupName: group.name,
        groupType: group.groupType,
        ownerUserId: owner.userId,
        timezone: group.timezone ?? DEFAULT_TIMEZONE,
        windows: group.scheduleWindows,
      },
    ];
  });
  if (!page) return items;
  return { items, complete: groups.length <= 100, next: groups.length > 100 ? String(groups[99].id) : null };
}

function revision(value, field) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(value) || BigInt(value) > 9223372036854775807n)
    v.fail(field, 'Некорректная версия расписания');
  return BigInt(value);
}

async function scheduleChanges(query) {
  const since = revision(query.since, 'since');
  const until = query.until === undefined ? null : revision(query.until, 'until');
  return prisma.$transaction(
    async (tx) => {
      const latest = await tx.scheduleChange.findFirst({ orderBy: { revision: 'desc' }, select: { revision: true } });
      const head = latest?.revision ?? 0n;
      if (since > head || (until !== null && (since > until || until > head)))
        throw errors.conflict('SCHEDULE_CURSOR_EXPIRED', 'Необходима повторная синхронизация');
      const version = until ?? head;
      const rows = await tx.scheduleChange.findMany({
        where: { revision: { gt: since, lte: version } },
        orderBy: { revision: 'asc' },
        take: 101,
      });
      const ids = rows.slice(0, 100).map((row) => row.groupId);
      const items = ids.length ? await listAutomaticPrayerSchedules({ in: ids }, null, tx) : [];
      const included = new Set(items.map((item) => item.groupId));
      return {
        version: String(version),
        items,
        removed: ids.filter((id) => !included.has(id)).map(String),
        complete: rows.length <= 100,
        next: rows.length > 100 ? String(rows[99].revision) : null,
      };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

module.exports = {
  getGroupSchedule,
  replaceGroupSchedule,
  listAutomaticPrayerSchedules,
  scheduleChanges,
  normalizeSchedule,
};
