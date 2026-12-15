const express = require('express');
const conversations = require('../../services/conversations-service');
const attachments = require('../../services/attachments-service');
const { authenticate } = require('../../middleware/auth');
const asyncHandler = require('../../utils/async-handler');
const { success } = require('../../utils/json');
const v = require('../../utils/validation');

const router = express.Router();
const ok = (res, req, data, meta) => res.json(success(req, data, meta));
router.use(authenticate);

router.get(
  '/conversations',
  asyncHandler(async (req, res) => {
    const data = await conversations.listUserConversations(
      req.auth.actorUserId,
      req.query,
      req.query.type === 'DIRECT' ? 'DIRECT' : undefined,
    );
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.post(
  '/conversations/direct',
  asyncHandler(async (req, res) => {
    const value = await conversations.getOrCreateDirectConversation(
      req.auth.actorUserId,
      v.id(req.body.userId, 'userId'),
    );
    res.status(value.created ? 201 : 200).json(success(req, value.conversation));
  }),
);
router.get(
  '/conversations/:conversationId',
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await conversations.getConversation(
        v.id(req.params.conversationId, 'conversationId'),
        req.auth.actorUserId,
        'DIRECT',
      ),
    ),
  ),
);
router.get(
  '/conversations/:conversationId/messages',
  asyncHandler(async (req, res) => {
    const data = await conversations.listMessages(
      v.id(req.params.conversationId, 'conversationId'),
      req.auth.actorUserId,
      req.query,
      'DIRECT',
    );
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.post(
  '/conversations/:conversationId/messages',
  asyncHandler(async (req, res) =>
    res.status(201).json(
      success(
        req,
        await conversations.sendMessage(v.id(req.params.conversationId, 'conversationId'), req.auth, req.body, {
          type: 'DIRECT',
        }),
      ),
    ),
  ),
);
router.patch(
  '/messages/:messageId',
  asyncHandler(async (req, res) =>
    ok(res, req, await conversations.editMessage(v.id(req.params.messageId, 'messageId'), req.auth, req.body)),
  ),
);
router.delete(
  '/messages/:messageId',
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await conversations.changeMessageStatus(
        v.id(req.params.messageId, 'messageId'),
        req.auth,
        'DELETED',
        req.body?.reason,
      ),
    ),
  ),
);
router.post(
  '/conversations/:conversationId/read',
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await conversations.markConversationRead(v.id(req.params.conversationId, 'conversationId'), req.auth.actorUserId),
    ),
  ),
);
router.post(
  '/conversations/:conversationId/mute',
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await conversations.muteConversation(
        v.id(req.params.conversationId, 'conversationId'),
        req.auth.actorUserId,
        v.date(req.body.mutedUntil, 'mutedUntil'),
      ),
    ),
  ),
);
router.delete(
  '/conversations/:conversationId/mute',
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await conversations.muteConversation(
        v.id(req.params.conversationId, 'conversationId'),
        req.auth.actorUserId,
        null,
      ),
    ),
  ),
);
router.post(
  '/messages/:messageId/attachments/upload-url',
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await attachments.prepareMessageAttachment(v.id(req.params.messageId, 'messageId'), req.auth, req.body),
    ),
  ),
);
router.post(
  '/messages/:messageId/attachments',
  asyncHandler(async (req, res) =>
    res
      .status(201)
      .json(
        success(
          req,
          await attachments.confirmMessageAttachment(v.id(req.params.messageId, 'messageId'), req.auth, req.body),
        ),
      ),
  ),
);
router.delete(
  '/messages/:messageId/attachments/:attachmentId',
  asyncHandler(async (req, res) => {
    await attachments.deleteMessageAttachment(
      v.id(req.params.messageId, 'messageId'),
      v.id(req.params.attachmentId, 'attachmentId'),
      req.auth,
    );
    res.status(204).end();
  }),
);
router.get(
  '/messages/:messageId/attachments/:attachmentId/download-url',
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await attachments.messageAttachmentDownload(
        v.id(req.params.messageId, 'messageId'),
        v.id(req.params.attachmentId, 'attachmentId'),
        req.auth,
      ),
    ),
  ),
);

router.post(
  '/support/conversations',
  asyncHandler(async (req, res) =>
    res.status(201).json(success(req, await conversations.createSupportConversation(req.auth, req.body))),
  ),
);
router.get(
  '/support/conversations',
  asyncHandler(async (req, res) => {
    const data = await conversations.listUserConversations(req.auth.actorUserId, req.query, 'SUPPORT');
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.get(
  '/support/conversations/:conversationId',
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await conversations.getConversation(
        v.id(req.params.conversationId, 'conversationId'),
        req.auth.actorUserId,
        'SUPPORT',
      ),
    ),
  ),
);
router.get(
  '/support/conversations/:conversationId/messages',
  asyncHandler(async (req, res) => {
    const data = await conversations.listMessages(
      v.id(req.params.conversationId, 'conversationId'),
      req.auth.actorUserId,
      req.query,
      'SUPPORT',
    );
    ok(res, req, data.items, { nextCursor: data.nextCursor });
  }),
);
router.post(
  '/support/conversations/:conversationId/messages',
  asyncHandler(async (req, res) =>
    res.status(201).json(
      success(
        req,
        await conversations.sendMessage(v.id(req.params.conversationId, 'conversationId'), req.auth, req.body, {
          type: 'SUPPORT',
        }),
      ),
    ),
  ),
);
router.post(
  '/support/conversations/:conversationId/close',
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await conversations.userTransitionSupport(
        v.id(req.params.conversationId, 'conversationId'),
        req.auth,
        false,
        req.body.reason,
      ),
    ),
  ),
);
router.post(
  '/support/conversations/:conversationId/reopen',
  asyncHandler(async (req, res) =>
    ok(
      res,
      req,
      await conversations.userTransitionSupport(
        v.id(req.params.conversationId, 'conversationId'),
        req.auth,
        true,
        v.reason(req.body.reason),
      ),
    ),
  ),
);

module.exports = router;
