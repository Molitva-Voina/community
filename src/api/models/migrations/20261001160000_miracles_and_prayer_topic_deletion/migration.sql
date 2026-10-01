ALTER TYPE "community"."report_target_type"
  ADD VALUE IF NOT EXISTS 'miracle';

ALTER TYPE "community"."moderation_action"
  ADD VALUE IF NOT EXISTS 'approve_miracle';

ALTER TYPE "community"."moderation_action"
  ADD VALUE IF NOT EXISTS 'reject_miracle';

CREATE TYPE "community"."miracle_status" AS ENUM ('pending', 'published', 'rejected');

ALTER TABLE "community"."prayer_request_topics"
  ADD COLUMN "deleted_at" TIMESTAMPTZ(6);

CREATE TABLE "community"."miracles" (
  "id" BIGSERIAL NOT NULL,
  "author_user_id" BIGINT NOT NULL,
  "title" VARCHAR(180) NOT NULL,
  "body" TEXT NOT NULL,
  "status" "community"."miracle_status" NOT NULL DEFAULT 'pending',
  "trusted_author" BOOLEAN NOT NULL DEFAULT false,
  "author_account_kind" VARCHAR(20),
  "moderated_by_user_id" BIGINT,
  "moderated_at" TIMESTAMPTZ(6),
  "moderation_reason" VARCHAR(1000),
  "published_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "miracles_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_community_miracles_publication"
  ON "community"."miracles" ("status", "published_at" DESC, "id" DESC);

CREATE INDEX "idx_community_miracles_author"
  ON "community"."miracles" ("author_user_id", "created_at" DESC, "id" DESC);
