-- Recurring weekly prayer windows belong to Community and are independent from Prayer sessions.
CREATE TABLE "community"."group_schedule_windows" (
  "id" BIGSERIAL PRIMARY KEY,
  "group_id" BIGINT NOT NULL,
  "weekday" SMALLINT NOT NULL,
  "start_minute" SMALLINT NOT NULL,
  "end_minute" SMALLINT NOT NULL,
  "label" VARCHAR(100),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fk_community_group_schedule_group"
    FOREIGN KEY ("group_id") REFERENCES "community"."groups"("id") ON DELETE CASCADE,
  CONSTRAINT "ck_community_group_schedule_weekday" CHECK ("weekday" BETWEEN 1 AND 7),
  CONSTRAINT "ck_community_group_schedule_start" CHECK ("start_minute" BETWEEN 0 AND 1439),
  CONSTRAINT "ck_community_group_schedule_end" CHECK ("end_minute" BETWEEN 1 AND 1440),
  CONSTRAINT "ck_community_group_schedule_range" CHECK ("end_minute" > "start_minute")
);

CREATE UNIQUE INDEX "uq_community_group_schedule_window"
  ON "community"."group_schedule_windows" ("group_id", "weekday", "start_minute", "end_minute");
CREATE INDEX "idx_community_group_schedule_order"
  ON "community"."group_schedule_windows" ("group_id", "weekday", "start_minute");

CREATE TRIGGER "trg_community_group_schedule_updated_at"
BEFORE UPDATE ON "community"."group_schedule_windows"
FOR EACH ROW EXECUTE FUNCTION "community"."set_updated_at"();
