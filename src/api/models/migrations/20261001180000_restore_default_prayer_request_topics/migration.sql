INSERT INTO "community"."prayer_request_topics"
  ("code", "name", "description", "sort_order", "is_active", "deleted_at", "updated_at")
VALUES
  ('health', 'О здравии', 'Молитва о здоровье и укреплении сил', 10, true, NULL, CURRENT_TIMESTAMP),
  ('healing', 'Об исцелении', 'Молитва об исцелении от болезни', 20, true, NULL, CURRENT_TIMESTAMP),
  ('repose', 'Об упокоении', 'Молитва об упокоении усопшего', 30, true, NULL, CURRENT_TIMESTAMP),
  ('family', 'О семье и близких', 'Молитва о семье, родных и близких', 40, true, NULL, CURRENT_TIMESTAMP),
  ('children', 'О детях', 'Молитва о детях и их благополучии', 50, true, NULL, CURRENT_TIMESTAMP),
  ('peace', 'О душевном мире', 'Молитва о мире, утешении и укреплении веры', 60, true, NULL, CURRENT_TIMESTAMP),
  ('difficult_circumstances', 'О помощи в трудных обстоятельствах', 'Молитва о помощи в сложной жизненной ситуации', 70, true, NULL, CURRENT_TIMESTAMP),
  ('work', 'О работе и достатке', 'Молитва о труде, работе и необходимом достатке', 80, true, NULL, CURRENT_TIMESTAMP),
  ('studies', 'Об учёбе', 'Молитва об учащихся и успешном обучении', 90, true, NULL, CURRENT_TIMESTAMP),
  ('travel', 'О путешествующих', 'Молитва о находящихся в пути', 100, true, NULL, CURRENT_TIMESTAMP),
  ('addiction', 'Об избавлении от зависимости', 'Молитва об освобождении от пагубной зависимости', 110, true, NULL, CURRENT_TIMESTAMP),
  ('thanksgiving', 'Благодарственная молитва', 'Благодарение за полученную помощь и милость', 120, true, NULL, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO UPDATE SET
  "name" = EXCLUDED."name",
  "description" = EXCLUDED."description",
  "sort_order" = EXCLUDED."sort_order",
  "is_active" = true,
  "deleted_at" = NULL,
  "updated_at" = CURRENT_TIMESTAMP;
