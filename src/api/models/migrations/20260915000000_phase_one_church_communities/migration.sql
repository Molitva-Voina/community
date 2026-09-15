-- Phase-one frontend launch: provisioned church communities only.
ALTER TABLE "community"."groups"
  ADD COLUMN "church_account_user_id" BIGINT;

CREATE UNIQUE INDEX "uq_community_groups_church_account"
  ON "community"."groups" ("church_account_user_id");
