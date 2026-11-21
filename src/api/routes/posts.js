const express = require('express');
const posts = require('../../services/posts-service');
const attachments = require('../../services/attachments-service');
const { authenticate, optionalAuthenticate } = require('../../middleware/auth');
const asyncHandler = require('../../utils/async-handler');
const { success } = require('../../utils/json');
const v = require('../../utils/validation');

const router = express.Router();
const ok = (res, req, data, meta) => res.json(success(req, data, meta));
router.get(
  '/feed',
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const data = await posts.listFeed(req.auth, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.get(
  '/groups/:groupId/posts',
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const data = await posts.listGroupPosts(v.id(req.params.groupId, 'groupId'), req.auth, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.post(
  '/groups/:groupId/posts',
  authenticate,
  asyncHandler(async (req, res) =>
    res.status(201).json(success(req, await posts.createPost(v.id(req.params.groupId, 'groupId'), req.auth, req.body))),
  ),
);
router.get(
  '/posts/:postId',
  optionalAuthenticate,
  asyncHandler(async (req, res) => ok(res, req, await posts.getPost(v.id(req.params.postId, 'postId'), req.auth))),
);
router.patch(
  '/posts/:postId',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await posts.updatePost(v.id(req.params.postId, 'postId'), req.auth, req.body)),
  ),
);
router.delete(
  '/posts/:postId',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await posts.changePostStatus(v.id(req.params.postId, 'postId'), req.auth, 'DELETED', req.body?.reason),
    ),
  ),
);
router.post(
  '/posts/:postId/hide',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await posts.changePostStatus(v.id(req.params.postId, 'postId'), req.auth, 'HIDDEN', req.body?.reason),
    ),
  ),
);
router.post(
  '/posts/:postId/restore',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await posts.changePostStatus(v.id(req.params.postId, 'postId'), req.auth, 'PUBLISHED', req.body?.reason),
    ),
  ),
);
router.patch(
  '/posts/:postId/comments-visibility',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await posts.setPostCommentsHidden(v.id(req.params.postId, 'postId'), req.auth, req.body?.hidden)),
  ),
);
router.put(
  '/posts/:postId/like',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await posts.setPostLike(v.id(req.params.postId, 'postId'), req.auth, req.body?.liked)),
  ),
);
router.post(
  '/posts/:postId/attachments/upload-url',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await attachments.preparePostAttachment(v.id(req.params.postId, 'postId'), req.auth, req.body)),
  ),
);
router.post(
  '/posts/:postId/attachments',
  authenticate,
  asyncHandler(async (req, res) =>
    res
      .status(201)
      .json(
        success(req, await attachments.confirmPostAttachment(v.id(req.params.postId, 'postId'), req.auth, req.body)),
      ),
  ),
);
router.delete(
  '/posts/:postId/attachments/:attachmentId',
  authenticate,
  asyncHandler(async (req, res) => {
    await attachments.deletePostAttachment(
      v.id(req.params.postId, 'postId'),
      v.id(req.params.attachmentId, 'attachmentId'),
      req.auth,
    );
    res.status(204).end();
  }),
);
router.get(
  '/posts/:postId/attachments/:attachmentId/download-url',
  optionalAuthenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await attachments.postAttachmentDownload(
        v.id(req.params.postId, 'postId'),
        v.id(req.params.attachmentId, 'attachmentId'),
        req.auth,
      ),
    ),
  ),
);
router.get(
  '/posts/:postId/comments',
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const data = await posts.listComments(v.id(req.params.postId, 'postId'), req.auth, req.query);
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.post(
  '/posts/:postId/comments',
  authenticate,
  asyncHandler(async (req, res) =>
    res
      .status(201)
      .json(success(req, await posts.createComment(v.id(req.params.postId, 'postId'), req.auth, req.body))),
  ),
);
router.patch(
  '/comments/:commentId',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(res, req, await posts.updateComment(v.id(req.params.commentId, 'commentId'), req.auth, req.body)),
  ),
);
router.delete(
  '/comments/:commentId',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await posts.changeCommentStatus(v.id(req.params.commentId, 'commentId'), req.auth, 'DELETED', req.body?.reason),
    ),
  ),
);
router.post(
  '/comments/:commentId/restore',
  authenticate,
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await posts.changeCommentStatus(v.id(req.params.commentId, 'commentId'), req.auth, 'PUBLISHED', req.body?.reason),
    ),
  ),
);
module.exports = router;
