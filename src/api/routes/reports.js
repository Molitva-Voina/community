const express = require('express');
const moderation = require('../../services/moderation-service');
const { authenticate } = require('../../middleware/auth');
const asyncHandler = require('../../utils/async-handler');
const { success } = require('../../utils/json');
const v = require('../../utils/validation');

const router = express.Router();
router.use(authenticate);
router.post(
  '/reports',
  asyncHandler(async (req, res) =>
    res.status(201).json(success(req, await moderation.createReport(req.auth, req.body))),
  ),
);
router.get(
  '/reports/my',
  asyncHandler(async (req, res) => {
    const data = await moderation.listMyReports(req.auth.actorUserId, req.query);
    res.json(success(req, data.items, { nextCursor: data.nextCursor }));
  }),
);
router.get(
  '/reports/:reportId',
  asyncHandler(async (req, res) =>
    res.json(success(req, await moderation.getReport(v.id(req.params.reportId, 'reportId'), req.auth))),
  ),
);
module.exports = router;
