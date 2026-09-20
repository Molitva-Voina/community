CREATE TABLE "community"."post_likes" (
  "post_id" BIGINT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "post_likes_pkey" PRIMARY KEY ("post_id", "user_id"),
  CONSTRAINT "fk_community_post_likes_post"
    FOREIGN KEY ("post_id") REFERENCES "community"."posts"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "idx_community_post_likes_user"
  ON "community"."post_likes"("user_id", "created_at" DESC);
