CREATE TABLE "community"."inbox_events" (
  "id" BIGSERIAL NOT NULL,
  "source" VARCHAR(50) NOT NULL,
  "event_id" UUID NOT NULL,
  "payload_hash" CHAR(64) NOT NULL,
  "type" VARCHAR(100) NOT NULL,
  "user_id" BIGINT NOT NULL,
  "version" BIGINT NOT NULL,
  "state" VARCHAR(20) NOT NULL,
  "result" JSONB,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL,
  "processed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "inbox_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_community_inbox_source_event" ON "community"."inbox_events"("source", "event_id");
CREATE INDEX "idx_community_inbox_user_version" ON "community"."inbox_events"("user_id", "version" DESC);

CREATE TABLE "community"."identity_subject_states" (
  "user_id" BIGINT NOT NULL,
  "status" VARCHAR(20) NOT NULL,
  "last_version" BIGINT NOT NULL,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "identity_subject_states_pkey" PRIMARY KEY ("user_id")
);

CREATE TABLE "community"."rate_limit_buckets" (
  "key" VARCHAR(300) NOT NULL,
  "window_start" TIMESTAMPTZ(6) NOT NULL,
  "count" INTEGER NOT NULL DEFAULT 0,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "rate_limit_buckets_pkey" PRIMARY KEY ("key", "window_start")
);

CREATE INDEX "idx_community_rate_limit_expiry" ON "community"."rate_limit_buckets"("expires_at");
