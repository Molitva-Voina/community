# Prisma-модели Community

Каждая таблица находится в отдельном `.prisma`-файле. `schema.prisma` содержит
generator/datasource, а `enums.prisma` — общие PostgreSQL enum-типы.

Пользователи принадлежат отдельному сервису Identity, отдельной БД и контейнеру.
Поэтому поля `userId`, `authorUserId`, `actorUserId` и остальные `*UserId`
являются обычными `BigInt`: у них намеренно нет FK и Prisma relationship.
Существование пользователя проверяется через API Identity на уровне приложения.

## Команды

```bash
pnpm db:validate
pnpm db:format
pnpm db:generate
pnpm db:migrate -- --name migration_name
pnpm db:migrate:deploy
pnpm db:migrate:status
pnpm db:studio
```

Для локальных миграций нужны `DATABASE_URL` и отдельная пустая база в
`SHADOW_DATABASE_URL`. В production выполняйте только `db:migrate:deploy`.

Первая миграция содержит ручной SQL для CHECK-ограничений, частичных индексов,
полнотекстового GIN-индекса и `updated_at`-триггеров. Не заменяйте её результатом
простого `prisma migrate diff`: эти конструкции не полностью описываются Prisma
Schema Language.
