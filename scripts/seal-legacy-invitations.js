const prisma = require('../src/config/prisma');
const { encryptInvitationToken } = require('../src/utils/invitation-token');

async function main() {
  const rows = await prisma.$queryRaw`
    SELECT export.group_id AS "groupId", export.token, invitation.id AS "invitationId"
    FROM community.legacy_invite_exports AS export
    JOIN community.group_invitations AS invitation
      ON invitation.group_id = export.group_id
     AND invitation.token_hash = encode(sha256(convert_to(export.token, 'UTF8')), 'hex')
    WHERE invitation.revoked_at IS NULL
  `;
  for (const row of rows) {
    await prisma.$transaction(async (tx) => {
      await tx.groupInvitation.update({
        where: { id: row.invitationId },
        data: { tokenCiphertext: encryptInvitationToken(row.token), legacyPermanent: true },
      });
      await tx.$executeRaw`DELETE FROM community.legacy_invite_exports WHERE group_id = ${row.groupId}`;
    });
  }
  process.stdout.write(`Sealed ${rows.length} legacy group invitation(s)\n`);
}

main()
  .catch((error) => {
    process.stderr.write(`${error.stack ?? error}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
