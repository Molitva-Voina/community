ALTER TABLE "community"."groups"
  ADD COLUMN "auto_prayer_schedule" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE "community"."group_members"
  ADD COLUMN "can_manage_settings" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TYPE "community"."member_event_action"
  ADD VALUE IF NOT EXISTS 'settings_permission_changed';
