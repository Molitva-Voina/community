const prisma = require('../config/prisma');
const settings = require('../config/settings');
const { logger } = require('../config/logger');
const storageClient = require('../integrations/storage-client');

const state = {
  running: false,
  lastRunAt: null,
  lastSuccessAt: null,
  lastError: null,
  deleted: 0,
  expiredSessions: 0,
};

async function expireUploadSessions() {
  const sessions = await prisma.uploadSession.findMany({
    where: { status: { in: ['PENDING', 'VERIFYING', 'REJECTED'] }, expiresAt: { lte: new Date() } },
    orderBy: { expiresAt: 'asc' },
    take: settings.storage.cleanupBatchSize,
  });
  for (const session of sessions) {
    await storageClient.deleteObject(session.objectKey).catch(() => {});
    if (session.finalObjectKey) await storageClient.deleteObject(session.finalObjectKey).catch(() => {});
    await prisma.uploadSession.updateMany({
      where: { id: session.id, status: { in: ['PENDING', 'VERIFYING', 'REJECTED'] } },
      data: { status: 'EXPIRED' },
    });
    state.expiredSessions += 1;
  }
  return sessions.length;
}

async function hasValidReference(object) {
  const full = await prisma.storedObject.findUnique({
    where: { id: object.id },
    include: {
      groupAvatar: { select: { status: true, deletedAt: true } },
      groupCover: { select: { status: true, deletedAt: true } },
      postAttachment: { include: { post: { select: { status: true, deletedAt: true } } } },
      messageAttachment: { include: { message: { select: { status: true, deletedAt: true } } } },
    },
  });
  if (!full) return false;
  const group = full.groupAvatar ?? full.groupCover;
  if (group && group.status !== 'DELETED' && !group.deletedAt) return true;
  if (full.postAttachment?.post.status !== undefined) {
    const post = full.postAttachment.post;
    if (post.status !== 'DELETED' && !post.deletedAt) return true;
  }
  if (full.messageAttachment?.message.status !== undefined) {
    const message = full.messageAttachment.message;
    if (message.status !== 'DELETED' && !message.deletedAt) return true;
  }
  return false;
}

async function claimCleanupJobs() {
  const now = new Date();
  const candidates = await prisma.storageCleanupJob.findMany({
    where: {
      OR: [
        { status: 'PENDING', availableAt: { lte: now } },
        { status: 'PROCESSING', leaseUntil: { lte: now } },
      ],
    },
    orderBy: { id: 'asc' },
    take: settings.storage.cleanupBatchSize,
    include: { storedObject: true },
  });
  const claimed = [];
  for (const job of candidates) {
    const value = await prisma.storageCleanupJob.updateMany({
      where: {
        id: job.id,
        OR: [
          { status: 'PENDING', availableAt: { lte: now } },
          { status: 'PROCESSING', leaseUntil: { lte: now } },
        ],
      },
      data: {
        status: 'PROCESSING',
        attempts: { increment: 1 },
        leaseUntil: new Date(Date.now() + settings.storage.cleanupLeaseSeconds * 1000),
      },
    });
    if (value.count === 1) claimed.push(job);
  }
  return claimed;
}

async function processCleanupJobs() {
  const jobs = await claimCleanupJobs();
  for (const job of jobs) {
    try {
      if (await hasValidReference(job.storedObject)) {
        await prisma.$transaction([
          prisma.storedObject.update({ where: { id: job.storedObjectId }, data: { status: 'AVAILABLE' } }),
          prisma.storageCleanupJob.update({
            where: { id: job.id },
            data: { status: 'DONE', completedAt: new Date(), leaseUntil: null, lastError: 'valid_reference' },
          }),
        ]);
        continue;
      }
      await storageClient.deleteObject(job.objectKey);
      await prisma.$transaction([
        prisma.storedObject.update({
          where: { id: job.storedObjectId },
          data: { status: 'DELETED', deletedAt: new Date() },
        }),
        prisma.storageCleanupJob.update({
          where: { id: job.id },
          data: { status: 'DONE', completedAt: new Date(), leaseUntil: null, lastError: null },
        }),
      ]);
      state.deleted += 1;
    } catch (error) {
      const delaySeconds = Math.min(3600, 2 ** Math.min(job.attempts + 1, 10));
      await prisma.storageCleanupJob.update({
        where: { id: job.id },
        data: {
          status: 'PENDING',
          leaseUntil: null,
          availableAt: new Date(Date.now() + delaySeconds * 1000),
          lastError: String(error.message).slice(0, 2000),
        },
      });
    }
  }
  return jobs.length;
}

async function runOnce() {
  if (state.running) return 0;
  state.running = true;
  state.lastRunAt = new Date();
  try {
    const [sessions, jobs] = await Promise.all([expireUploadSessions(), processCleanupJobs()]);
    state.lastSuccessAt = new Date();
    state.lastError = null;
    return sessions + jobs;
  } catch (error) {
    state.lastError = String(error.message).slice(0, 500);
    throw error;
  } finally {
    state.running = false;
  }
}

function startWorker() {
  const timer = setInterval(
    () => runOnce().catch((error) => logger.error({ err: error }, 'Storage cleanup worker failed')),
    settings.storage.cleanupPollMs,
  );
  timer.unref();
  return timer;
}

function health() {
  return {
    running: state.running,
    lastRunAt: state.lastRunAt,
    lastSuccessAt: state.lastSuccessAt,
    available: !state.lastError,
  };
}

function snapshot() {
  return { ...state };
}

module.exports = { startWorker, runOnce, health, snapshot, hasValidReference };
