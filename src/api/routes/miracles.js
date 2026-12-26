const express = require('express');
const miracles = require('../../services/miracles-service');
const { authenticate } = require('../../middleware/auth');
const asyncHandler = require('../../utils/async-handler');
const { success } = require('../../utils/json');
const v = require('../../utils/validation');

const router = express.Router();
const ok = (res, req, data, meta) => res.json(success(req, data, meta));

router.get(
  '/miracles',
  asyncHandler(async (req, res) => {
    const data = await miracles.listPublic(req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.get(
  '/miracles/my',
  authenticate,
  asyncHandler(async (req, res) => {
    const data = await miracles.listMine(req.auth, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.get(
  '/miracles/cards',
  asyncHandler(async (req, res) => {
    const data = await miracles.listCards(req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.get(
  '/miracles/:miracleId',
  asyncHandler(async (req, res) => ok(res, req, await miracles.getPublished(v.id(req.params.miracleId, 'miracleId')))),
);
router.post(
  '/miracles/:miracleId/read',
  asyncHandler(async (req, res) => ok(res, req, await miracles.recordRead(v.id(req.params.miracleId, 'miracleId')))),
);
router.patch(
  '/admin/miracles/:miracleId/tags',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await miracles.updateTags(v.id(req.params.miracleId, 'miracleId'), req.auth, req.body)),
  ),
);
router.post(
  '/miracles',
  authenticate,
  asyncHandler(async (req, res) => res.status(201).json(success(req, await miracles.create(req.auth, req.body)))),
);
router.delete(
  '/miracles/:miracleId',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await miracles.remove(v.id(req.params.miracleId, 'miracleId'), req.auth, req.body?.reason)),
  ),
);
router.get(
  '/admin/miracles/moderation',
  authenticate,
  asyncHandler(async (req, res) => {
    const data = await miracles.listModeration(req.auth, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.post(
  '/admin/miracles/import',
  authenticate,
  asyncHandler(async (req, res) =>
    res.status(201).json(success(req, await miracles.importPublished(req.auth, req.body))),
  ),
);
for (const [suffix, approved] of [
  ['approve', true],
  ['reject', false],
]) {
  router.post(
    `/admin/miracles/:miracleId/${suffix}`,
    authenticate,
    asyncHandler(async (req, res) =>
      ok(
        res,
        req,
        await miracles.review(v.id(req.params.miracleId, 'miracleId'), req.auth, approved, req.body?.reason),
      ),
    ),
  );
}

module.exports = router;
