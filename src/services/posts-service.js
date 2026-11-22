const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');
const v = require('../utils/validation');
const { moderateUserText } = require('../utils/user-text');
const { page, result } = require('../utils/pagination');
const { isOwner, requireGroupVisible, requireGroupMember, requireGroupOwner } = require('./access');
const { hasPermission } = require('../middleware/auth');
const eventPublisher = require('../integrations/event-publisher');
const attachmentsService = require('./attachments-service');
const {
  PUBLIC_POST_SELECT,
  PUBLIC_COMMENT_SELECT,
  publicPostWhere,
  publicCommentWhere,
  groupVisibilityWhere,
  mapPost,
  mapComment,
  loadProfileMap,
  isActiveAuth,
} = require('./public-content-policy');

function cursorWhere(cursor) {
  return cursor ? { id: { lt: cursor.id } } : {};
}

async function loadLikedPostIds(auth, postIds) {
  if (!isActiveAuth(auth) || !postIds.length) return new Set();
  const rows = await prisma.postLike.findMany({
    where: { userId: auth.actorUserId, postId: { in: postIds } },
    select: { postId: true },
  });
  return new Set(rows.map((row) => String(row.postId)));
}

async function mapPostsForViewer(rows, auth) {
  const postIds = rows.map((row) => row.id);
  const [profiles, likedPostIds] = await Promise.all([
    loadProfileMap(rows.map((row) => row.authorUserId)),
    loadLikedPostIds(auth, postIds),
  ]);
  return rows.map((row) => mapPost(row, profiles, likedPostIds.has(String(row.id))));
}

async function listFeed(auth, query) {
  const pagination = page(query);
  const rows = await prisma.post.findMany({
    where: { ...publicPostWhere(auth), ...cursorWhere(pagination.cursor) },
    orderBy: { id: 'desc' },
    take: pagination.take,
    select: PUBLIC_POST_SELECT,
  });
  const paged = result(rows, pagination.limit);
  return { ...paged, items: await mapPostsForViewer(paged.items, auth) };
}

async function listGroupPosts(groupId, auth, query) {
  const pagination = page(query);
  const group = await prisma.group.findFirst({
    where: { id: groupId, ...groupVisibilityWhere(auth) },
    select: { id: true },
  });
  if (!group) throw errors.notFound();
  const rows = await prisma.post.findMany({
    where: { groupId, ...publicPostWhere(auth), ...cursorWhere(pagination.cursor) },
    orderBy: { id: 'desc' },
    take: pagination.take,
    select: PUBLIC_POST_SELECT,
  });
  const paged = result(rows, pagination.limit);
  return { ...paged, items: await mapPostsForViewer(paged.items, auth) };
}

async function getPost(postId, auth) {
  const post = await prisma.post.findFirst({
    where: { id: postId, ...publicPostWhere(auth) },
    select: PUBLIC_POST_SELECT,
  });
  if (!post) throw errors.notFound();
  return (await mapPostsForViewer([post], auth))[0];
}

async function setPostLike(postId, auth, liked) {
  const shouldLike = v.boolean(liked, 'liked');
  const post = await prisma.post.findFirst({
    where: { id: postId, ...publicPostWhere(auth) },
    select: { id: true },
  });
  if (!post) throw errors.notFound();

  if (shouldLike) {
    await prisma.postLike.upsert({
      where: { postId_userId: { postId, userId: auth.actorUserId } },
      create: { postId, userId: auth.actorUserId },
      update: {},
    });
  } else {
    await prisma.postLike.deleteMany({ where: { postId, userId: auth.actorUserId } });
  }

  return { liked: shouldLike, likeCount: await prisma.postLike.count({ where: { postId } }) };
}

async function createPost(groupId, auth, body) {
  v.object(body);
  await requireGroupOwner(prisma, groupId, auth);
  return prisma.$transaction(async (tx) => {
    const post = await tx.post.create({
      data: {
        groupId,
        authorUserId: auth.actorUserId,
        title: moderateUserText(v.string(body.title, 'title', { min: 1, max: 200 }), 'title'),
        body: moderateUserText(v.string(body.body, 'body', { min: 1, max: 50000 }), 'body'),
      },
    });
    await eventPublisher.record(tx, 'community.post.published.v1', {
      postId: String(post.id),
      groupId: String(groupId),
    });
    return post;
  });
}

async function updatePost(postId, auth, body) {
  v.object(body);
  const post = await prisma.post.findUnique({ where: { id: postId } });
  if (!post || post.authorUserId !== auth.actorUserId || post.status !== 'PUBLISHED') throw errors.notFound();
  const data = { editedAt: new Date() };
  if ('title' in body) data.title = moderateUserText(v.string(body.title, 'title', { min: 1, max: 200 }), 'title');
  if ('body' in body) data.body = moderateUserText(v.string(body.body, 'body', { min: 1, max: 50000 }), 'body');
  if (Object.keys(data).length === 1) throw errors.badRequest('EMPTY_UPDATE', 'Нет полей для изменения');
  return prisma.post.update({ where: { id: postId }, data });
}

async function changePostStatus(postId, auth, status, reason) {
  const post = await prisma.post.findUnique({ where: { id: postId } });
  if (!post) throw errors.notFound();
  await requireGroupVisible(prisma, post.groupId, auth);
  // The PHP group screen exposed post deletion only to the administrator.
  // Group ownership is enough to publish, but it is not an implicit
  // delete-any permission.
  const canDelete = hasPermission(auth, 'community.content.delete_any');
  const canModerate = canDelete || hasPermission(auth, 'community.content.moderate');
  if (status === 'DELETED' && !canDelete) throw errors.notFound();
  if (!canModerate) throw errors.notFound();
  if (post.status === status) return post;
  if (status === 'PUBLISHED' && !['DELETED', 'HIDDEN'].includes(post.status)) throw errors.conflict('STATE_CONFLICT');
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const updated = await tx.post.update({
      where: { id: postId },
      data: {
        status,
        statusChangedByUserId: auth.actorUserId,
        statusChangedAt: now,
        statusReason: reason,
        deletedAt: status === 'DELETED' ? now : null,
      },
    });
    if (status === 'DELETED') {
      await attachmentsService.markResourceObjectsForCleanup(tx, 'POST', postId, 'post_deleted');
      await eventPublisher.record(tx, 'community.post.deleted.v1', {
        postId: String(postId),
        groupId: String(post.groupId),
      });
    }
    if (status === 'PUBLISHED') {
      await attachmentsService.restoreResourceObjects(tx, 'POST', postId);
      await eventPublisher.record(tx, 'community.post.published.v1', {
        postId: String(postId),
        groupId: String(post.groupId),
      });
    }
    return updated;
  });
}

async function setPostCommentsHidden(postId, auth, hidden) {
  const commentsHidden = v.boolean(hidden, 'hidden');
  const post = await prisma.post.findUnique({ where: { id: postId } });
  if (!post || post.status !== 'PUBLISHED' || post.deletedAt) throw errors.notFound();
  const context = await requireGroupVisible(prisma, post.groupId, auth);
  const canModerate = isOwner(context.member) || hasPermission(auth, 'community.content.moderate');
  if (!canModerate) throw errors.notFound();
  if (post.commentsHidden === commentsHidden) return post;
  return prisma.post.update({
    where: { id: postId },
    data: { commentsHidden },
  });
}

async function listComments(postId, auth, query) {
  const visiblePost = await prisma.post.findFirst({
    where: { id: postId, ...publicPostWhere(auth) },
    select: { id: true, commentsHidden: true },
  });
  if (!visiblePost) throw errors.notFound();
  const pagination = page(query);
  if (visiblePost.commentsHidden) return { items: [], nextCursor: null };
  const rows = await prisma.postComment.findMany({
    where: { ...publicCommentWhere(postId, auth), ...cursorWhere(pagination.cursor) },
    orderBy: { id: 'desc' },
    take: pagination.take,
    select: PUBLIC_COMMENT_SELECT,
  });
  const paged = result(rows, pagination.limit);
  const profiles = await loadProfileMap(paged.items.map((row) => row.authorUserId));
  return { ...paged, items: paged.items.map((row) => mapComment(row, profiles)) };
}

async function createComment(postId, auth, body) {
  v.object(body);
  if (body.website) throw errors.unprocessable('BOT_DETECTED', 'Запрос отклонён');
  const post = await prisma.post.findUnique({ where: { id: postId }, include: { group: true } });
  if (
    !post ||
    post.status !== 'PUBLISHED' ||
    post.group.status !== 'ACTIVE' ||
    !post.group.allowComments ||
    post.commentsHidden
  )
    throw errors.notFound();
  await requireGroupMember(prisma, post.groupId, auth);
  return prisma.$transaction(async (tx) => {
    const comment = await tx.postComment.create({
      data: { postId, authorUserId: auth.actorUserId, body: moderateUserText(v.string(body.body, 'body', { min: 1, max: 5000 }), 'body') },
    });
    await eventPublisher.record(tx, 'community.comment.created', {
      commentId: String(comment.id),
      postId: String(postId),
      actorUserId: String(auth.actorUserId),
    });
    return comment;
  });
}

async function updateComment(commentId, auth, body) {
  v.object(body);
  const comment = await prisma.postComment.findUnique({ where: { id: commentId } });
  if (!comment || comment.authorUserId !== auth.actorUserId || comment.status !== 'PUBLISHED') throw errors.notFound();
  return prisma.postComment.update({
    where: { id: commentId },
    data: { body: moderateUserText(v.string(body.body, 'body', { min: 1, max: 5000 }), 'body'), editedAt: new Date() },
  });
}

async function changeCommentStatus(commentId, auth, status, reason) {
  const comment = await prisma.postComment.findUnique({ where: { id: commentId }, include: { post: true } });
  if (!comment) throw errors.notFound();
  const context = await requireGroupVisible(prisma, comment.post.groupId, auth);
  const canModerate = isOwner(context.member) || hasPermission(auth, 'community.content.delete_any');
  // PHP allowed the group owner (or administrator) to remove comments; an
  // ordinary member could not delete even their own comment from this flow.
  if (!canModerate) throw errors.notFound();
  const now = new Date();
  return prisma.postComment.update({
    where: { id: commentId },
    data: {
      status,
      statusChangedByUserId: auth.actorUserId,
      statusChangedAt: now,
      statusReason: reason,
      deletedAt: status === 'DELETED' ? now : null,
    },
  });
}

module.exports = {
  listFeed,
  listGroupPosts,
  getPost,
  setPostLike,
  createPost,
  updatePost,
  changePostStatus,
  setPostCommentsHidden,
  listComments,
  createComment,
  updateComment,
  changeCommentStatus,
};
