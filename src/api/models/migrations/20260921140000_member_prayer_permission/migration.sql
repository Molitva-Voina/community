ALTER TABLE "community"."group_members"
  ADD COLUMN "can_create_prayer" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TYPE "community"."member_event_action"
  ADD VALUE IF NOT EXISTS 'prayer_permission_changed';
