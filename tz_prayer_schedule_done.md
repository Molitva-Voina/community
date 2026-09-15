# Отчёт по `tz_prayer_schedule.md`

Дата выполнения: 16 сентября 2026 года.
Репозиторий: `molitva/backend/community`.
Статус: Community-часть MVP реализована; межсервисные и frontend-этапы перечислены отдельно.

## Выполнено в Community Service

- В `Group` добавлено nullable-поле `timezone` длиной до 255 символов. Для храмового сообщества наличие timezone
  защищено ограничением базы данных.
- Добавлена серверная проверка timezone через ICU/IANA в Node.js. Фиксированные offset-строки вида `+03:00` не
  принимаются как IANA timezone.
- Административное создание храмового сообщества теперь требует `timezone` и сохраняет нормализованное значение.
- Владелец может изменить timezone через существующий `PATCH /v1/groups/:groupId`; проверка роли выполняется на
  backend и допускает только активного `OWNER`.
- Добавлен административный контракт `PATCH /v1/admin/groups/:groupId/timezone` с permission
  `community.groups.moderate` и обязательной причиной.
- Каждое фактическое изменение timezone записывается в `moderation_events` действием `CHANGE_TIMEZONE` с actor,
  group ID, предыдущей/новой зоной и источником изменения.
- Публичная карточка сообщества возвращает `timezone` и `isChurchCommunity`. `churchAccountUserId` остаётся только
  входным полем внутреннего select и не попадает в публичный mapper/OpenAPI DTO.
- Community не хранит молитвенные сессии и не стал прокси к Prayer, поэтому архитектурная граница ТЗ сохранена.
- OpenAPI и README дополнены контрактами, моделью timezone и процедурой backfill.

## Миграция и backfill

Создана миграция `20260916000000_prayer_schedule_timezone`:

1. добавляет `community.groups.timezone` без произвольного значения по умолчанию;
2. добавляет `chk_community_church_group_timezone` как `NOT VALID`, чтобы не назначать существующим храмам
   неподтверждённую зону;
3. добавляет значение `change_timezone` в `community.moderation_action`.

После deploy оператор должен найти храмовые сообщества без timezone, подтвердить каждое значение через admin API и
только затем выполнить:

```sql
ALTER TABLE community.groups VALIDATE CONSTRAINT chk_community_church_group_timezone;
```

До завершения backfill новые и изменяемые храмовые записи уже контролируются constraint; существующие строки без
timezone остаются доступными для целевого административного исправления.

## Изменённые файлы

- `src/api/models/group.prisma`
- `src/api/models/enums.prisma`
- `src/api/models/migrations/20260916000000_prayer_schedule_timezone/migration.sql`
- `src/utils/validation.js`
- `src/services/groups-service.js`
- `src/services/public-content-policy.js`
- `src/api/routes/admin.js`
- `src/docs/openapi.js`
- `README.md`
- `tests/unit.test.js`
- `tests/contract.test.js`
- `tests/http.test.js`

Ранее находившиеся в рабочем дереве изменения первого этапа (church community provisioning, запрет публичного
создания и ограничения destructive moderation) сохранены и не откатывались.

## Проверки

| Проверка              | Результат |
| --------------------- | --------- |
| Unit/contract/HTTP    | 29/29     |
| ESLint                | успешно   |
| Prisma validate       | успешно   |
| Prisma Client generate| успешно   |
| Prettier              | успешно   |
| `git diff --check`    | успешно   |
| Node syntax check     | успешно   |

Prisma validate/generate запускались с синтаксически корректными локальными placeholder URL и не подключались к БД.
Integration/E2E не запускались: в текущем окружении нет обязательных `DATABASE_URL`, PostgreSQL, RabbitMQ, S3,
ClamAV и frontend-приложения. Скрытых skip не добавлено.

## Что остаётся за пределами этого репозитория

Следующие пункты исходного ТЗ не должны реализовываться в Community и требуют отдельных изменений:

- Prayer Service: `communityId` в `/sessions/mine`, owner verification, overlap/one-live invariants, schedule lifecycle,
  optimistic concurrency, approval, events, metrics и integration tests.
- Vue/Nuxt frontend: read-only расписание, live-блок, editor, timezone/DST presentation, SSE/polling, accessibility,
  mobile layouts, analytics и E2E.
- API gateway/deploy: маршрутизация Prayer без внутренних URL в браузере, feature flag и наблюдаемый rollout
  `PRAYER_COMMUNITY_ONLY_MODE=true`.

Полная приёмка всего `tz_prayer_schedule.md` возможна только после выполнения этих этапов в соответствующих
репозиториях. Community-часть готова к интеграции после применения миграций и контролируемого backfill.
