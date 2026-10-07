const { createHash } = require('node:crypto');
const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');
const eventPublisher = require('../integrations/event-publisher');
const groups = require('./groups-service');

const EVENT_STATUS = Object.freeze({
  'user.blocked': 'BLOCKED',
  'user.deleted': 'DELETED',
  'user.restored': 'ACTIVE',
  'church.ready': 'ACTIVE',
});

function eventHash(event) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        eventId: event.eventId,
        type: event.type,
        userId: String(event.userId),
        version: String(event.version),
        occurredAt: event.occurredAt.toISOString(),
      }),
    )
    .digest('hex');
}

function duplicateResult(existing, hash) {
  if (existing.payloadHash !== hash)
    throw errors.conflict('EVENT_ID_CONFLICT', 'eventId уже использован с другим payload');
  return { ...(existing.result ?? {}), duplicate: true };
}

async function applyEvent(tx, event, provisioning = null) {
  const nextStatus = EVENT_STATUS[event.type];
  const current = await tx.identitySubjectState.findUnique({ where: { userId: event.userId } });
  if (current && event.version <= current.lastVersion) {
    return { state: 'STALE', result: { applied: false, stale: true, membershipsChanged: 0, groupsSuspended: 0 } };
  }

  let membershipsChanged = 0;
  let groupsSuspended = 0;
  if (!['user.restored', 'church.ready'].includes(event.type)) {
    const memberStatuses = event.type === 'user.deleted' ? ['ACTIVE', 'INVITED', 'BLOCKED'] : ['ACTIVE', 'INVITED'];
    const memberships = await tx.groupMember.findMany({
      where: { userId: event.userId, status: { in: memberStatuses } },
    });
    const ownedGroupIds = memberships.filter((member) => member.role === 'OWNER').map((member) => member.groupId);
    if (ownedGroupIds.length) {
      const changed = await tx.group.updateMany({
        where: { id: { in: ownedGroupIds }, status: 'ACTIVE' },
        data: {
          status: 'SUSPENDED',
          statusChangedByUserId: null,
          statusChangedAt: event.occurredAt,
          statusReason: event.type,
        },
      });
      groupsSuspended = changed.count;
    }
    const membershipStatus = event.type === 'user.deleted' ? 'REMOVED' : 'BLOCKED';
    const action = event.type === 'user.deleted' ? 'REMOVED' : 'BLOCKED';
    for (const member of memberships) {
      await tx.groupMember.update({
        where: { groupId_userId: { groupId: member.groupId, userId: event.userId } },
        data: {
          status: membershipStatus,
          // A suspended group may be ownerless until an administrator resolves it,
          // while the database invariant still requires every OWNER row to be ACTIVE.
          ...(member.role === 'OWNER' ? { role: 'MEMBER' } : {}),
          canPublish: false,
          canCreatePrayer: false,
          canManageSettings: false,
          statusChangedByUserId: null,
          statusReason: event.type,
          leftAt: membershipStatus === 'REMOVED' ? event.occurredAt : null,
        },
      });
      await tx.groupMemberEvent.create({
        data: {
          groupId: member.groupId,
          memberUserId: event.userId,
          action,
          previousStatus: member.status,
          newStatus: membershipStatus,
          reason: event.type,
        },
      });
      await eventPublisher.record(tx, 'community.member.status_changed', {
        groupId: String(member.groupId),
        userId: String(event.userId),
        status: membershipStatus,
        source: event.type,
      });
    }
    membershipsChanged = memberships.length;
    await tx.conversationMember.updateMany({
      where: { userId: event.userId, leftAt: null },
      data: { leftAt: event.occurredAt },
    });
    await tx.groupInvitation.updateMany({
      where: { invitedUserId: event.userId, revokedAt: null },
      data: { revokedAt: event.occurredAt, revokedByUserId: null },
    });
  }

  await tx.identitySubjectState.upsert({
    where: { userId: event.userId },
    create: { userId: event.userId, status: nextStatus, lastVersion: event.version, updatedAt: event.occurredAt },
    update: { status: nextStatus, lastVersion: event.version, updatedAt: event.occurredAt },
  });
  return {
    state: 'PROCESSED',
    result: {
      applied: true,
      stale: false,
      membershipsChanged,
      groupsSuspended,
      identityStatus: nextStatus,
      ...(provisioning ? { churchCommunityId: provisioning.groupId, communityCreated: provisioning.created } : {}),
    },
  };
}

async function handleIdentityEvent(event) {
  const hash = eventHash(event);
  const existing = await prisma.inboxEvent.findUnique({
    where: { source_eventId: { source: 'identity', eventId: event.eventId } },
  });
  if (existing) return duplicateResult(existing, hash);

  const provisioning = event.type === 'church.ready' ? await groups.ensureChurchCommunity(event.userId) : null;

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.inboxEvent.create({
        data: {
          source: 'identity',
          eventId: event.eventId,
          payloadHash: hash,
          type: event.type,
          userId: event.userId,
          version: event.version,
          state: 'RECEIVED',
          occurredAt: event.occurredAt,
        },
      });
      const applied = await applyEvent(tx, event, provisioning);
      await tx.inboxEvent.update({
        where: { source_eventId: { source: 'identity', eventId: event.eventId } },
        data: { state: applied.state, result: applied.result, processedAt: new Date() },
      });
      return applied.result;
    });
  } catch (error) {
    if (error?.code !== 'P2002') throw error;
    const raced = await prisma.inboxEvent.findUnique({
      where: { source_eventId: { source: 'identity', eventId: event.eventId } },
    });
    if (!raced) throw error;
    return duplicateResult(raced, hash);
  }
}

module.exports = { handleIdentityEvent, eventHash, EVENT_STATUS };
