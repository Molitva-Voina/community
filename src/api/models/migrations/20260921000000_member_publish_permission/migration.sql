ALTER TABLE community.group_members
  ADD COLUMN can_publish BOOLEAN NOT NULL DEFAULT false;

ALTER TYPE community.member_event_action
  ADD VALUE IF NOT EXISTS 'publish_permission_changed';
