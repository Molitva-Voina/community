CREATE TYPE "community"."prayer_request_status" AS ENUM ('pending', 'open', 'rejected', 'closed');

ALTER TYPE "community"."moderation_action" ADD VALUE IF NOT EXISTS 'approve_prayer_request';
ALTER TYPE "community"."moderation_action" ADD VALUE IF NOT EXISTS 'reject_prayer_request';
CREATE TABLE "community"."prayer_request_topics" (
  "id" BIGSERIAL NOT NULL,
  "code" VARCHAR(64) NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "description" VARCHAR(500),
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "prayer_request_topics_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "prayer_request_topics_code_key" UNIQUE ("code")
);

CREATE TABLE "community"."prayer_requests" (
  "id" BIGSERIAL NOT NULL,
  "group_id" BIGINT NOT NULL,
  "requested_by_user_id" BIGINT NOT NULL,
  "topic_id" BIGINT,
  "custom_text" VARCHAR(2000),
  "status" "community"."prayer_request_status" NOT NULL DEFAULT 'pending',
  "moderated_by_user_id" BIGINT,
  "moderated_at" TIMESTAMPTZ(6),
  "moderation_reason" VARCHAR(1000),
  "closed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "prayer_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "prayer_requests_content_check" CHECK (
    ("topic_id" IS NOT NULL AND "custom_text" IS NULL) OR
    ("topic_id" IS NULL AND NULLIF(BTRIM("custom_text"), '') IS NOT NULL)
  ),
  CONSTRAINT "fk_community_prayer_requests_group" FOREIGN KEY ("group_id")
    REFERENCES "community"."groups"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "fk_community_prayer_requests_topic" FOREIGN KEY ("topic_id")
    REFERENCES "community"."prayer_request_topics"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "idx_community_prayer_request_topics_active"
  ON "community"."prayer_request_topics"("is_active", "sort_order", "id");
CREATE INDEX "idx_community_prayer_requests_group_status"
  ON "community"."prayer_requests"("group_id", "status", "created_at" DESC, "id" DESC);
CREATE INDEX "idx_community_prayer_requests_requester"
  ON "community"."prayer_requests"("requested_by_user_id", "created_at" DESC, "id" DESC);

INSERT INTO "community"."prayer_request_topics" ("code", "name", "description", "sort_order") VALUES
  ('health', 'О здравии', 'Молитва о здоровье и укреплении сил', 10),
  ('healing', 'Об исцелении', 'Молитва об исцелении от болезни', 20),
  ('repose', 'Об упокоении', 'Молитва об упокоении усопшего', 30),
  ('family', 'О семье и близких', 'Молитва о семье, родных и близких', 40),
  ('children', 'О детях', 'Молитва о детях и их благополучии', 50),
  ('peace', 'О душевном мире', 'Молитва о мире, утешении и укреплении веры', 60),
  ('difficult_circumstances', 'О помощи в трудных обстоятельствах', 'Молитва о помощи в сложной жизненной ситуации', 70),
  ('work', 'О работе и достатке', 'Молитва о труде, работе и необходимом достатке', 80),
  ('studies', 'Об учёбе', 'Молитва об учащихся и успешном обучении', 90),
  ('travel', 'О путешествующих', 'Молитва о находящихся в пути', 100),
  ('addiction', 'Об избавлении от зависимости', 'Молитва об освобождении от пагубной зависимости', 110),
  ('thanksgiving', 'Благодарственная молитва', 'Благодарение за полученную помощь и милость', 120);
