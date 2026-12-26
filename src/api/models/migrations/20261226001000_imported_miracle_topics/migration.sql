BEGIN;
SET LOCAL lock_timeout = '5s';

-- The editorial anthology has a common subject. Use only its own import marker and
-- stable dictionary IDs seeded by Content in 0022_catalog_tags.
-- Leave user submissions, drafts and any existing moderator choices untouched.
UPDATE community.miracles
SET tag_ids = CASE
    WHEN title = 'Ранен был, да исцелился' THEN ARRAY[2,1]
    WHEN title IN ('Материнское благословение', 'Сила материнской молитвы', 'Под шепот маминых молитв',
                   'Две похоронки — ни одной не верь!') THEN ARRAY[2,3]
    WHEN title IN ('Прозорливый старец выводит детей из огня', 'Блаженная Матрона — спасительница детей наших',
                   'На крыльях детской молитвы', 'Детские мольбы доходят до небес') THEN ARRAY[2,4]
    WHEN title = '«Благодарю святителя Николая…»' THEN ARRAY[2,10]
    WHEN title = 'Сталинградское Евангелие старец пронес через всю жизнь' THEN ARRAY[2,11]
    WHEN title IN ('Призывала на помощь старца', 'Помощь преподобного') THEN ARRAY[2,9]
    ELSE ARRAY[2] END
WHERE published_by_platform AND status = 'published' AND cardinality(tag_ids) = 0
  AND moderation_reason = 'Импортировано из Чудеса на дорогах войн.pdf';
COMMIT;
