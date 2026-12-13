ALTER TABLE community.group_members ADD COLUMN can_edit_schedule boolean NOT NULL DEFAULT false;
-- Preserve the schedule access owners previously delegated through settings.
UPDATE community.group_members SET can_edit_schedule = true WHERE can_manage_settings AND status = 'active';
ALTER TYPE community.member_event_action ADD VALUE IF NOT EXISTS 'schedule_permission_changed';
ALTER TABLE community.group_schedule_windows
  ADD COLUMN prayer_text_id bigint,
  ADD COLUMN prayer_name varchar(200);
