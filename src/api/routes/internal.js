const express = require('express');
const { identityCallbackAuth, bearerToken } = require('../../middleware/identity-callback-auth');
const asyncHandler = require('../../utils/async-handler');
const identityEvents = require('../../services/identity-events-service');
const { success } = require('../../utils/json');
const v = require('../../utils/validation');

const { verifyPrayerServiceToken } = require('../../integrations/service-auth');
const { listAutomaticPrayerSchedules, scheduleChanges } = require('../../services/group-schedule-service');
const { features } = require('../../config/settings');
const { errors } = require('../../errors/app-error');

const router = express.Router();
router.get(
  '/automatic-prayer-schedules',
  asyncHandler(async (req, res) => {
    const claims = await verifyPrayerServiceToken(bearerToken(req));
    if (!claims.scopes.includes('community.schedules.read')) throw errors.forbidden();
    const groupId = req.query.groupId === undefined ? undefined : v.id(req.query.groupId, 'groupId');
    if (req.query.since !== undefined) {
      if (groupId !== undefined || req.query.after !== undefined) v.fail('since', 'Укажите только версию расписания');
      if (!features.automaticPrayerSchedules) return res.json(success(req, { disabled: true }));
      return res.json(success(req, await scheduleChanges(req.query)));
    }
    const page = req.query.paged === '1' ? { after: req.query.after ? v.id(req.query.after, 'after') : null } : null;
    const schedules = features.automaticPrayerSchedules
      ? await listAutomaticPrayerSchedules(groupId, page)
      : page
        ? { items: [], complete: true, next: null }
        : [];
    res.json(success(req, schedules));
  }),
);
router.post(
  '/events/identity',
  identityCallbackAuth,
  express.json({ limit: '1mb' }),
  asyncHandler(async (req, res) => {
    v.object(req.body);
    const allowedFields = new Set(['eventId', 'type', 'userId', 'version', 'occurredAt']);
    for (const field of Object.keys(req.body)) {
      if (!allowedFields.has(field)) v.fail(field, 'Неизвестное поле');
    }
    const eventId = v.string(req.body.eventId, 'eventId', { min: 36, max: 36 });
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId))
      v.fail('eventId', 'Ожидается UUID');
    const type = v.enumValue(req.body.type, 'type', ['user.blocked', 'user.deleted', 'user.restored', 'church.ready']);
    const userId = v.id(req.body.userId, 'userId');
    const version = v.id(req.body.version, 'version');
    const occurredAt = v.date(req.body.occurredAt, 'occurredAt');
    const result = await identityEvents.handleIdentityEvent({ eventId, type, userId, version, occurredAt });
    req.log.info(
      {
        eventType: type,
        applied: result.applied,
        duplicate: result.duplicate ?? false,
        stale: result.stale,
      },
      'Identity event processed',
    );
    res.json(success(req, result));
  }),
);

module.exports = router;
