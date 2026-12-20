BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE community.groups ADD COLUMN tag_ids INTEGER[] NOT NULL DEFAULT '{}',
    ADD CONSTRAINT ck_community_group_tags CHECK (cardinality(tag_ids) <= 5);
CREATE INDEX idx_community_groups_tags ON community.groups USING gin (tag_ids);
COMMIT;
