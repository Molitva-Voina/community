BEGIN;
CREATE TABLE community.schedule_changes (
  group_id bigint PRIMARY KEY,
  revision bigserial NOT NULL UNIQUE
);

-- No FK: disabling or deleting a group must still invalidate its last schedule.
-- Serialize assignment, including rollbacks, so a lower revision cannot commit late.
CREATE FUNCTION community.mark_schedule_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target bigint;
BEGIN
  IF TG_TABLE_NAME = 'groups' THEN
    IF NOT (COALESCE(OLD.auto_prayer_schedule, false) OR COALESCE(NEW.auto_prayer_schedule, false)) THEN
      RETURN NULL;
    END IF;
    target := COALESCE(NEW.id, OLD.id);
  ELSE
    IF TG_TABLE_NAME = 'group_members' THEN
      IF OLD.role IS DISTINCT FROM 'owner' AND NEW.role IS DISTINCT FROM 'owner' THEN RETURN NULL; END IF;
    END IF;
    target := COALESCE(NEW.group_id, OLD.group_id);
    IF NOT EXISTS (SELECT 1 FROM community.groups WHERE id=target AND auto_prayer_schedule) THEN RETURN NULL; END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('community.schedule_changes',0));
  INSERT INTO community.schedule_changes (group_id) VALUES (target)
    ON CONFLICT (group_id) DO UPDATE SET revision = EXCLUDED.revision;
  RETURN NULL;
END;
$$;

CREATE TRIGGER schedule_group_changed AFTER INSERT OR DELETE OR UPDATE OF
  name, group_type, timezone, status, deleted_at, auto_prayer_schedule ON community.groups
  FOR EACH ROW EXECUTE FUNCTION community.mark_schedule_change();
CREATE TRIGGER schedule_owner_changed AFTER INSERT OR DELETE OR UPDATE OF
  role, status, user_id ON community.group_members
  FOR EACH ROW EXECUTE FUNCTION community.mark_schedule_change();
CREATE TRIGGER schedule_window_changed AFTER INSERT OR DELETE OR UPDATE ON community.group_schedule_windows
  FOR EACH ROW EXECUTE FUNCTION community.mark_schedule_change();

INSERT INTO community.schedule_changes (group_id)
  SELECT id FROM community.groups WHERE auto_prayer_schedule ORDER BY id;
COMMIT;
