-- Prayer schedule timezone belongs to Community; prayer session instants remain in Prayer as UTC.
-- Existing linked church communities are intentionally not assigned an unconfirmed default.
ALTER TABLE "community"."groups"
  ADD COLUMN "timezone" VARCHAR(255);

ALTER TABLE "community"."groups"
  ADD CONSTRAINT "chk_community_church_group_timezone"
  CHECK ("church_account_user_id" IS NULL OR "timezone" IS NOT NULL) NOT VALID;

ALTER TYPE "community"."moderation_action"
  ADD VALUE IF NOT EXISTS 'change_timezone';
