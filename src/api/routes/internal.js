const express = require('express');
const { identityCallbackAuth, bearerToken } = require('../../middleware/identity-callback-auth');
const asyncHandler = require('../../utils/async-handler');
const identityEvents = require('../../services/identity-events-service');
const { success } = require('../../utils/json');
const v = require('../../utils/validation');

const { verifyPrayerServiceToken } = require('../../integrations/service-auth');
const { listAutomaticPrayerSchedules } = require('../../services/group-schedule-service');
const { features } = require('../../config/settings');
const { errors } = require('../../errors/app-error');

const { pendingFulfillments, acknowledgeFulfillments } = require('../../services/prayer-requests-service');

const router = express.Router();
const fulfillmentAccess = asyncHandler(async (req, res, next) => {
  const claims = await verifyPrayerServiceToken(bearerToken(req));
  if (!claims.scopes.includes('community.prayer-fulfillments.deliver')) throw errors.forbidden();
  res.set('Cache-Control', 'no-store');
  next();
});
router.get(
  '/prayer-fulfillments',
  fulfillmentAccess,
  asyncHandler(async (req, res) => res.json(success(req, await pendingFulfillments()))),
);
router.post(
  '/prayer-fulfillments/ack',
  fulfillmentAccess,
  express.json({ limit: '4kb' }),
  asyncHandler(async (req, res) => res.json(success(req, await acknowledgeFulfillments(req.body)))),
);
router.get(
  '/automatic-prayer-schedules',
  asyncHandler(async (req, res) => {
    const claims = await verifyPrayerServiceToken(bearerToken(req));
    if (!claims.scopes.includes('community.schedules.read')) throw errors.forbidden();
    const groupId = req.query.groupId === undefined ? undefined : v.id(req.query.groupId, 'groupId');
    res.json(success(req, features.automaticPrayerSchedules ? await listAutomaticPrayerSchedules(groupId) : []));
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
