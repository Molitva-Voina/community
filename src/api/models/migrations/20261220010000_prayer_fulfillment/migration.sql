ALTER TABLE community.group_members
  ADD COLUMN can_fulfill_prayer_requests boolean NOT NULL DEFAULT false;
ALTER TYPE community.member_event_action ADD VALUE IF NOT EXISTS 'permissions_changed';
ALTER TYPE community.prayer_request_status ADD VALUE IF NOT EXISTS 'fulfilled';
ALTER TABLE community.prayer_requests ADD COLUMN fulfilled_by_user_id bigint;

-- A private, transactional hand-off to Prayer. No address or free-form prayer text.
CREATE TABLE community.prayer_fulfillment_notices (
  request_id bigint PRIMARY KEY,
  recipient_user_id bigint NOT NULL,
  group_name varchar(100) NOT NULL,
  topic_name varchar(120) NOT NULL
);
