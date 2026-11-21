const express = require('express');
const moderation = require('../../services/moderation-service');
const conversations = require('../../services/conversations-service');
const groups = require('../../services/groups-service');
const { authenticate, requirePermission } = require('../../middleware/auth');
const asyncHandler = require('../../utils/async-handler');
const { success } = require('../../utils/json');
const v = require('../../utils/validation');
const settings = require('../../config/settings');

const router = express.Router();
const ok = (res, req, data, meta) => res.json(success(req, data, meta));
router.use((req, _res, next) =>
  !settings.features.reports && /^\/admin\/reports(?:\/|$)/.test(req.path) ? next('router') : next(),
);
router.use(authenticate);

router.get(
  '/admin/groups',
  requirePermission('community.groups.read'),
  asyncHandler(async (req, res) => {
    const data = await moderation.listAdminGroups(req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.post(
  '/admin/groups',
  requirePermission('community.groups.create'),
  asyncHandler(async (req, res) =>
    res.status(201).json(success(req, await groups.createChurchGroup(req.auth, req.body))),
  ),
);
router.get(
  '/admin/groups/:groupId',
  requirePermission('community.groups.read'),
  asyncHandler(async (req, res) => ok(res, req, await moderation.getAdminGroup(v.id(req.params.groupId, 'groupId')))),
);
router.patch(
  '/admin/groups/:groupId/timezone',
  requirePermission('community.groups.moderate'),
  asyncHandler(async (req, res) =>
    ok(res, req, await groups.updateGroupTimezoneByAdmin(v.id(req.params.groupId, 'groupId'), req.auth, req.body)),
  ),
);

router.get(
  '/admin/posts',
  requirePermission('community.content.moderate'),
  asyncHandler(async (req, res) => {
    const data = await moderation.listAdminPosts(req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);

const groupActions = [
  ['post', 'suspend', 'SUSPEND', 'community.groups.moderate'],
  ['post', 'unsuspend', 'UNSUSPEND', 'community.groups.moderate'],
  ['post', 'archive', 'ARCHIVE', 'community.groups.moderate'],
  ['delete', null, 'DELETE', 'community.groups.delete'],
];
for (const [method, suffix, action, permission] of groupActions) {
  const path = suffix ? `/admin/groups/:groupId/${suffix}` : '/admin/groups/:groupId';
  router[method](
    path,
    requirePermission(permission),
    asyncHandler(async (req, res) => {
      await moderation.moderateTarget('GROUP', v.id(req.params.groupId, 'groupId'), action, req.auth, req.body?.reason);
      ok(res, req, { status: 'ok' });
    }),
  );
}

for (const [resource, targetType, permission] of [
  ['posts', 'POST', 'community.content.moderate'],
  ['comments', 'COMMENT', 'community.content.moderate'],
  ['messages', 'MESSAGE', 'community.messages.moderate'],
]) {
  const idName = `${resource.slice(0, -1)}Id`;
  router.post(
    `/admin/${resource}/:${idName}/hide`,
    requirePermission(permission),
    asyncHandler(async (req, res) => {
      await moderation.moderateTarget(targetType, v.id(req.params[idName], idName), 'HIDE', req.auth, req.body.reason);
      ok(res, req, { status: 'ok' });
    }),
  );
  router.post(
    `/admin/${resource}/:${idName}/restore`,
    requirePermission(permission),
    asyncHandler(async (req, res) => {
      await moderation.moderateTarget(
        targetType,
        v.id(req.params[idName], idName),
        'RESTORE',
        req.auth,
        req.body.reason,
      );
      ok(res, req, { status: 'ok' });
    }),
  );
}

router.post(
  '/admin/groups/:groupId/members/:userId/block',
  requirePermission('community.members.moderate'),
  asyncHandler(async (req, res) => {
    await moderation.moderateMember(
      v.id(req.params.groupId, 'groupId'),
      v.id(req.params.userId, 'userId'),
      req.auth,
      'BLOCKED',
      'BLOCK',
      req.body.reason,
    );
    ok(res, req, { status: 'ok' });
  }),
);
router.delete(
  '/admin/groups/:groupId/members/:userId',
  requirePermission('community.members.moderate'),
  asyncHandler(async (req, res) => {
    await moderation.moderateMember(
      v.id(req.params.groupId, 'groupId'),
      v.id(req.params.userId, 'userId'),
      req.auth,
      'REMOVED',
      'REMOVE_MEMBER',
      req.body?.reason,
    );
    ok(res, req, { status: 'ok' });
  }),
);

router.get(
  '/admin/reports',
  requirePermission('community.reports.read'),
  asyncHandler(async (req, res) => {
    const data = await moderation.listModerationQueue(req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.get(
  '/admin/reports/:reportId',
  requirePermission('community.reports.read'),
  asyncHandler(async (req, res) =>
    ok(res, req, await moderation.getReport(v.id(req.params.reportId, 'reportId'), req.auth, true)),
  ),
);
router.post(
  '/admin/reports/:reportId/assign',
  requirePermission('community.reports.review'),
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await moderation.assignReport(
        v.id(req.params.reportId, 'reportId'),
        req.auth,
        req.body.assignedToUserId ? v.id(req.body.assignedToUserId, 'assignedToUserId') : req.auth.actorUserId,
      ),
    ),
  ),
);
router.post(
  '/admin/reports/:reportId/unassign',
  requirePermission('community.reports.review'),
  asyncHandler(async (req, res) =>
    ok(res, req, await moderation.assignReport(v.id(req.params.reportId, 'reportId'), req.auth, null)),
  ),
);
router.post(
  '/admin/reports/:reportId/start-review',
  requirePermission('community.reports.review'),
  asyncHandler(async (req, res) =>
    ok(res, req, await moderation.startReportReview(v.id(req.params.reportId, 'reportId'), req.auth)),
  ),
);
router.post(
  '/admin/reports/:reportId/resolve',
  requirePermission('community.reports.review'),
  asyncHandler(async (req, res) =>
    ok(res, req, await moderation.finishReport(v.id(req.params.reportId, 'reportId'), req.auth, true, req.body)),
  ),
);
router.post(
  '/admin/reports/:reportId/reject',
  requirePermission('community.reports.review'),
  asyncHandler(async (req, res) =>
    ok(res, req, await moderation.finishReport(v.id(req.params.reportId, 'reportId'), req.auth, false, req.body)),
  ),
);
router.get(
  '/admin/moderation-events',
  requirePermission('community.audit.read'),
  asyncHandler(async (req, res) => {
    const data = await moderation.listModerationEvents(req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);

router.get(
  '/admin/support/conversations',
  requirePermission('support.read'),
  asyncHandler(async (req, res) => {
    const data = await conversations.listSupportQueue(req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.get(
  '/admin/support/conversations/:conversationId',
  requirePermission('support.read'),
  asyncHandler(async (req, res) =>
    ok(res, req, await conversations.getSupportForAdmin(v.id(req.params.conversationId, 'conversationId'))),
  ),
);
router.post(
  '/admin/support/conversations/:conversationId/assign',
  requirePermission('support.assign'),
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await conversations.assignSupportConversation(
        v.id(req.params.conversationId, 'conversationId'),
        req.auth,
        req.body.assignedToUserId ? v.id(req.body.assignedToUserId, 'assignedToUserId') : req.auth.actorUserId,
      ),
    ),
  ),
);
router.post(
  '/admin/support/conversations/:conversationId/messages',
  requirePermission('support.reply'),
  asyncHandler(async (req, res) =>
    res.status(201).json(
      success(
        req,
        await conversations.sendMessage(v.id(req.params.conversationId, 'conversationId'), req.auth, req.body, {
          type: 'SUPPORT',
          agent: true,
        }),
      ),
    ),
  ),
);
router.patch(
  '/admin/support/conversations/:conversationId/status',
  requirePermission('support.manage'),
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await conversations.transitionSupportConversation(
        v.id(req.params.conversationId, 'conversationId'),
        req.auth,
        v.enumValue(req.body.status, 'status', Object.keys(conversations.SUPPORT_TRANSITIONS)),
        req.body.reason,
      ),
    ),
  ),
);
router.post(
  '/admin/support/conversations/:conversationId/close',
  requirePermission('support.manage'),
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await conversations.transitionSupportConversation(
        v.id(req.params.conversationId, 'conversationId'),
        req.auth,
        'CLOSED',
        req.body.reason,
      ),
    ),
  ),
);

module.exports = router;
