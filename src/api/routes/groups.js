const express = require('express');
const groups = require('../../services/groups-service');
const schedule = require('../../services/group-schedule-service');
const prayerRequests = require('../../services/prayer-requests-service');
const { changePermissions } = require('../../services/member-permissions');
const attachments = require('../../services/attachments-service');
const { authenticate, optionalAuthenticate } = require('../../middleware/auth');
const asyncHandler = require('../../utils/async-handler');
const { success } = require('../../utils/json');
const v = require('../../utils/validation');
const settings = require('../../config/settings');

const router = express.Router();
const ok = (res, req, data, meta) => res.json(success(req, data, meta));

router.use((req, _res, next) => {
  const path = req.path;
  if (
    (!settings.features.automaticPrayerSchedules &&
      (/\/groups\/[^/]+\/schedule$/.test(path) || path.endsWith('/schedule-permission'))) ||
    (!settings.features.prayerRequests && /prayer-request/.test(path)) ||
    (!settings.features.joinRequests && /join-requests/.test(path))
  ) {
    return next('router');
  }
  return next();
});

router.get(
  '/groups',
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const { items, nextCursor, founderSearchUnavailable } = await groups.listPublicGroups(req.query, req.auth);
    ok(res, req, items, { nextCursor, founderSearchUnavailable });
  }),
);
router.get(
  '/groups/my',
  authenticate,
  asyncHandler(async (req, res) => {
    const { items, nextCursor, founderSearchUnavailable } = await groups.listMyGroups(req.auth.actorUserId, req.query);
    ok(res, req, items, { nextCursor, founderSearchUnavailable });
  }),
);
router.get(
  '/prayer-request-topics',
  asyncHandler(async (req, res) => ok(res, req, await prayerRequests.listTopics())),
);
router.get(
  '/admin/prayer-request-topics',
  authenticate,
  asyncHandler(async (req, res) => ok(res, req, await prayerRequests.listTopicsForManagement(req.auth))),
);
router.post(
  '/admin/prayer-request-topics',
  authenticate,
  asyncHandler(async (req, res) => {
    res.status(201).json(success(req, await prayerRequests.createTopic(req.auth, req.body)));
  }),
);
router.patch(
  '/admin/prayer-request-topics/:topicId',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await prayerRequests.updateTopic(v.id(req.params.topicId, 'topicId'), req.auth, req.body)),
  ),
);
router.delete(
  '/admin/prayer-request-topics/:topicId',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await prayerRequests.deleteTopic(v.id(req.params.topicId, 'topicId'), req.auth)),
  ),
);
router.get(
  '/admin/prayer-requests/moderation',
  authenticate,
  asyncHandler(async (req, res) => {
    const data = await prayerRequests.listGlobalModeration(req.auth, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.get(
  '/prayer-requests/my',
  authenticate,
  asyncHandler(async (req, res) => {
    const data = await prayerRequests.listMine(req.auth, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.post(
  '/groups',
  authenticate,
  asyncHandler(async (req, res) => {
    res.status(201).json(success(req, await groups.createCommunity(req.auth, req.body)));
  }),
);
router.get(
  '/groups/:groupId',
  optionalAuthenticate,
  asyncHandler(async (req, res) => ok(res, req, await groups.getGroup(v.id(req.params.groupId, 'groupId'), req.auth))),
);
router.get(
  '/groups/:groupId/schedule',
  optionalAuthenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await schedule.getGroupSchedule(v.id(req.params.groupId, 'groupId'), req.auth)),
  ),
);
router.get(
  '/groups/:groupId/prayer-requests',
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const data = await prayerRequests.listOpen(v.id(req.params.groupId, 'groupId'), req.auth, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.post(
  '/groups/:groupId/prayer-requests',
  authenticate,
  asyncHandler(async (req, res) =>
    res
      .status(201)
      .json(success(req, await prayerRequests.create(v.id(req.params.groupId, 'groupId'), req.auth, req.body))),
  ),
);
router.get(
  '/groups/:groupId/prayer-requests/moderation',
  authenticate,
  asyncHandler(async (req, res) => {
    const data = await prayerRequests.listModeration(v.id(req.params.groupId, 'groupId'), req.auth, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.post(
  '/groups/:groupId/prayer-requests/:requestId/approve',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await prayerRequests.review(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.requestId, 'requestId'),
        req.auth,
        true,
        req.body?.reason,
      ),
    ),
  ),
);
router.post(
  '/groups/:groupId/prayer-requests/:requestId/reject',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await prayerRequests.review(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.requestId, 'requestId'),
        req.auth,
        false,
        req.body?.reason,
      ),
    ),
  ),
);
router.post(
  '/groups/:groupId/prayer-requests/:requestId/fulfill',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await prayerRequests.fulfill(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.requestId, 'requestId'),
        req.auth,
      ),
    ),
  ),
);
router.post(
  '/groups/:groupId/prayer-requests/:requestId/close',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await prayerRequests.close(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.requestId, 'requestId'),
        req.auth,
      ),
    ),
  ),
);
router.put(
  '/groups/:groupId/schedule',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await schedule.replaceGroupSchedule(v.id(req.params.groupId, 'groupId'), req.auth, req.body)),
  ),
);
router.patch(
  '/groups/:groupId',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await groups.updateGroup(v.id(req.params.groupId, 'groupId'), req.auth, req.body)),
  ),
);
router.patch(
  '/groups/:groupId/settings',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await groups.updateGroupSettings(v.id(req.params.groupId, 'groupId'), req.auth, req.body)),
  ),
);
router.delete(
  '/groups/:groupId',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await groups.changeGroupStatus(v.id(req.params.groupId, 'groupId'), req.auth, 'DELETED', req.body)),
  ),
);
router.post(
  '/groups/:groupId/archive',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await groups.changeGroupStatus(v.id(req.params.groupId, 'groupId'), req.auth, 'ARCHIVED', req.body)),
  ),
);
router.post(
  '/groups/:groupId/restore',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await groups.changeGroupStatus(v.id(req.params.groupId, 'groupId'), req.auth, 'ACTIVE', req.body)),
  ),
);

for (const kind of ['avatar', 'cover']) {
  router.get(
    `/groups/:groupId/${kind}`,
    optionalAuthenticate,
    asyncHandler(async (req, res) =>
      ok(res, req, await attachments.groupAssetDownload(v.id(req.params.groupId, 'groupId'), req.auth, kind)),
    ),
  );
  router.post(
    `/groups/:groupId/${kind}/upload-url`,
    authenticate,
    asyncHandler(async (req, res) =>
      ok(res, req, await attachments.prepareGroupAsset(v.id(req.params.groupId, 'groupId'), req.auth, kind, req.body)),
    ),
  );
  router.post(
    `/groups/:groupId/${kind}/confirm`,
    authenticate,
    asyncHandler(async (req, res) =>
      ok(res, req, await attachments.confirmGroupAsset(v.id(req.params.groupId, 'groupId'), req.auth, kind, req.body)),
    ),
  );
  router.delete(
    `/groups/:groupId/${kind}`,
    authenticate,
    asyncHandler(async (req, res) => {
      await attachments.deleteGroupAsset(v.id(req.params.groupId, 'groupId'), req.auth, kind);
      res.status(204).end();
    }),
  );
}

router.get(
  '/groups/:groupId/members',
  authenticate,
  asyncHandler(async (req, res) => {
    const data = await groups.listMembers(v.id(req.params.groupId, 'groupId'), req.auth, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.get(
  '/groups/:groupId/membership',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await groups.getMembership(v.id(req.params.groupId, 'groupId'), req.auth.actorUserId)),
  ),
);
router.get(
  '/groups/:groupId/prayer-review-access',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await groups.getPrayerReviewAccess(v.id(req.params.groupId, 'groupId'), req.auth)),
  ),
);
router.post(
  '/groups/:groupId/join',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await groups.joinGroup(v.id(req.params.groupId, 'groupId'), req.auth.actorUserId)),
  ),
);
router.delete(
  '/groups/:groupId/membership',
  authenticate,
  asyncHandler(async (req, res) => {
    await groups.leaveGroup(v.id(req.params.groupId, 'groupId'), req.auth.actorUserId);
    res.status(204).end();
  }),
);
router.patch(
  '/groups/:groupId/members/:userId/role',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await groups.changeMemberRole(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.userId, 'userId'),
        req.auth,
        req.body.role,
        req.body.reason,
      ),
    ),
  ),
);
router.patch(
  '/groups/:groupId/members/:userId/permissions',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await changePermissions(v.id(req.params.groupId, 'groupId'), v.id(req.params.userId, 'userId'), req.auth, req.body),
    ),
  ),
);
router.patch(
  '/groups/:groupId/members/:userId/publishing',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await groups.changeMemberPublishing(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.userId, 'userId'),
        req.auth,
        req.body.canPublish,
      ),
    ),
  ),
);
router.patch(
  '/groups/:groupId/members/:userId/prayer-permission',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await groups.changeMemberPrayerPermission(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.userId, 'userId'),
        req.auth,
        req.body.canCreatePrayer,
      ),
    ),
  ),
);
router.patch(
  '/groups/:groupId/members/:userId/settings-permission',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await groups.changeMemberSettingsPermission(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.userId, 'userId'),
        req.auth,
        req.body.canManageSettings,
      ),
    ),
  ),
);
router.patch(
  '/groups/:groupId/members/:userId/schedule-permission',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await groups.changeMemberSchedulePermission(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.userId, 'userId'),
        req.auth,
        req.body.canEditSchedule,
      ),
    ),
  ),
);
router.post(
  '/groups/:groupId/members/:userId/block',
  authenticate,
  asyncHandler(async (req, res) => {
    ok(
      res,
      req,
      await groups.changeMemberStatus(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.userId, 'userId'),
        req.auth,
        'BLOCKED',
        v.reason(req.body?.reason),
      ),
    );
  }),
);
router.post(
  '/groups/:groupId/members/:userId/unblock',
  authenticate,
  asyncHandler(async (req, res) => {
    ok(
      res,
      req,
      await groups.changeMemberStatus(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.userId, 'userId'),
        req.auth,
        'ACTIVE',
        v.reason(req.body?.reason),
      ),
    );
  }),
);
router.delete(
  '/groups/:groupId/members/:userId',
  authenticate,
  asyncHandler(async (req, res) => {
    ok(
      res,
      req,
      await groups.changeMemberStatus(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.userId, 'userId'),
        req.auth,
        'REMOVED',
        v.reason(req.body?.reason),
      ),
    );
  }),
);
router.post(
  '/groups/:groupId/transfer-ownership',
  authenticate,
  asyncHandler(async (req, res) => {
    await groups.transferOwnership(
      v.id(req.params.groupId, 'groupId'),
      v.id(req.body.userId, 'userId'),
      req.auth,
      req.body.reason,
    );
    res.status(204).end();
  }),
);
router.get(
  '/groups/:groupId/member-events',
  authenticate,
  asyncHandler(async (req, res) => {
    const data = await groups.listMemberEvents(v.id(req.params.groupId, 'groupId'), req.auth, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);

router.post(
  '/groups/:groupId/join-requests',
  authenticate,
  asyncHandler(async (req, res) =>
    res
      .status(201)
      .json(
        success(
          req,
          await groups.createJoinRequest(v.id(req.params.groupId, 'groupId'), req.auth.actorUserId, req.body),
        ),
      ),
  ),
);
router.get(
  '/groups/:groupId/join-requests',
  authenticate,
  asyncHandler(async (req, res) => {
    const data = await groups.listJoinRequests(v.id(req.params.groupId, 'groupId'), req.auth, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.get(
  '/join-requests/my',
  authenticate,
  asyncHandler(async (req, res) => {
    const data = await groups.listMyJoinRequests(req.auth.actorUserId, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.delete(
  '/groups/:groupId/join-requests/:requestId',
  authenticate,
  asyncHandler(async (req, res) => {
    await groups.cancelJoinRequest(
      v.id(req.params.groupId, 'groupId'),
      v.id(req.params.requestId, 'requestId'),
      req.auth.actorUserId,
    );
    res.status(204).end();
  }),
);
router.post(
  '/groups/:groupId/join-requests/:requestId/approve',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await groups.reviewJoinRequest(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.requestId, 'requestId'),
        req.auth,
        true,
        req.body.reason,
      ),
    ),
  ),
);
router.post(
  '/groups/:groupId/join-requests/:requestId/reject',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await groups.reviewJoinRequest(
        v.id(req.params.groupId, 'groupId'),
        v.id(req.params.requestId, 'requestId'),
        req.auth,
        false,
        req.body.reason,
      ),
    ),
  ),
);

router.get(
  '/groups/:groupId/invitations',
  authenticate,
  asyncHandler(async (req, res) => {
    const data = await groups.listInvitations(v.id(req.params.groupId, 'groupId'), req.auth, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.post(
  '/groups/:groupId/invitations',
  authenticate,
  asyncHandler(async (req, res) =>
    res
      .status(201)
      .json(success(req, await groups.createInvitation(v.id(req.params.groupId, 'groupId'), req.auth, req.body))),
  ),
);
router.delete(
  '/groups/:groupId/invitations/:invitationId',
  authenticate,
  asyncHandler(async (req, res) => {
    await groups.revokeInvitation(
      v.id(req.params.groupId, 'groupId'),
      v.id(req.params.invitationId, 'invitationId'),
      req.auth,
    );
    res.status(204).end();
  }),
);
router.post(
  '/group-invitations/accept',
  authenticate,
  asyncHandler(async (req, res) => ok(res, req, await groups.acceptInvitation(req.auth.actorUserId, req.body.token))),
);

module.exports = router;
