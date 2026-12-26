BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE community.miracles ADD COLUMN tag_ids INTEGER[] NOT NULL DEFAULT '{}',
    ADD CONSTRAINT ck_community_miracle_tags CHECK (cardinality(tag_ids) <= 5);
CREATE INDEX idx_community_miracles_tags ON community.miracles USING gin (tag_ids);

-- Anonymous daily totals only. Deleting a story removes its counters.
CREATE TABLE community.miracle_daily_reads (
    miracle_id BIGINT NOT NULL REFERENCES community.miracles(id) ON DELETE CASCADE,
    day DATE NOT NULL,
    reads INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (miracle_id, day)
);
COMMIT;
