const prisma = require('../config/prisma');
const v = require('../utils/validation');
const { requireGroupVisible, requireGroupSettingsManager } = require('./access');
const eventPublisher = require('../integrations/event-publisher');

const MAX_WINDOWS = 35;
const DEFAULT_TIMEZONE = 'Europe/Moscow';

function assertExact(value, allowed, path) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) v.fail(`${path}.${key}`, 'Неизвестное поле');
  }
}

function normalizeSchedule(body) {
  v.object(body);
  assertExact(body, new Set(['timezone', 'windows']), 'body');
  const timezone = v.timezone(body.timezone ?? DEFAULT_TIMEZONE);
  if (!Array.isArray(body.windows)) v.fail('windows', 'Ожидается массив временных диапазонов');
  if (body.windows.length > MAX_WINDOWS) v.fail('windows', `Допускается не более ${MAX_WINDOWS} диапазонов`);

  const windows = body.windows.map((raw, index) => {
    const path = `windows.${index}`;
    v.object(raw, path);
    assertExact(raw, new Set(['weekday', 'startMinute', 'endMinute', 'label']), path);
    const weekday = v.integer(raw.weekday, `${path}.weekday`, { min: 1, max: 7 });
    const startMinute = v.integer(raw.startMinute, `${path}.startMinute`, { min: 0, max: 1439 });
    const endMinute = v.integer(raw.endMinute, `${path}.endMinute`, { min: 1, max: 1440 });
    if (endMinute <= startMinute) v.fail(`${path}.endMinute`, 'Окончание должно быть позже начала');
    return {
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
  return { timezone, windows };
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
  const { group } = await requireGroupSettingsManager(prisma, groupId, auth);
  return prisma.$transaction(async (tx) => {
    await tx.group.update({
      where: { id: groupId },
      data: {
        timezone: normalized.timezone,
        ...(!normalized.windows.length && group.autoPrayerSchedule ? { autoPrayerSchedule: false } : {}),
      },
    });
    await tx.groupScheduleWindow.deleteMany({ where: { groupId } });
    if (normalized.windows.length) {
      await tx.groupScheduleWindow.createMany({
        data: normalized.windows.map((window) => ({ groupId, ...window })),
      });
    }
    await eventPublisher.record(tx, 'community.group.updated.v1', {
      groupId: String(groupId),
      change: 'weekly_schedule',
    });
    const windows = await tx.groupScheduleWindow.findMany({
      where: { groupId },
      orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }, { id: 'asc' }],
    });
    return present(groupId, normalized.timezone, windows);
  });
}

async function listAutomaticPrayerSchedules() {
  const groups = await prisma.group.findMany({
    where: { status: 'ACTIVE', deletedAt: null, autoPrayerSchedule: true },
    select: {
      id: true,
      name: true,
      timezone: true,
      members: {
        where: { role: 'OWNER', status: 'ACTIVE' },
        select: { userId: true },
        take: 1,
      },
      scheduleWindows: {
        orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }, { id: 'asc' }],
        select: { id: true, weekday: true, startMinute: true, endMinute: true, label: true },
      },
    },
  });
  return groups.flatMap((group) => {
    const owner = group.members[0];
    if (!owner || !group.scheduleWindows.length) return [];
    return [
      {
        groupId: group.id,
        groupName: group.name,
        ownerUserId: owner.userId,
        timezone: group.timezone ?? DEFAULT_TIMEZONE,
        windows: group.scheduleWindows,
      },
    ];
  });
}

module.exports = { getGroupSchedule, replaceGroupSchedule, listAutomaticPrayerSchedules, normalizeSchedule };
