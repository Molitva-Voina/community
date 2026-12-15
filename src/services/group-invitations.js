const { randomBytes, createHash } = require('node:crypto');
const prisma = require('../config/prisma');
const { errors } = require('../errors/app-error');
const v = require('../utils/validation');
const { page, result, cursorWhere } = require('../utils/pagination');
const { requireGroupManager } = require('./access');
const identityClient = require('../integrations/identity-client');
const { encryptInvitationToken, decryptInvitationToken } = require('../utils/invitation-token');

async function createInitialInvitation(tx, groupId, actorUserId) {
  const token = randomBytes(32).toString('base64url');
  const invitation = await tx.groupInvitation.create({
    data: {
      groupId,
      tokenHash: createHash('sha256').update(token).digest('hex'),
      tokenCiphertext: encryptInvitationToken(token),
      legacyPermanent: true,
      invitedUserId: null,
      createdByUserId: actorUserId,
      maxUses: null,
      expiresAt: null,
    },
  });
  return {
    id: String(invitation.id),
    token,
    maxUses: invitation.maxUses,
    useCount: invitation.useCount,
    expiresAt: invitation.expiresAt,
  };
}

function presentInvitation(invitation, { revealLegacyToken = false, token } = {}) {
  const safe = { ...invitation };
  const tokenCiphertext = safe.tokenCiphertext;
  delete safe.tokenHash;
  delete safe.tokenCiphertext;
  const revealed =
    token ??
    (revealLegacyToken && safe.legacyPermanent && tokenCiphertext
      ? decryptInvitationToken(tokenCiphertext)
      : undefined);
  return { ...safe, ...(revealed ? { token: revealed } : {}) };
}

async function listInvitations(groupId, auth, query) {
  await requireGroupManager(prisma, groupId, auth);
  const pagination = page(query);
  const rows = await prisma.groupInvitation.findMany({
    where: { groupId, ...cursorWhere(pagination.cursor) },
    orderBy: { id: 'desc' },
    take: pagination.take,
  });
  const paged = result(rows, pagination.limit);
  return { ...paged, items: paged.items.map((row) => presentInvitation(row, { revealLegacyToken: true })) };
}

async function createInvitation(groupId, auth, body) {
  v.object(body);
  await requireGroupManager(prisma, groupId, auth);
  const invitedUserId = body.invitedUserId == null ? null : v.id(body.invitedUserId, 'invitedUserId');
  if (invitedUserId) await identityClient.verifyUserAvailability(invitedUserId);
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const invitation = await prisma.groupInvitation.create({
    data: {
      groupId,
      tokenHash,
      invitedUserId,
      createdByUserId: auth.actorUserId,
      maxUses: v.integer(body.maxUses, 'maxUses', { min: 1, max: 10000, optional: true }),
      expiresAt: v.date(body.expiresAt, 'expiresAt', true),
    },
  });
  return presentInvitation(invitation, { token });
}

async function revokeInvitation(groupId, invitationId, auth) {
  await requireGroupManager(prisma, groupId, auth);
  const invitation = await prisma.groupInvitation.findFirst({ where: { id: invitationId, groupId, revokedAt: null } });
  if (!invitation) throw errors.notFound();
  const revoked = await prisma.groupInvitation.update({
    where: { id: invitationId },
    data: { revokedAt: new Date(), revokedByUserId: auth.actorUserId },
  });
  return presentInvitation(revoked);
}

async function acceptInvitation(actorUserId, token) {
  token = v.string(token, 'token', { min: 20, max: 500 });
  const tokenHash = createHash('sha256').update(token).digest('hex');
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM community.groups WHERE id = (
      SELECT group_id FROM community.group_invitations WHERE token_hash = ${tokenHash}
    ) FOR UPDATE`;
    const locked =
      await tx.$queryRaw`SELECT id FROM community.group_invitations WHERE token_hash = ${tokenHash} FOR UPDATE`;
    if (!locked.length) throw errors.notFound('INVITATION_NOT_FOUND', 'Приглашение не найдено');
    const invitation = await tx.groupInvitation.findUnique({ where: { id: locked[0].id }, include: { group: true } });
    if (
      invitation.revokedAt ||
      invitation.group.status !== 'ACTIVE' ||
      (invitation.expiresAt && invitation.expiresAt <= new Date()) ||
      (invitation.maxUses != null && invitation.useCount >= invitation.maxUses) ||
      (invitation.invitedUserId && invitation.invitedUserId !== actorUserId)
    ) {
      throw errors.conflict('INVITATION_INVALID', 'Приглашение недействительно');
    }
    const member = await tx.groupMember.findUnique({
      where: { groupId_userId: { groupId: invitation.groupId, userId: actorUserId } },
    });
    if (member?.status === 'BLOCKED') throw errors.forbidden('MEMBERSHIP_BLOCKED', 'Участие заблокировано');
    if (member?.status === 'ACTIVE') return member;
    await tx.groupInvitation.update({ where: { id: invitation.id }, data: { useCount: { increment: 1 } } });
    const saved = await tx.groupMember.upsert({
      where: { groupId_userId: { groupId: invitation.groupId, userId: actorUserId } },
      create: {
        groupId: invitation.groupId,
        userId: actorUserId,
        status: 'ACTIVE',
        role: 'MEMBER',
        joinedAt: new Date(),
        invitedByUserId: invitation.createdByUserId,
      },
      update: {
        status: 'ACTIVE',
        role: 'MEMBER',
        canPublish: false,
        canCreatePrayer: false,
        canManageSettings: false,
        canEditSchedule: false,
        joinedAt: new Date(),
        leftAt: null,
        invitedByUserId: invitation.createdByUserId,
      },
    });
    await tx.groupMemberEvent.create({
      data: {
        groupId: invitation.groupId,
        memberUserId: actorUserId,
        actorUserId,
        action: 'JOINED',
        previousStatus: member?.status,
        newStatus: 'ACTIVE',
        newRole: 'MEMBER',
        metadata: { invitationId: String(invitation.id) },
      },
    });
    return saved;
  });
}

module.exports = { createInitialInvitation, listInvitations, createInvitation, revokeInvitation, acceptInvitation };
