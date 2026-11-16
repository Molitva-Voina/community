# Molitva Community

Community управляет группами, участниками, публикациями, диалогами, поддержкой и модерацией. Identity остаётся
единственным источником истины о состоянии аккаунта, а Community хранит только версионированную локальную проекцию,
полученную через очередь RabbitMQ `community.identity-events`.

## Создание религиозных сообществ

Любой активный legacy-аккаунт `LAYPERSON`, `CHURCH` или `CLERGY` создаёт своё сообщество через `POST /v1/groups`.
Тип и состояние аккаунта Community каждый раз получает из серверного контекста Identity: значения из тела запроса,
ролей или клиентского профиля для этого решения не используются. Аккаунт с явным permission
`community.groups.create` также может создать обычное сообщество через этот endpoint.

Для `CHURCH` сервер создаёт публичное храмовое сообщество, связывает его с аккаунтом и назначает создателя `OWNER`.
Один храмовый аккаунт может быть связан только с одним сообществом; при создании обязателен IANA timezone (например,
`Europe/Moscow`), а передача владения запрещена. Для `CLERGY` создаётся обычное сообщество выбранного типа с
создателем в роли `OWNER`. Публичная карточка возвращает `timezone` и `isChurchCommunity`, но никогда не возвращает
`churchAccountUserId`.

Администратор с `community.groups.create` по-прежнему может создать храмовое сообщество от имени подтверждённого
аккаунта через `POST /v1/admin/groups`. Системная модерация не зависит от типа создателя или membership:
`community.groups.moderate` управляет состоянием групп, `community.groups.delete` удаляет их,
`community.members.moderate` управляет участниками, а `community.content.moderate` скрывает и восстанавливает контент.
Сам по себе тип аккаунта `CHURCH` или `CLERGY` административных permissions не выдаёт.

Владелец храмового сообщества меняет timezone через `PATCH /v1/groups/:groupId`. Администратор с permission
`community.groups.moderate` использует `PATCH /v1/admin/groups/:groupId/timezone` и обязан передать безопасную причину
изменения. Каждое фактическое изменение сохраняется в `moderation_events` с действием `CHANGE_TIMEZONE`; изменение
зоны не пересчитывает UTC-моменты сессий в Prayer.

### Контролируемый backfill timezone

Миграция `20260916000000_prayer_schedule_timezone` не назначает существующим храмам произвольный timezone. Она
добавляет nullable-колонку и `NOT VALID` check constraint: новые храмовые сообщества обязаны иметь timezone, а
существующие записи можно подтвердить через административный endpoint. Перед валидацией constraint оператор должен
проверить остаток:

```sql
SELECT id, church_account_user_id
FROM community.groups
WHERE church_account_user_id IS NOT NULL AND timezone IS NULL;
```

После подтверждения всех значений constraint фиксируется отдельным наблюдаемым deployment-шагом:

```sql
ALTER TABLE community.groups VALIDATE CONSTRAINT chk_community_church_group_timezone;
```

Посты, комментарии и direct conversations используют существующие модели и маршруты. По PHP-сценарию пост удаляет
администратор с `community.content.delete_any`, а комментарий — `OWNER` соответствующего сообщества либо такой
администратор. Обычный участник не получает право удаления только потому, что написал комментарий.

Создавать публикации может владелец сообщества либо активный участник, которому владелец явно выдал право через
`PATCH /v1/groups/:groupId/members/:userId/publishing`. Обычная подписка не даёт права публикации. При выходе,
блокировке, удалении или повторном вступлении участника выданное право сбрасывается.

Первоначальная ссылка закрытого сообщества не имеет лимита использований или срока действия и повторно выдаётся
владельцу. Открытый token не хранится: используется AES-GCM и отдельный `COMMUNITY_INVITATION_ENCRYPTION_KEY`.

## Локальный запуск

Скопируйте `.env.example`, настройте PostgreSQL и служебные credentials, затем установите зависимости, примените
миграции и запустите сервис:

```shell
pnpm install --frozen-lockfile
pnpm db:migrate:deploy
pnpm start
```

Compose поднимает отдельные `community-minio` и `community-clamav`; RabbitMQ остаётся общим инфраструктурным проектом.
MinIO Console наружу не публикуется, S3 dev-port доступен только на localhost. Сервис публикует `/health`, `/ready`,
`/openapi`, совместимый alias `/openapi.json`, защищённый `/metrics` и пользовательский API под `/v1`.

## Файлы Community

Community не использует универсальный `STORAGE_BASE_URL` и не имеет credentials к MinIO других сервисов. Bucket
`community-private` принадлежит только этому сервису. Поток загрузки:

1. upload-url endpoint создаёт `UploadSession`, серверный key под `tmp/` и короткоживущий presigned PUT;
2. клиент загружает байты с возвращёнными подписанными headers;
3. confirm принимает только `uploadSessionId`, атомарно проверяет владельца, ресурс, TTL и состояние;
4. Community выполняет HEAD, читает файл с жёстким size limit, сверяет реальный MIME и SHA-256;
5. ClamAV проверяет файл fail-closed; avatar/cover дополнительно декодируются, resize-ятся и кодируются Sharp в WebP
   без исходных metadata;
6. только после этого создаётся `StoredObject` и доменная связь.

Размер, MIME, число файлов и пользовательская квота задаются `COMMUNITY_*`/`MAX_*` переменными. Скачивание выдаёт
короткоживущий presigned URL только после ACL-проверки группы, поста или диалога. Постоянные signed URL в БД не
хранятся. Cleanup worker удаляет expired temp objects, восстанавливает просроченные leases и исполняет durable
`storage_cleanup_jobs`; перед удалением он повторно проверяет, что допустимой доменной ссылки нет.

## Event Bus и события Identity

Community публикует через transactional outbox и publisher confirms только безопасные versioned facts:

- `community.group.created.v1`;
- `community.group.updated.v1`;
- `community.group.deleted.v1`;
- `community.post.published.v1`;
- `community.post.deleted.v1`.

Полные тексты, персональные данные, object keys и presigned URL блокируются allowlist-проверкой. Identity consumer
использует manual ACK после локальной транзакции, inbox `(source,eventId)`, delayed retry queue и конечную DLQ.
Разрешены routing keys `identity.account.blocked.v1` и `identity.account.deleted.v1`; canonical envelope
валидируется до обработки. Поддержка `identity.account.unblocked.v1` уже есть в parser, но binding включается только
после добавления этого события в общий catalog/permissions Event Bus.

### Миграционный HTTP fallback

`POST /internal/v1/events/identity` принимает только короткоживущий workload JWT с алгоритмом RS256 в заголовке
`Authorization: Bearer <token>`. Публичный ключ берётся только из dedicated Identity workload JWKS:

```text
http://identity:3000/.well-known/service-jwks.json
```

Пользовательский access-token JWKS для этого endpoint не используется. Обязательные claims:

- `iss=molitva-services`;
- `aud=community-internal`;
- `sub=identity`;
- целочисленные `iat` и `exp` с положительным lifetime не более `SERVICE_JWT_MAX_TTL_SECONDS=300`;
- непустой `jti`;
- точный scope `community.identity.events.write` в разделённой пробелами строке `scope`;
- `kid`, указывающий на RS256 signing key в Identity workload JWKS.

Отсутствующие или невалидные credentials возвращают `401 SERVICE_AUTH_REQUIRED` или
`401 SERVICE_AUTH_INVALID`. Валидный JWT без нужного scope возвращает `403 SERVICE_PERMISSION_REQUIRED`. HMAC,
shared-secret и anonymous fallback для этого endpoint запрещены. При неизвестном `kid` Community немедленно обновляет
workload JWKS. Endpoint сохранён временно для parity-сравнения RabbitMQ consumer и должен быть удалён после
подтверждённого rollout, а не до него.

Producer после v6 rename находится в
`C:\Users\User\molitva\backend\identity\src\services\service-token-service.js`.

## Семантика событий

Поддерживаются `user.blocked`, `user.deleted`, `user.restored` и `church.ready`. Последнее идемпотентно создаёт
основное сообщество активного подтверждённого аккаунта храма. События дедуплицируются по `(source,eventId)`.
Повторный `eventId` с другим effective payload возвращает `409 EVENT_ID_CONFLICT`. Состояние пользователя применяется
только при получении более новой `version`.

Блокировка или удаление владельца группы приостанавливает группу и снимает неактивного владельца с роли `OWNER`,
сохраняя инвариант базы данных. Удаление переводит membership в `REMOVED`. Восстановление обновляет проекцию Identity,
но не возвращает membership, ownership и не активирует приостановленную группу автоматически.

## Production-конфигурация

Основные переменные:

```text
DATABASE_URL=postgresql://...
SHADOW_DATABASE_URL=postgresql://...
METRICS_BEARER_TOKEN=...
IDENTITY_BASE_URL=http://identity:3000
IDENTITY_ACCESS_JWKS_URL=http://identity:3000/.well-known/jwks.json
IDENTITY_SERVICE_JWKS_URL=http://identity:3000/.well-known/service-jwks.json
SERVICE_JWT_ISSUER=molitva-services
COMMUNITY_SERVICE_AUDIENCE=community-internal
IDENTITY_SERVICE_SUBJECT=identity
SERVICE_JWT_TTL_SECONDS=120
SERVICE_JWT_MAX_TTL_SECONDS=300
COMMUNITY_S3_INTERNAL_ENDPOINT=http://community-minio:9000
COMMUNITY_S3_PUBLIC_ENDPOINT=https://community-files.example
COMMUNITY_S3_BUCKET=community-private
COMMUNITY_S3_ACCESS_KEY=...
COMMUNITY_S3_SECRET_KEY=...
CLAMAV_HOST=community-clamav
RABBITMQ_URL=amqps://community:...@rabbitmq/%2Fmolitva
```

`METRICS_TOKEN` и `JWT_JWKS_URL` поддерживаются один migration release как deprecated aliases. Если новое и старое
имена одновременно заданы разными значениями, запуск завершается ошибкой без вывода значений секретов.

`COMMUNITY_SERVICE_PRIVATE_KEY` и `COMMUNITY_SERVICE_KEY_ID` относятся к направлению Community → Identity и нужны для
scoped внутренних вызовов. `IDENTITY_SERVICE_JWKS_URL` относится только к направлению Identity → Community.

## Notifications

Текущих адресных email-сценариев в Community нет, поэтому они не создавались искусственно.
`src/integrations/notifications-client.js` подготовлен для единственного разрешённого контракта
`POST /internal/v1/deliveries`, service JWT с scope `notifications:deliver` и `Idempotency-Key`. Перед включением
`COMMUNITY_NOTIFICATIONS_ENABLED=true` конкретный сценарий обязан добавить локальный durable delivery outbox; приватный
текст и attachment URL нельзя помещать в RabbitMQ.

## Проверка

```shell
pnpm format:check
pnpm lint
pnpm db:validate
pnpm test
pnpm verify
```

Интеграционный набор требует PostgreSQL с применёнными миграциями и запускается без скрытого skip:

```shell
RUN_INTEGRATION_TESTS=true pnpm test:integration
```

Docker Compose явно передаёт `METRICS_BEARER_TOKEN` в контейнер. Внешняя сеть `molitva-backend` должна быть создана
заранее общим monitoring stack.
