const { createHash, randomUUID } = require('node:crypto');
const sharp = require('sharp');
const prisma = require('../config/prisma');
const settings = require('../config/settings');
const storageClient = require('../integrations/storage-client');
const clamavClient = require('../integrations/clamav-client');
const { errors } = require('../errors/app-error');
const { hasPermission } = require('../middleware/auth');
const v = require('../utils/validation');
const { requireGroupOwner, requireGroupVisible, requireConversationMember } = require('./access');

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const ATTACHMENT_MIMES = new Set([
  ...IMAGE_MIMES,
  'application/pdf',
  'text/plain',
  'audio/mpeg',
  'audio/ogg',
  'video/mp4',
]);

function uploadInput(body, category) {
  v.object(body);
  if ('storageKey' in body || 'bucket' in body) {
    throw errors.badRequest('CLIENT_STORAGE_LOCATION_FORBIDDEN', 'bucket и storageKey назначаются сервером');
  }
  const mimeType = v.string(body.mimeType, 'mimeType', { min: 3, max: 150 }).toLowerCase();
  const sizeBytes = v.integer(body.sizeBytes, 'sizeBytes', { min: 1, max: Number.MAX_SAFE_INTEGER });
  const image = ['group-avatar', 'group-cover'].includes(category);
  const allowed = image ? IMAGE_MIMES : ATTACHMENT_MIMES;
  const max = image ? settings.storage.maxImageBytes : settings.storage.maxAttachmentBytes;
  if (!allowed.has(mimeType)) throw errors.unprocessable('MIME_NOT_ALLOWED', 'Тип файла не разрешён');
  if (sizeBytes > max) throw errors.unprocessable('FILE_TOO_LARGE', `Размер файла превышает ${max} байт`);
  return {
    originalName: v.string(body.originalName, 'originalName', { min: 1, max: 255 }),
    mimeType,
    sizeBytes,
    checksumSha256: v.checksum(body.checksumSha256),
    category,
  };
}

function sessionId(body) {
  v.object(body);
  const value = v.string(body.uploadSessionId, 'uploadSessionId', { min: 36, max: 36 });
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    v.fail('uploadSessionId', 'Ожидается UUID');
  }
  if ('storageKey' in body || 'bucket' in body) {
    throw errors.badRequest('CLIENT_STORAGE_LOCATION_FORBIDDEN', 'bucket и storageKey назначаются сервером');
  }
  return value;
}

async function ensureQuota(ownerUserId, resourceType, resourceId, sizeBytes, category) {
  const [stored, pending] = await Promise.all([
    prisma.storedObject.aggregate({
      where: { ownerUserId, status: { in: ['AVAILABLE', 'DELETE_PENDING'] } },
      _sum: { sizeBytes: true },
    }),
    prisma.uploadSession.aggregate({
      where: { ownerUserId, status: { in: ['PENDING', 'VERIFYING'] }, expiresAt: { gt: new Date() } },
      _sum: { expectedSizeBytes: true },
    }),
  ]);
  const used = BigInt(stored._sum.sizeBytes ?? 0) + BigInt(pending._sum.expectedSizeBytes ?? 0);
  if (used + BigInt(sizeBytes) > BigInt(settings.storage.maxTotalBytesPerUser)) {
    throw errors.unprocessable('STORAGE_QUOTA_EXCEEDED', 'Превышена квота файлов пользователя');
  }
  if (!category.startsWith('group-')) {
    const [attachedCount, openCount] = await Promise.all([
      prisma.storedObject.count({
        where: { resourceType, resourceId, status: { in: ['AVAILABLE', 'DELETE_PENDING'] } },
      }),
      prisma.uploadSession.count({
        where: {
          resourceType,
          resourceId,
          status: { in: ['PENDING', 'VERIFYING'] },
          expiresAt: { gt: new Date() },
        },
      }),
    ]);
    if (attachedCount + openCount >= settings.storage.maxFilesPerResource) {
      throw errors.unprocessable('FILE_COUNT_LIMIT', 'Превышено допустимое количество файлов');
    }
  }
}

async function createSession(ownerUserId, resourceType, resourceId, input) {
  await ensureQuota(ownerUserId, resourceType, resourceId, input.sizeBytes, input.category);
  const id = randomUUID();
  const objectKey = `tmp/${ownerUserId}/${id}`;
  const expiresAt = new Date(Date.now() + settings.storage.uploadTtlSeconds * 1000);
  await prisma.uploadSession.create({
    data: {
      id,
      ownerUserId,
      objectKey,
      category: input.category,
      resourceType,
      resourceId,
      originalName: input.originalName,
      expectedMimeType: input.mimeType,
      expectedSizeBytes: BigInt(input.sizeBytes),
      expectedChecksumSha256: input.checksumSha256,
      expiresAt,
    },
  });
  const signed = await storageClient.createUploadUrl({
    objectKey,
    mimeType: input.mimeType,
    checksumSha256: input.checksumSha256,
    category: input.category,
  });
  return { uploadSessionId: id, expiresAt, ...signed };
}

function detectMime(buffer) {
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  )
    return 'image/webp';
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'OggS') return 'audio/ogg';
  if (buffer.length >= 3 && buffer.subarray(0, 3).toString('ascii') === 'ID3') return 'audio/mpeg';
  if (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) return 'audio/mpeg';
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') return 'video/mp4';
  if (!buffer.includes(0) && !buffer.toString('utf8').includes('\uFFFD')) return 'text/plain';
  return null;
}

function extensionFor(mimeType) {
  return {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'application/pdf': 'pdf',
    'text/plain': 'txt',
    'audio/mpeg': 'mp3',
    'audio/ogg': 'ogg',
    'video/mp4': 'mp4',
  }[mimeType];
}

async function normalizeGroupImage(buffer, category) {
  try {
    const pipeline = sharp(buffer, { limitInputPixels: settings.storage.maxImagePixels, failOn: 'warning' }).rotate();
    const resized =
      category === 'group-avatar'
        ? pipeline.resize(settings.storage.avatarSize, settings.storage.avatarSize, { fit: 'cover' })
        : pipeline.resize(settings.storage.coverWidth, settings.storage.coverHeight, { fit: 'cover' });
    return { body: await resized.webp({ quality: 86 }).toBuffer(), mimeType: 'image/webp' };
  } catch {
    throw errors.unprocessable('IMAGE_INVALID', 'Изображение повреждено или превышает лимит пикселей');
  }
}

async function loadAndClaim(uploadSessionId, ownerUserId, resourceType, resourceId, category) {
  const session = await prisma.uploadSession.findUnique({ where: { id: uploadSessionId } });
  if (
    !session ||
    session.ownerUserId !== ownerUserId ||
    session.resourceType !== resourceType ||
    session.resourceId !== resourceId ||
    session.category !== category
  ) {
    throw errors.notFound();
  }
  if (session.expiresAt <= new Date()) throw errors.conflict('UPLOAD_SESSION_EXPIRED', 'Upload session истекла');
  if (session.status !== 'PENDING') throw errors.conflict('UPLOAD_SESSION_STATE', 'Upload session уже обработана');
  const claimed = await prisma.uploadSession.updateMany({
    where: { id: uploadSessionId, ownerUserId, status: 'PENDING', expiresAt: { gt: new Date() } },
    data: { status: 'VERIFYING', failureCode: null },
  });
  if (claimed.count !== 1) throw errors.conflict('UPLOAD_SESSION_STATE', 'Upload session уже обрабатывается');
  return session;
}

async function rejectSession(session, code, transient = false) {
  await prisma.uploadSession.update({
    where: { id: session.id },
    data: transient
      ? { status: 'PENDING', failureCode: code }
      : { status: 'REJECTED', failureCode: code, expiresAt: new Date() },
  });
  if (!transient) await storageClient.deleteObject(session.objectKey).catch(() => {});
}

async function verifyAndPromote(session) {
  try {
    const head = await storageClient.inspectObject(session.objectKey);
    const expectedSize = Number(session.expectedSizeBytes);
    if (head.sizeBytes !== expectedSize)
      throw errors.unprocessable('UPLOAD_SIZE_MISMATCH', 'Размер объекта не совпадает');
    if (head.mimeType !== session.expectedMimeType)
      throw errors.unprocessable('UPLOAD_MIME_MISMATCH', 'Content-Type объекта не совпадает');
    if (head.metadata.category !== session.category)
      throw errors.unprocessable('UPLOAD_METADATA_MISMATCH', 'Metadata объекта не совпадает');
    const buffer = await storageClient.readObject(session.objectKey, expectedSize);
    const detectedMime = detectMime(buffer);
    if (detectedMime !== session.expectedMimeType)
      throw errors.unprocessable('UPLOAD_MIME_MISMATCH', 'Фактический MIME не совпадает');
    const checksum = createHash('sha256').update(buffer).digest('hex');
    if (checksum !== session.expectedChecksumSha256) {
      throw errors.unprocessable('UPLOAD_CHECKSUM_MISMATCH', 'Checksum объекта не совпадает');
    }
    let scan;
    try {
      scan = await clamavClient.scan(buffer);
    } catch {
      await rejectSession(session, 'SCAN_UNAVAILABLE', true);
      throw errors.unavailable('MALWARE_SCANNER_UNAVAILABLE', 'Malware scanner недоступен');
    }
    if (!scan.clean) throw errors.unprocessable('MALWARE_DETECTED', 'Файл отклонён malware scanner');

    const normalized = session.category.startsWith('group-')
      ? await normalizeGroupImage(buffer, session.category)
      : { body: buffer, mimeType: detectedMime };
    const finalChecksum = createHash('sha256').update(normalized.body).digest('hex');
    const finalKey = `objects/${session.category}/${session.id}.${extensionFor(normalized.mimeType)}`;
    await prisma.uploadSession.update({ where: { id: session.id }, data: { finalObjectKey: finalKey } });
    await storageClient.putObject(finalKey, normalized.body, normalized.mimeType, {
      sha256: finalChecksum,
      category: session.category,
      'upload-session-id': session.id,
    });
    await storageClient.deleteObject(session.objectKey);
    return {
      objectKey: finalKey,
      mimeType: normalized.mimeType,
      sizeBytes: normalized.body.length,
      checksumSha256: finalChecksum,
    };
  } catch (error) {
    if (error.code === 'MALWARE_SCANNER_UNAVAILABLE') throw error;
    await rejectSession(session, error.code ?? 'UPLOAD_VERIFICATION_FAILED');
    if (error.statusCode) throw error;
    throw errors.unprocessable('UPLOAD_NOT_VERIFIED', 'Загруженный объект не прошёл проверку');
  }
}

function storedObjectData(session, verified) {
  return {
    uploadSessionId: session.id,
    objectKey: verified.objectKey,
    ownerUserId: session.ownerUserId,
    category: session.category,
    resourceType: session.resourceType,
    resourceId: session.resourceId,
    originalName: session.originalName,
    mimeType: verified.mimeType,
    sizeBytes: BigInt(verified.sizeBytes),
    checksumSha256: verified.checksumSha256,
  };
}

async function scheduleObjectCleanup(tx, storedObject, reason, availableAt = null) {
  if (!storedObject || storedObject.status === 'DELETED') return;
  const due = availableAt ?? new Date(Date.now() + settings.storage.retentionSeconds * 1000);
  await tx.storageCleanupJob.upsert({
    where: { storedObjectId: storedObject.id },
    create: { storedObjectId: storedObject.id, objectKey: storedObject.objectKey, reason, availableAt: due },
    update: { status: 'PENDING', reason, availableAt: due, leaseUntil: null, lastError: null, completedAt: null },
  });
  await tx.storedObject.update({ where: { id: storedObject.id }, data: { status: 'DELETE_PENDING' } });
}

async function markResourceObjectsForCleanup(tx, resourceType, resourceIds, reason) {
  const ids = Array.isArray(resourceIds) ? resourceIds : [resourceIds];
  const objects = await tx.storedObject.findMany({
    where: { resourceType, resourceId: { in: ids }, status: 'AVAILABLE' },
  });
  for (const object of objects) await scheduleObjectCleanup(tx, object, reason);
}

async function restoreResourceObjects(tx, resourceType, resourceId) {
  const objects = await tx.storedObject.findMany({
    where: { resourceType, resourceId, status: 'DELETE_PENDING' },
  });
  if (!objects.length) return;
  const ids = objects.map((object) => object.id);
  await tx.storageCleanupJob.updateMany({
    where: { storedObjectId: { in: ids }, status: { in: ['PENDING', 'PROCESSING'] } },
    data: { status: 'DONE', completedAt: new Date(), leaseUntil: null, lastError: 'cancelled_by_restore' },
  });
  await tx.storedObject.updateMany({ where: { id: { in: ids } }, data: { status: 'AVAILABLE' } });
}

async function markGroupObjectsForCleanup(tx, groupId, reason) {
  const posts = await tx.post.findMany({ where: { groupId }, select: { id: true } });
  await markResourceObjectsForCleanup(tx, 'GROUP', groupId, reason);
  if (posts.length)
    await markResourceObjectsForCleanup(
      tx,
      'POST',
      posts.map((post) => post.id),
      reason,
    );
}

async function restoreGroupObjects(tx, groupId) {
  const posts = await tx.post.findMany({ where: { groupId }, select: { id: true } });
  await restoreResourceObjects(tx, 'GROUP', groupId);
  for (const post of posts) await restoreResourceObjects(tx, 'POST', post.id);
}

async function requireTaggedOwner(groupId, auth) {
  const { group } = await requireGroupOwner(prisma, groupId, auth);
  if (!group.tagIds?.length)
    throw errors.unprocessable('TAG_IDS_INVALID', 'Сначала назначьте сообществу хотя бы один тег');
}

async function prepareGroupAsset(groupId, auth, kind, body) {
  await requireTaggedOwner(groupId, auth);
  return createSession(auth.actorUserId, 'GROUP', groupId, uploadInput(body, `group-${kind}`));
}

async function confirmGroupAsset(groupId, auth, kind, body) {
  await requireTaggedOwner(groupId, auth);
  const session = await loadAndClaim(sessionId(body), auth.actorUserId, 'GROUP', groupId, `group-${kind}`);
  const verified = await verifyAndPromote(session);
  return prisma.$transaction(async (tx) => {
    const stored = await tx.storedObject.create({ data: storedObjectData(session, verified) });
    const field = kind === 'avatar' ? 'avatarStoredObjectId' : 'coverStoredObjectId';
    const keyField = kind === 'avatar' ? 'avatarStorageKey' : 'coverStorageKey';
    const group = await tx.group.findUnique({
      where: { id: groupId },
      include: { [kind === 'avatar' ? 'avatarStoredObject' : 'coverStoredObject']: true },
    });
    const oldObject = kind === 'avatar' ? group.avatarStoredObject : group.coverStoredObject;
    const updated = await tx.group.update({
      where: { id: groupId },
      data: { [field]: stored.id, [keyField]: stored.objectKey },
    });
    if (oldObject && oldObject.id !== stored.id)
      await scheduleObjectCleanup(tx, oldObject, 'group_asset_replaced', new Date());
    await tx.uploadSession.update({
      where: { id: session.id },
      data: { status: 'COMMITTED', committedAt: new Date() },
    });
    return updated;
  });
}

async function deleteGroupAsset(groupId, auth, kind) {
  await requireTaggedOwner(groupId, auth);
  const field = kind === 'avatar' ? 'avatarStoredObjectId' : 'coverStoredObjectId';
  const keyField = kind === 'avatar' ? 'avatarStorageKey' : 'coverStorageKey';
  const relation = kind === 'avatar' ? 'avatarStoredObject' : 'coverStoredObject';
  await prisma.$transaction(async (tx) => {
    const group = await tx.group.findUnique({ where: { id: groupId }, include: { [relation]: true } });
    await tx.group.update({ where: { id: groupId }, data: { [field]: null, [keyField]: null } });
    if (group[relation]) await scheduleObjectCleanup(tx, group[relation], 'group_asset_deleted', new Date());
  });
}

async function preparePostAttachment(postId, auth, body) {
  const post = await prisma.post.findUnique({ where: { id: postId } });
  if (!post || post.authorUserId !== auth.actorUserId || post.status !== 'PUBLISHED') throw errors.notFound();
  return createSession(auth.actorUserId, 'POST', postId, uploadInput(body, 'post-attachment'));
}

async function confirmPostAttachment(postId, auth, body) {
  const post = await prisma.post.findUnique({ where: { id: postId } });
  if (!post || post.authorUserId !== auth.actorUserId || post.status !== 'PUBLISHED') throw errors.notFound();
  const session = await loadAndClaim(sessionId(body), auth.actorUserId, 'POST', postId, 'post-attachment');
  const verified = await verifyAndPromote(session);
  return prisma.$transaction(async (tx) => {
    const stored = await tx.storedObject.create({ data: storedObjectData(session, verified) });
    const attachment = await tx.postAttachment.create({
      data: {
        postId,
        storedObjectId: stored.id,
        storageKey: stored.objectKey,
        originalName: session.originalName,
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
        checksumSha256: stored.checksumSha256,
        uploadedByUserId: auth.actorUserId,
        sortOrder: v.integer(body.sortOrder ?? 0, 'sortOrder', { min: 0, max: 1000 }),
      },
    });
    await tx.uploadSession.update({
      where: { id: session.id },
      data: { status: 'COMMITTED', committedAt: new Date() },
    });
    return attachment;
  });
}

async function deletePostAttachment(postId, attachmentId, auth) {
  const attachment = await prisma.postAttachment.findFirst({
    where: { id: attachmentId, postId },
    include: { post: true, storedObject: true },
  });
  if (!attachment || attachment.post.authorUserId !== auth.actorUserId) throw errors.notFound();
  await prisma.$transaction(async (tx) => {
    await tx.postAttachment.delete({ where: { id: attachmentId } });
    if (attachment.storedObject)
      await scheduleObjectCleanup(tx, attachment.storedObject, 'post_attachment_deleted', new Date());
  });
}

async function prepareMessageAttachment(messageId, auth, body) {
  const message = await prisma.message.findUnique({ where: { id: messageId } });
  if (!message || message.senderUserId !== auth.actorUserId || message.status !== 'PUBLISHED') throw errors.notFound();
  await requireConversationMember(prisma, message.conversationId, auth.actorUserId);
  return createSession(auth.actorUserId, 'MESSAGE', messageId, uploadInput(body, 'message-attachment'));
}

async function confirmMessageAttachment(messageId, auth, body) {
  const message = await prisma.message.findUnique({ where: { id: messageId } });
  if (!message || message.senderUserId !== auth.actorUserId || message.status !== 'PUBLISHED') throw errors.notFound();
  await requireConversationMember(prisma, message.conversationId, auth.actorUserId);
  const session = await loadAndClaim(sessionId(body), auth.actorUserId, 'MESSAGE', messageId, 'message-attachment');
  const verified = await verifyAndPromote(session);
  return prisma.$transaction(async (tx) => {
    const stored = await tx.storedObject.create({ data: storedObjectData(session, verified) });
    const attachment = await tx.messageAttachment.create({
      data: {
        messageId,
        storedObjectId: stored.id,
        storageKey: stored.objectKey,
        originalName: session.originalName,
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
        checksumSha256: stored.checksumSha256,
        uploadedByUserId: auth.actorUserId,
      },
    });
    await tx.uploadSession.update({
      where: { id: session.id },
      data: { status: 'COMMITTED', committedAt: new Date() },
    });
    return attachment;
  });
}

async function deleteMessageAttachment(messageId, attachmentId, auth) {
  const attachment = await prisma.messageAttachment.findFirst({
    where: { id: attachmentId, messageId },
    include: { message: true, storedObject: true },
  });
  if (!attachment || attachment.message.senderUserId !== auth.actorUserId) throw errors.notFound();
  await prisma.$transaction(async (tx) => {
    await tx.messageAttachment.delete({ where: { id: attachmentId } });
    if (attachment.storedObject)
      await scheduleObjectCleanup(tx, attachment.storedObject, 'message_attachment_deleted', new Date());
  });
}

async function groupAssetDownload(groupId, auth, kind) {
  await requireGroupVisible(prisma, groupId, auth);
  const field = kind === 'avatar' ? 'avatarStoredObjectId' : 'coverStoredObjectId';
  const group = await prisma.group.findUnique({ where: { id: groupId }, select: { [field]: true } });
  if (!group?.[field]) throw errors.notFound();
  const object = await prisma.storedObject.findFirst({ where: { id: group[field], status: 'AVAILABLE' } });
  if (!object) throw errors.notFound();
  return {
    url: await storageClient.createDownloadUrl(object.objectKey),
    expiresIn: settings.storage.downloadTtlSeconds,
  };
}

async function postAttachmentDownload(postId, attachmentId, auth) {
  const attachment = await prisma.postAttachment.findFirst({
    where: { id: attachmentId, postId },
    include: { post: true, storedObject: true },
  });
  if (!attachment?.storedObject || attachment.storedObject.status !== 'AVAILABLE') throw errors.notFound();
  await requireGroupVisible(prisma, attachment.post.groupId, auth);
  const privileged =
    auth?.actorUserId === attachment.post.authorUserId || hasPermission(auth, 'community.posts.moderate');
  if (attachment.post.status !== 'PUBLISHED' && !privileged) throw errors.notFound();
  return {
    url: await storageClient.createDownloadUrl(attachment.storedObject.objectKey, {
      fileName: attachment.originalName,
    }),
    expiresIn: settings.storage.downloadTtlSeconds,
  };
}

async function messageAttachmentDownload(messageId, attachmentId, auth) {
  const attachment = await prisma.messageAttachment.findFirst({
    where: { id: attachmentId, messageId },
    include: { message: true, storedObject: true },
  });
  if (!attachment?.storedObject || attachment.storedObject.status !== 'AVAILABLE') throw errors.notFound();
  await requireConversationMember(prisma, attachment.message.conversationId, auth.actorUserId);
  return {
    url: await storageClient.createDownloadUrl(attachment.storedObject.objectKey, {
      fileName: attachment.originalName,
    }),
    expiresIn: settings.storage.downloadTtlSeconds,
  };
}

module.exports = {
  IMAGE_MIMES,
  ATTACHMENT_MIMES,
  detectMime,
  uploadInput,
  prepareGroupAsset,
  confirmGroupAsset,
  deleteGroupAsset,
  preparePostAttachment,
  confirmPostAttachment,
  deletePostAttachment,
  prepareMessageAttachment,
  confirmMessageAttachment,
  deleteMessageAttachment,
  groupAssetDownload,
  postAttachmentDownload,
  messageAttachmentDownload,
  scheduleObjectCleanup,
  markResourceObjectsForCleanup,
  markGroupObjectsForCleanup,
  restoreGroupObjects,
  restoreResourceObjects,
};
