ALTER TABLE community.group_invitations
    ADD COLUMN token_ciphertext TEXT,
    ADD COLUMN legacy_permanent BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE community.group_invitations AS invitation
SET legacy_permanent = TRUE
FROM community.legacy_invite_exports AS legacy
WHERE legacy.group_id = invitation.group_id
  AND invitation.token_hash = encode(sha256(convert_to(legacy.token, 'UTF8')), 'hex')
  AND invitation.revoked_at IS NULL;

CREATE UNIQUE INDEX uq_community_group_legacy_permanent_invite
    ON community.group_invitations (group_id)
    WHERE legacy_permanent = TRUE AND revoked_at IS NULL;
