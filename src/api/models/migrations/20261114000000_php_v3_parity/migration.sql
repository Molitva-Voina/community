-- PHP exposes only open and invite-only communities.
UPDATE community.groups
SET group_type = 'invite_only'
WHERE group_type = 'private';

UPDATE community.groups
SET description = name
WHERE nullif(btrim(description), '') IS NULL;

CREATE TABLE community.legacy_invite_exports (
  group_id BIGINT PRIMARY KEY REFERENCES community.groups(id) ON DELETE CASCADE,
  token TEXT NOT NULL,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  exported_at TIMESTAMPTZ(6)
);

WITH generated AS (
  SELECT group_row.id AS group_id,
         group_row.created_by_user_id,
         replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') AS token
  FROM community.groups AS group_row
  WHERE group_row.group_type = 'invite_only'
    AND group_row.deleted_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM community.group_invitations AS invitation
      WHERE invitation.group_id = group_row.id AND invitation.revoked_at IS NULL
    )
), inserted AS (
  INSERT INTO community.group_invitations
    (group_id, token_hash, invited_user_id, created_by_user_id, max_uses, use_count, expires_at)
  SELECT group_id, encode(sha256(convert_to(token, 'UTF8')), 'hex'), NULL, created_by_user_id, NULL, 0, NULL
  FROM generated
  RETURNING group_id
)
INSERT INTO community.legacy_invite_exports (group_id, token)
SELECT generated.group_id, generated.token
FROM generated
JOIN inserted USING (group_id);

ALTER TABLE community.groups ALTER COLUMN group_type DROP DEFAULT;
ALTER TYPE community.group_type RENAME TO group_type_v2;
CREATE TYPE community.group_type AS ENUM ('public', 'invite_only');
ALTER TABLE community.groups
  ALTER COLUMN group_type TYPE community.group_type
  USING group_type::text::community.group_type;
ALTER TABLE community.groups ALTER COLUMN group_type SET DEFAULT 'public';
DROP TYPE community.group_type_v2;

COMMENT ON COLUMN community.groups.group_type IS
  'PHP parity: public or invite_only. Join-request/private remains historical data only.';
