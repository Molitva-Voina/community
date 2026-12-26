const settings = require('../config/settings');

const endpointRows = [
  ['get', '/health', 'Проверка процесса'],
  ['get', '/ready', 'Проверка готовности'],
  ['get', '/metrics', 'Prometheus-метрики'],
  ['get', '/internal/v1/automatic-prayer-schedules', 'Включённые недельные расписания для сервиса молитв'],
  ['post', '/internal/v1/events/identity', 'Применить событие состояния пользователя или готовности храма'],
  ['get', '/v1/groups', 'Каталог публичных групп'],
  ['get', '/v1/groups/my', 'Мои группы'],
  ['get', '/v1/prayer-request-topics', 'Готовые темы молитвенных прошений'],
  ['get', '/v1/admin/prayer-request-topics', 'Управление готовыми темами молитвенных прошений'],
  ['post', '/v1/admin/prayer-request-topics', 'Добавить готовую тему молитвенного прошения'],
  ['patch', '/v1/admin/prayer-request-topics/{topicId}', 'Изменить готовую тему молитвенного прошения'],
  ['delete', '/v1/admin/prayer-request-topics/{topicId}', 'Удалить готовую тему из пула'],
  ['get', '/v1/admin/prayer-requests/moderation', 'Общая очередь модерации молитвенных прошений'],
  ['get', '/v1/prayer-requests/my', 'Мои молитвенные прошения'],
  ['get', '/v1/miracles', 'Опубликованные свидетельства о чудесах'],
  ['get', '/v1/miracles/cards', 'Карточки опубликованных чудес и число открытий за 30 дней'],
  ['get', '/v1/miracles/{miracleId}', 'Прочитать опубликованную историю'],
  ['post', '/v1/miracles/{miracleId}/read', 'Учесть открытие опубликованного чуда'],
  ['patch', '/v1/admin/miracles/{miracleId}/tags', 'Изменить теги чуда при модерации или после публикации'],
  ['get', '/v1/miracles/my', 'Мои свидетельства о чудесах'],
  ['post', '/v1/miracles', 'Опубликовать свидетельство о чуде'],
  ['delete', '/v1/miracles/{miracleId}', 'Удалить своё свидетельство о чуде'],
  ['get', '/v1/admin/miracles/moderation', 'Очередь модерации свидетельств о чудесах'],
  ['post', '/v1/admin/miracles/import', 'Импортировать опубликованные свидетельства о чудесах'],
  ['post', '/v1/admin/miracles/{miracleId}/approve', 'Подтвердить свидетельство о чуде'],
  ['post', '/v1/admin/miracles/{miracleId}/reject', 'Отклонить свидетельство о чуде'],
  ['post', '/v1/groups', 'Создать сообщество храма или священнослужителя'],
  ['get', '/v1/groups/{groupId}', 'Карточка группы'],
  ['get', '/v1/groups/{groupId}/schedule', 'Еженедельное расписание молитв'],
  ['get', '/v1/groups/{groupId}/prayer-requests', 'Открытые молитвенные прошения сообщества'],
  ['post', '/v1/groups/{groupId}/prayer-requests', 'Подать молитвенное прошение'],
  ['get', '/v1/groups/{groupId}/prayer-requests/moderation', 'Очередь модерации молитвенных прошений'],
  ['post', '/v1/groups/{groupId}/prayer-requests/{requestId}/approve', 'Одобрить молитвенное прошение'],
  ['post', '/v1/groups/{groupId}/prayer-requests/{requestId}/reject', 'Отклонить молитвенное прошение'],
  ['post', '/v1/groups/{groupId}/prayer-requests/{requestId}/fulfill', 'Удовлетворить открытое прошение'],
  ['patch', '/v1/groups/{groupId}/members/{userId}/permissions', 'Изменить права участника'],
  ['post', '/v1/groups/{groupId}/prayer-requests/{requestId}/close', 'Закрыть молитвенное прошение'],
  ['put', '/v1/groups/{groupId}/schedule', 'Заменить еженедельное расписание молитв'],
  ['patch', '/v1/groups/{groupId}', 'Изменить группу'],
  ['patch', '/v1/groups/{groupId}/settings', 'Изменить настройки сообщества'],
  ['delete', '/v1/groups/{groupId}', 'Удалить группу'],
  ['post', '/v1/groups/{groupId}/archive', 'Архивировать группу'],
  ['post', '/v1/groups/{groupId}/restore', 'Восстановить группу'],
  ['post', '/v1/groups/{groupId}/avatar/upload-url', 'URL загрузки аватара'],
  ['post', '/v1/groups/{groupId}/avatar/confirm', 'Подтвердить аватар'],
  ['get', '/v1/groups/{groupId}/avatar', 'Получить временный URL аватара'],
  ['delete', '/v1/groups/{groupId}/avatar', 'Удалить аватар'],
  ['post', '/v1/groups/{groupId}/cover/upload-url', 'URL загрузки обложки'],
  ['post', '/v1/groups/{groupId}/cover/confirm', 'Подтвердить обложку'],
  ['get', '/v1/groups/{groupId}/cover', 'Получить временный URL обложки'],
  ['delete', '/v1/groups/{groupId}/cover', 'Удалить обложку'],
  ['get', '/v1/groups/{groupId}/members', 'Участники'],
  ['get', '/v1/groups/{groupId}/membership', 'Моё участие'],
  ['post', '/v1/groups/{groupId}/join', 'Вступить'],
  ['delete', '/v1/groups/{groupId}/membership', 'Выйти'],
  ['patch', '/v1/groups/{groupId}/members/{userId}/role', 'Изменить роль'],
  ['patch', '/v1/groups/{groupId}/members/{userId}/publishing', 'Выдать или отозвать право публикации'],
  ['patch', '/v1/groups/{groupId}/members/{userId}/prayer-permission', 'Выдать или отозвать право создавать молитвы'],
  ['patch', '/v1/groups/{groupId}/members/{userId}/schedule-permission', 'Право редактировать расписание'],
  ['patch', '/v1/groups/{groupId}/members/{userId}/settings-permission', 'Выдать или отозвать право настроек'],
  ['post', '/v1/groups/{groupId}/members/{userId}/block', 'Заблокировать участника'],
  ['post', '/v1/groups/{groupId}/members/{userId}/unblock', 'Разблокировать участника'],
  ['delete', '/v1/groups/{groupId}/members/{userId}', 'Удалить участника'],
  ['post', '/v1/groups/{groupId}/transfer-ownership', 'Передать владение'],
  ['get', '/v1/groups/{groupId}/member-events', 'Аудит участников'],
  ['post', '/v1/groups/{groupId}/join-requests', 'Создать заявку'],
  ['get', '/v1/groups/{groupId}/join-requests', 'Заявки группы'],
  ['get', '/v1/join-requests/my', 'Мои заявки'],
  ['delete', '/v1/groups/{groupId}/join-requests/{requestId}', 'Отменить заявку'],
  ['post', '/v1/groups/{groupId}/join-requests/{requestId}/approve', 'Одобрить заявку'],
  ['post', '/v1/groups/{groupId}/join-requests/{requestId}/reject', 'Отклонить заявку'],
  ['get', '/v1/groups/{groupId}/invitations', 'Приглашения'],
  ['post', '/v1/groups/{groupId}/invitations', 'Создать приглашение'],
  ['delete', '/v1/groups/{groupId}/invitations/{invitationId}', 'Отозвать приглашение'],
  ['post', '/v1/group-invitations/accept', 'Принять приглашение'],
  ['get', '/v1/feed', 'Лента'],
  ['get', '/v1/groups/{groupId}/posts', 'Посты группы'],
  ['post', '/v1/groups/{groupId}/posts', 'Создать пост'],
  ['get', '/v1/posts/{postId}', 'Получить пост'],
  ['patch', '/v1/posts/{postId}', 'Изменить пост'],
  ['delete', '/v1/posts/{postId}', 'Удалить пост'],
  ['post', '/v1/posts/{postId}/restore', 'Восстановить пост'],
  ['patch', '/v1/posts/{postId}/comments-visibility', 'Скрыть или показать комментарии поста'],
  ['put', '/v1/posts/{postId}/like', 'Поставить или убрать отметку «Нравится»'],
  ['post', '/v1/posts/{postId}/attachments/upload-url', 'URL вложения поста'],
  ['post', '/v1/posts/{postId}/attachments', 'Подтвердить вложение поста'],
  ['delete', '/v1/posts/{postId}/attachments/{attachmentId}', 'Удалить вложение поста'],
  ['get', '/v1/posts/{postId}/attachments/{attachmentId}/download-url', 'Получить временный URL вложения поста'],
  ['get', '/v1/posts/{postId}/comments', 'Комментарии'],
  ['post', '/v1/posts/{postId}/comments', 'Добавить комментарий'],
  ['patch', '/v1/comments/{commentId}', 'Изменить комментарий'],
  ['delete', '/v1/comments/{commentId}', 'Удалить комментарий'],
  ['post', '/v1/comments/{commentId}/restore', 'Восстановить комментарий'],
  ['get', '/v1/conversations', 'Мои диалоги'],
  ['post', '/v1/conversations/direct', 'Создать direct-диалог'],
  ['get', '/v1/conversations/{conversationId}', 'Получить диалог'],
  ['get', '/v1/conversations/{conversationId}/messages', 'История сообщений'],
  ['post', '/v1/conversations/{conversationId}/messages', 'Отправить сообщение'],
  ['patch', '/v1/messages/{messageId}', 'Изменить сообщение'],
  ['delete', '/v1/messages/{messageId}', 'Удалить сообщение'],
  ['post', '/v1/conversations/{conversationId}/read', 'Отметить прочитанным'],
  ['post', '/v1/conversations/{conversationId}/mute', 'Отключить уведомления'],
  ['delete', '/v1/conversations/{conversationId}/mute', 'Включить уведомления'],
  ['post', '/v1/messages/{messageId}/attachments/upload-url', 'URL вложения сообщения'],
  ['post', '/v1/messages/{messageId}/attachments', 'Подтвердить вложение сообщения'],
  ['delete', '/v1/messages/{messageId}/attachments/{attachmentId}', 'Удалить вложение сообщения'],
  [
    'get',
    '/v1/messages/{messageId}/attachments/{attachmentId}/download-url',
    'Получить временный URL вложения сообщения',
  ],
  ['post', '/v1/support/conversations', 'Создать обращение'],
  ['get', '/v1/support/conversations', 'Мои обращения'],
  ['get', '/v1/support/conversations/{conversationId}', 'Обращение'],
  ['get', '/v1/support/conversations/{conversationId}/messages', 'Сообщения обращения'],
  ['post', '/v1/support/conversations/{conversationId}/messages', 'Ответить в обращении'],
  ['post', '/v1/support/conversations/{conversationId}/close', 'Закрыть обращение'],
  ['post', '/v1/support/conversations/{conversationId}/reopen', 'Переоткрыть обращение'],
  ['post', '/v1/reports', 'Создать жалобу'],
  ['get', '/v1/reports/my', 'Мои жалобы'],
  ['get', '/v1/reports/{reportId}', 'Получить жалобу'],
  ['get', '/v1/admin/groups', 'Административный список групп'],
  ['post', '/v1/admin/groups', 'Создать и привязать сообщество храма'],
  ['get', '/v1/admin/groups/{groupId}', 'Полная карточка группы'],
  ['patch', '/v1/admin/groups/{groupId}/timezone', 'Подтвердить часовой пояс сообщества храма'],
  ['post', '/v1/admin/groups/{groupId}/suspend', 'Приостановить группу'],
  ['post', '/v1/admin/groups/{groupId}/unsuspend', 'Снять приостановку'],
  ['post', '/v1/admin/groups/{groupId}/archive', 'Архивировать группу'],
  ['delete', '/v1/admin/groups/{groupId}', 'Удалить группу'],
  ['get', '/v1/admin/posts', 'Список скрытых и удалённых публикаций'],
  ['post', '/v1/admin/posts/{postId}/hide', 'Скрыть пост'],
  ['post', '/v1/admin/posts/{postId}/restore', 'Восстановить пост'],
  ['post', '/v1/admin/comments/{commentId}/hide', 'Скрыть комментарий'],
  ['post', '/v1/admin/comments/{commentId}/restore', 'Восстановить комментарий'],
  ['post', '/v1/admin/messages/{messageId}/hide', 'Скрыть сообщение'],
  ['post', '/v1/admin/messages/{messageId}/restore', 'Восстановить сообщение'],
  ['post', '/v1/admin/groups/{groupId}/members/{userId}/block', 'Заблокировать участника'],
  ['delete', '/v1/admin/groups/{groupId}/members/{userId}', 'Удалить участника'],
  ['get', '/v1/admin/reports', 'Очередь жалоб'],
  ['get', '/v1/admin/reports/{reportId}', 'Контекст жалобы'],
  ['post', '/v1/admin/reports/{reportId}/assign', 'Назначить жалобу'],
  ['post', '/v1/admin/reports/{reportId}/unassign', 'Снять назначение'],
  ['post', '/v1/admin/reports/{reportId}/start-review', 'Начать проверку'],
  ['post', '/v1/admin/reports/{reportId}/resolve', 'Удовлетворить жалобу'],
  ['post', '/v1/admin/reports/{reportId}/reject', 'Отклонить жалобу'],
  ['get', '/v1/admin/moderation-events', 'Журнал модерации'],
  ['get', '/v1/admin/support/conversations', 'Очередь поддержки'],
  ['get', '/v1/admin/support/conversations/{conversationId}', 'Обращение для оператора'],
  ['post', '/v1/admin/support/conversations/{conversationId}/assign', 'Назначить оператора'],
  ['post', '/v1/admin/support/conversations/{conversationId}/messages', 'Ответ оператора'],
  ['patch', '/v1/admin/support/conversations/{conversationId}/status', 'Сменить статус обращения'],
  ['post', '/v1/admin/support/conversations/{conversationId}/close', 'Закрыть обращение оператором'],
].filter(([, path]) => {
  if (
    !settings.features.automaticPrayerSchedules &&
    (path.endsWith('/schedule-permission') || path.endsWith('/schedule'))
  )
    return false;
  if (!settings.features.prayerRequests && path.includes('prayer-request')) return false;
  if (!settings.features.joinRequests && path.includes('join-requests')) return false;
  if (!settings.features.reports && path.includes('/reports')) return false;
  return true;
});

const anonymousOperations = new Set(['get /health', 'get /ready']);
const metricsOperations = new Set(['get /metrics']);
const identityCallbackOperations = new Set(['post /internal/v1/events/identity']);
const uploadOperations = new Set([
  'post /v1/groups/{groupId}/avatar/upload-url',
  'post /v1/groups/{groupId}/cover/upload-url',
  'post /v1/posts/{postId}/attachments/upload-url',
  'post /v1/messages/{messageId}/attachments/upload-url',
]);
const confirmOperations = new Set([
  'post /v1/groups/{groupId}/avatar/confirm',
  'post /v1/groups/{groupId}/cover/confirm',
  'post /v1/posts/{postId}/attachments',
  'post /v1/messages/{messageId}/attachments',
]);
const optionalAuthOperations = new Set([
  'get /v1/groups',
  'get /v1/prayer-request-topics',
  'get /v1/miracles',
  'get /v1/miracles/cards',
  'get /v1/miracles/{miracleId}',
  'post /v1/miracles/{miracleId}/read',
  'get /v1/groups/{groupId}/prayer-requests',
  'get /v1/groups/{groupId}',
  'get /v1/groups/{groupId}/schedule',
  'get /v1/feed',
  'get /v1/groups/{groupId}/posts',
  'get /v1/posts/{postId}',
  'get /v1/posts/{postId}/comments',
  'get /v1/groups/{groupId}/avatar',
  'get /v1/groups/{groupId}/cover',
  'get /v1/posts/{postId}/attachments/{attachmentId}/download-url',
]);
const responseItemSchemas = new Map([
  ['get /internal/v1/automatic-prayer-schedules', ['AutomaticPrayerSchedule', true]],
  ['post /v1/groups', ['CommunityCreateResult', false]],
  ['get /v1/groups/{groupId}/invitations', ['GroupInvitation', true]],
  ['post /v1/groups/{groupId}/invitations', ['GroupInvitation', false]],
  ['get /v1/groups', ['PublicGroup', true]],
  ['get /v1/groups/{groupId}', ['PublicGroup', false]],
  ['get /v1/groups/{groupId}/schedule', ['GroupWeeklySchedule', false]],
  ['put /v1/groups/{groupId}/schedule', ['GroupWeeklySchedule', false]],
  ['get /v1/feed', ['PublicPost', true]],
  ['get /v1/groups/{groupId}/posts', ['PublicPost', true]],
  ['get /v1/posts/{postId}', ['PublicPost', false]],
  ['get /v1/posts/{postId}/comments', ['PublicComment', true]],
  ['get /v1/groups/{groupId}/members', ['PublicMember', true]],
  ['get /v1/prayer-request-topics', ['PrayerRequestTopic', true]],
  ['get /v1/admin/prayer-request-topics', ['PrayerRequestTopicAdmin', true]],
  ['post /v1/admin/prayer-request-topics', ['PrayerRequestTopicAdmin', false]],
  ['patch /v1/admin/prayer-request-topics/{topicId}', ['PrayerRequestTopicAdmin', false]],
  ['get /v1/admin/prayer-requests/moderation', ['PrayerRequestPrivate', true]],
  ['get /v1/prayer-requests/my', ['PrayerRequestPrivate', true]],
  ['get /v1/groups/{groupId}/prayer-requests', ['PrayerRequestPublic', true]],
  ['post /v1/groups/{groupId}/prayer-requests', ['PrayerRequestPrivate', false]],
  ['get /v1/groups/{groupId}/prayer-requests/moderation', ['PrayerRequestPrivate', true]],
  ['post /v1/groups/{groupId}/prayer-requests/{requestId}/approve', ['PrayerRequestPrivate', false]],
  ['post /v1/groups/{groupId}/prayer-requests/{requestId}/reject', ['PrayerRequestPrivate', false]],
  ['post /v1/groups/{groupId}/prayer-requests/{requestId}/fulfill', ['PrayerRequestFulfilled', false]],
  ['patch /v1/groups/{groupId}/members/{userId}/permissions', ['MemberPermissions', false]],
  ['post /v1/groups/{groupId}/prayer-requests/{requestId}/close', ['PrayerRequestPrivate', false]],
  ['get /v1/miracles', ['MiraclePublic', true]],
  ['get /v1/miracles/cards', ['MiracleCard', true]],
  ['get /v1/miracles/{miracleId}', ['MiraclePublic', false]],
  ['post /v1/miracles/{miracleId}/read', ['MiracleRead', false]],
  ['patch /v1/admin/miracles/{miracleId}/tags', ['MiracleTags', false]],
  ['get /v1/miracles/my', ['MiraclePrivate', true]],
  ['post /v1/miracles', ['MiraclePrivate', false]],
  ['get /v1/admin/miracles/moderation', ['MiraclePrivate', true]],
  ['post /v1/admin/miracles/{miracleId}/approve', ['MiraclePrivate', false]],
  ['post /v1/admin/miracles/{miracleId}/reject', ['MiraclePrivate', false]],
]);
const requestItemSchemas = new Map([
  ['post /v1/groups', 'ReligiousCommunityCreateRequest'],
  ['post /v1/admin/groups', 'ChurchGroupCreateRequest'],
  ['patch /v1/groups/{groupId}', 'GroupUpdateRequest'],
  ['patch /v1/groups/{groupId}/settings', 'GroupSettingsUpdateRequest'],
  ['put /v1/groups/{groupId}/schedule', 'GroupWeeklyScheduleReplaceRequest'],
  ['patch /v1/admin/groups/{groupId}/timezone', 'AdminTimezoneUpdateRequest'],
  ['patch /v1/groups/{groupId}/members/{userId}/publishing', 'PublishingPermissionRequest'],
  ['patch /v1/groups/{groupId}/members/{userId}/prayer-permission', 'PrayerPermissionRequest'],
  ['patch /v1/groups/{groupId}/members/{userId}/permissions', 'MemberPermissions'],
  ['patch /v1/groups/{groupId}/members/{userId}/schedule-permission', 'SchedulePermissionRequest'],
  ['patch /v1/groups/{groupId}/members/{userId}/settings-permission', 'SettingsPermissionRequest'],
  ['patch /v1/posts/{postId}/comments-visibility', 'PostCommentsVisibilityRequest'],
  ['put /v1/posts/{postId}/like', 'PostLikeRequest'],
  ['post /v1/groups/{groupId}/prayer-requests', 'PrayerRequestCreateRequest'],
  ['post /v1/admin/prayer-request-topics', 'PrayerRequestTopicCreateRequest'],
  ['patch /v1/admin/prayer-request-topics/{topicId}', 'PrayerRequestTopicUpdateRequest'],
  ['post /v1/groups/{groupId}/prayer-requests/{requestId}/approve', 'PrayerRequestReviewRequest'],
  ['post /v1/groups/{groupId}/prayer-requests/{requestId}/reject', 'PrayerRequestReviewRequest'],
  ['post /v1/miracles', 'MiracleCreateRequest'],
  ['patch /v1/admin/miracles/{miracleId}/tags', 'MiracleTagsRequest'],
  ['post /v1/admin/miracles/import', 'MiracleImportRequest'],
  ['post /v1/admin/miracles/{miracleId}/approve', 'MiracleReviewRequest'],
  ['post /v1/admin/miracles/{miracleId}/reject', 'MiracleReviewRequest'],
]);

function successSchema(method, path) {
  const match = responseItemSchemas.get(`${method} ${path}`);
  if (!match) return { $ref: '#/components/schemas/Success' };
  const [name, list] = match;
  return {
    type: 'object',
    additionalProperties: false,
    required: ['data', 'meta'],
    properties: {
      data: list
        ? { type: 'array', items: { $ref: `#/components/schemas/${name}` } }
        : { $ref: `#/components/schemas/${name}` },
      meta: { $ref: '#/components/schemas/ResponseMeta' },
    },
  };
}
const paths = {};
for (const [method, path, summary] of endpointRows) {
  const identityCallback = identityCallbackOperations.has(`${method} ${path}`);
  const requestItemSchema = requestItemSchemas.get(`${method} ${path}`);
  const parameters = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => ({
    name: match[1],
    in: 'path',
    required: true,
    schema: { type: 'string', pattern: '^[1-9][0-9]*$' },
    example: '123',
  }));
  if (method === 'get' && ['/v1/groups', '/v1/groups/my', '/v1/miracles'].includes(path)) {
    const miracles = path === '/v1/miracles';
    parameters.push({
      name: 'q',
      in: 'query',
      description: miracles ? 'Заголовок или текст свидетельства' : 'Название, описание, имя основателя или храм',
      schema: { type: 'string', minLength: 1, maxLength: miracles ? 150 : 100 },
    });
  }
  const scheduleFeed = path === '/internal/v1/automatic-prayer-schedules';
  if (scheduleFeed)
    parameters.push({ name: 'groupId', in: 'query', schema: { type: 'string', pattern: '^[1-9][0-9]*$' } });
  else if (method === 'get' && path.includes('/v1/'))
    parameters.push(
      { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
      { name: 'cursor', in: 'query', schema: { type: 'string' } },
    );
  if (method === 'get' && ['/v1/groups', '/v1/groups/my', '/v1/miracles', '/v1/miracles/cards'].includes(path))
    parameters.push({ name: 'tagId', in: 'query', schema: { type: 'integer', minimum: 1 } });
  if (method === 'get' && path === '/v1/groups')
    parameters.push({ name: 'activity', in: 'query', schema: { type: 'string', enum: ['30d'] } });
  paths[path] ??= {};
  paths[path][method] = {
    summary,
    ...((method === 'patch' && path === '/v1/groups/{groupId}') ||
    (method === 'post' && ['/v1/groups', '/v1/admin/groups'].includes(path))
      ? { description: 'tagIds — от одного до пяти разных числовых id из /api/v1/library/tags. Изменять теги может владелец.' }
      : {}),
    operationId: `${method}_${path.replace(/[^a-zA-Z0-9]+/g, '_')}`,
    security: scheduleFeed
      ? [{ prayerServiceAuth: [] }]
      : identityCallback
        ? [{ identityServiceAuth: [] }]
        : metricsOperations.has(`${method} ${path}`)
          ? [{ metricsAuth: [] }]
          : optionalAuthOperations.has(`${method} ${path}`)
            ? [{}, { bearerAuth: [] }]
            : anonymousOperations.has(`${method} ${path}`)
              ? []
              : [{ bearerAuth: [] }],
    parameters,
    ...(identityCallback ? { deprecated: true } : {}),
    ...(identityCallback
      ? {
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/IdentityEvent' },
                example: {
                  eventId: '550e8400-e29b-41d4-a716-446655440000',
                  type: 'user.blocked',
                  userId: '42',
                  version: '8',
                  occurredAt: '2026-09-05T12:00:00.000Z',
                },
              },
            },
          },
        }
      : method !== 'get' && method !== 'delete'
        ? {
            requestBody: {
              required: false,
              content: {
                'application/json': {
                  schema: uploadOperations.has(`${method} ${path}`)
                    ? { $ref: '#/components/schemas/UploadRequest' }
                    : confirmOperations.has(`${method} ${path}`)
                      ? { $ref: '#/components/schemas/UploadConfirm' }
                      : requestItemSchema
                        ? { $ref: `#/components/schemas/${requestItemSchema}` }
                        : { type: 'object', additionalProperties: true },
                  example: uploadOperations.has(`${method} ${path}`)
                    ? {
                        originalName: 'photo.jpg',
                        mimeType: 'image/jpeg',
                        sizeBytes: 12345,
                        checksumSha256: 'a'.repeat(64),
                      }
                    : confirmOperations.has(`${method} ${path}`)
                      ? { uploadSessionId: '550e8400-e29b-41d4-a716-446655440000' }
                      : requestItemSchema === 'ReligiousCommunityCreateRequest'
                        ? {
                            name: 'Приходское сообщество',
                            description: 'Сообщество прихожан',
                            groupType: 'PUBLIC',
                            timezone: 'Europe/Moscow',
                          }
                        : requestItemSchema === 'ChurchGroupCreateRequest'
                          ? {
                              ownerUserId: '42',
                              name: 'Храм святителя Николая',
                              description: 'Официальное сообщество храма',
                              timezone: 'Europe/Moscow',
                            }
                          : requestItemSchema === 'GroupUpdateRequest'
                            ? { timezone: 'Europe/Moscow' }
                            : requestItemSchema === 'GroupWeeklyScheduleReplaceRequest'
                              ? {
                                  timezone: 'Europe/Moscow',
                                  windows: [
                                    { weekday: 1, startMinute: 540, endMinute: 600, label: 'Утренняя молитва' },
                                  ],
                                }
                              : requestItemSchema === 'AdminTimezoneUpdateRequest'
                                ? { timezone: 'Europe/Moscow', reason: 'confirmed_by_church_administrator' }
                                : requestItemSchema === 'PostCommentsVisibilityRequest'
                                  ? { hidden: true }
                                  : { reason: 'Нарушение правил' },
                },
              },
            },
          }
        : {}),
    responses: {
      [method === 'post' && ['Создать', 'Добавить', 'Отправить'].some((word) => summary.startsWith(word))
        ? '201'
        : '200']: {
        description: 'Успешный ответ',
        content: {
          'application/json': {
            schema: successSchema(method, path),
            example: {
              data: { id: '123' },
              meta: { requestId: '550e8400-e29b-41d4-a716-446655440000', nextCursor: null },
            },
          },
        },
      },
      400: { $ref: '#/components/responses/Error' },
      401: identityCallback
        ? {
            description: 'Identity service JWT отсутствует или невалиден',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          }
        : { $ref: '#/components/responses/Error' },
      403: identityCallback
        ? {
            description: 'JWT не содержит scope community.identity.events.write',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          }
        : { $ref: '#/components/responses/Error' },
      404: { $ref: '#/components/responses/Error' },
      409: { $ref: '#/components/responses/Error' },
      422: { $ref: '#/components/responses/Error' },
      429: { $ref: '#/components/responses/Error' },
      503: { $ref: '#/components/responses/Error' },
    },
  };
}

module.exports = {
  openapi: '3.1.0',
  info: {
    title: 'Molitva Community Service API',
    version: '2.0.0',
    description:
      'API сообществ с безопасным анонимным чтением public-контента. ' +
      'Переданный некорректный Bearer никогда не понижается до guest. ' +
      'Все BIGINT ID представлены строками.',
  },
  servers: [{ url: '/' }],
  paths,
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      metricsAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'opaque machine credential' },
      prayerServiceAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'RS256 service JWT',
        description: 'Prayer workload JWT with scope community.schedules.read.',
      },
      identityServiceAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'RS256 service JWT',
        description:
          'Identity workload JWT from /.well-known/service-jwks.json; requires scope community.identity.events.write.',
      },
    },
    schemas: {
      ResponseMeta: {
        type: 'object',
        additionalProperties: false,
        required: ['requestId'],
        properties: {
          requestId: { type: 'string', format: 'uuid' },
          nextCursor: { type: ['string', 'null'] },
          founderSearchUnavailable: { type: 'boolean', description: 'Поиск сообществ выполнен без имён основателей' },
        },
      },
      IdentityEvent: {
        type: 'object',
        additionalProperties: false,
        required: ['eventId', 'type', 'userId', 'version', 'occurredAt'],
        properties: {
          eventId: { type: 'string', format: 'uuid' },
          type: { type: 'string', enum: ['user.blocked', 'user.deleted', 'user.restored', 'church.ready'] },
          userId: { type: 'string', pattern: '^[1-9][0-9]*$' },
          version: { type: 'string', pattern: '^[1-9][0-9]*$' },
          occurredAt: { type: 'string', format: 'date-time' },
        },
      },
      UploadRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['originalName', 'mimeType', 'sizeBytes', 'checksumSha256'],
        properties: {
          originalName: { type: 'string', minLength: 1, maxLength: 255 },
          mimeType: { type: 'string' },
          sizeBytes: { type: 'integer', minimum: 1 },
          checksumSha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
        },
      },
      UploadConfirm: {
        type: 'object',
        additionalProperties: false,
        required: ['uploadSessionId'],
        properties: {
          uploadSessionId: { type: 'string', format: 'uuid' },
          sortOrder: { type: 'integer', minimum: 0, maximum: 1000 },
        },
      },
      Success: {
        type: 'object',
        required: ['data', 'meta'],
        properties: { data: {}, meta: { $ref: '#/components/schemas/ResponseMeta' } },
      },
      PublicProfile: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'displayName', 'avatarUrl'],
        properties: {
          id: { type: 'string', pattern: '^[1-9][0-9]*$' },
          displayName: { type: 'string' },
          avatarUrl: { type: ['string', 'null'], format: 'uri' },
        },
      },
      PublicGroup: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'name',
          'description',
          'groupType',
          'timezone',
          'allowComments',
          'isChurchCommunity',
          'avatarUrl',
          'coverUrl',
          'memberCount',
          'postCount',
          'createdAt',
          'updatedAt',
        ],
        properties: {
          founderName: { type: 'string', description: 'Публичное имя основателя при совпадении с запросом' },
          id: { type: 'string' },
          name: { type: 'string' },
          description: { type: ['string', 'null'] },
          groupType: { enum: ['PUBLIC', 'INVITE_ONLY'] },
          timezone: {
            type: ['string', 'null'],
            maxLength: 255,
            description: 'IANA timezone; обязательно для сообщества храма',
            example: 'Europe/Moscow',
          },
          allowComments: { type: 'boolean' },
          autoPrayerSchedule: { type: 'boolean' },
          isChurchCommunity: { type: 'boolean' },
          avatarUrl: { type: ['string', 'null'], format: 'uri' },
          coverUrl: { type: ['string', 'null'], format: 'uri' },
          hasCover: { type: 'boolean', description: 'У сообщества есть обложка' },
          memberCount: { type: 'integer', minimum: 0 },
          postCount: { type: 'integer', minimum: 0 },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
          membership: {
            oneOf: [
              { type: 'null' },
              {
                type: 'object',
                additionalProperties: false,
                required: ['role', 'status', 'canPublish', 'canCreatePrayer', 'canEditSchedule', 'canManageSettings', 'canFulfillPrayerRequests'],
                properties: {
                  role: { enum: ['OWNER', 'MODERATOR', 'MEMBER'] },
                  status: { enum: ['INVITED', 'ACTIVE', 'BLOCKED', 'LEFT', 'REMOVED'] },
                  canPublish: { type: 'boolean' },
                  canCreatePrayer: { type: 'boolean' },
                  canEditSchedule: { type: 'boolean' },
                  canManageSettings: { type: 'boolean' },
                  canFulfillPrayerRequests: { type: 'boolean' },
                },
              },
            ],
          },
        },
      },
      InitialInvitation: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'token', 'maxUses', 'useCount', 'expiresAt'],
        properties: {
          id: { type: 'string', pattern: '^[1-9][0-9]*$' },
          token: { type: 'string', minLength: 40 },
          maxUses: { type: ['integer', 'null'], minimum: 1 },
          useCount: { type: 'integer', minimum: 0 },
          expiresAt: { type: ['string', 'null'], format: 'date-time' },
        },
      },
      GroupInvitation: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'groupId',
          'invitedUserId',
          'createdByUserId',
          'maxUses',
          'useCount',
          'expiresAt',
          'revokedByUserId',
          'revokedAt',
          'createdAt',
          'legacyPermanent',
        ],
        properties: {
          id: { type: 'string', pattern: '^[1-9][0-9]*$' },
          groupId: { type: 'string', pattern: '^[1-9][0-9]*$' },
          invitedUserId: { type: ['string', 'null'], pattern: '^[1-9][0-9]*$' },
          createdByUserId: { type: 'string', pattern: '^[1-9][0-9]*$' },
          maxUses: { type: ['integer', 'null'], minimum: 1 },
          useCount: { type: 'integer', minimum: 0 },
          expiresAt: { type: ['string', 'null'], format: 'date-time' },
          revokedByUserId: { type: ['string', 'null'], pattern: '^[1-9][0-9]*$' },
          revokedAt: { type: ['string', 'null'], format: 'date-time' },
          createdAt: { type: 'string', format: 'date-time' },
          legacyPermanent: { type: 'boolean' },
          token: {
            type: 'string',
            minLength: 20,
            description: 'Повторно возвращается только для постоянной PHP invite-ссылки',
          },
        },
      },
      CommunityCreateResult: {
        allOf: [
          { $ref: '#/components/schemas/PublicGroup' },
          {
            type: 'object',
            required: ['initialInvitation'],
            properties: {
              initialInvitation: {
                oneOf: [{ type: 'null' }, { $ref: '#/components/schemas/InitialInvitation' }],
              },
            },
          },
        ],
      },
      GroupScheduleWindow: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'weekday', 'startMinute', 'endMinute', 'label'],
        properties: {
          id: { type: 'string', pattern: '^[1-9][0-9]*$' },
          prayerName: { type: ['string', 'null'] },
          weekday: { type: 'integer', minimum: 1, maximum: 7, description: '1 — понедельник, 7 — воскресенье' },
          startMinute: { type: 'integer', minimum: 0, maximum: 1439 },
          endMinute: { type: 'integer', minimum: 1, maximum: 1440 },
          prayerTextId: { type: ['string', 'null'], pattern: '^[1-9][0-9]*$' },
          label: { type: ['string', 'null'], maxLength: 100 },
        },
      },
      GroupWeeklySchedule: {
        type: 'object',
        additionalProperties: false,
        required: ['groupId', 'timezone', 'windows'],
        properties: {
          groupId: { type: 'string', pattern: '^[1-9][0-9]*$' },
          timezone: { type: 'string', maxLength: 255, example: 'Europe/Moscow' },
          windows: { type: 'array', maxItems: 35, items: { $ref: '#/components/schemas/GroupScheduleWindow' } },
        },
      },
      AutomaticPrayerSchedule: {
        type: 'object',
        required: ['groupId', 'groupName', 'groupType', 'ownerUserId', 'timezone', 'windows'],
        properties: {
          groupId: { type: 'string' },
          groupName: { type: 'string' },
          groupType: { type: 'string', enum: ['PUBLIC', 'INVITE_ONLY'] },
          ownerUserId: { type: 'string' },
          timezone: { type: 'string' },
          windows: { type: 'array', items: { $ref: '#/components/schemas/GroupScheduleWindow' } },
        },
      },
      GroupWeeklyScheduleReplaceRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['timezone', 'windows'],
        properties: {
          timezone: { type: 'string', maxLength: 255, example: 'Europe/Moscow' },
          autoPrayerSchedule: { type: 'boolean' },
          windows: {
            type: 'array',
            maxItems: 35,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['weekday', 'startMinute', 'endMinute'],
              properties: {
                weekday: { type: 'integer', minimum: 1, maximum: 7 },
                startMinute: { type: 'integer', minimum: 0, maximum: 1439 },
                endMinute: { type: 'integer', minimum: 1, maximum: 1440 },
                prayerTextId: { type: ['string', 'null'], pattern: '^[1-9][0-9]*$' },
                label: { type: ['string', 'null'], maxLength: 100 },
              },
            },
          },
        },
      },
      PrayerRequestTopic: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'code', 'name', 'description'],
        properties: {
          id: { type: 'string', pattern: '^[1-9][0-9]*$' },
          code: { type: 'string', maxLength: 64 },
          name: { type: 'string', maxLength: 120 },
          description: { type: ['string', 'null'], maxLength: 500 },
        },
      },
      PrayerRequestTopicAdmin: {
        allOf: [
          { $ref: '#/components/schemas/PrayerRequestTopic' },
          {
            type: 'object',
            required: ['isActive', 'createdAt', 'updatedAt'],
            properties: {
              isActive: { type: 'boolean' },
              createdAt: { type: 'string', format: 'date-time' },
              updatedAt: { type: 'string', format: 'date-time' },
            },
          },
        ],
      },
      PrayerRequestTopicCreateRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'description'],
        properties: {
          code: { type: 'string', minLength: 2, maxLength: 64, pattern: '^[a-z0-9][a-z0-9_-]*$' },
          name: { type: 'string', minLength: 2, maxLength: 120 },
          description: { type: ['string', 'null'], maxLength: 500 },
        },
      },
      PrayerRequestTopicUpdateRequest: {
        type: 'object',
        additionalProperties: false,
        minProperties: 1,
        properties: {
          name: { type: 'string', minLength: 2, maxLength: 120 },
          description: { type: ['string', 'null'], maxLength: 500 },
          isActive: { type: 'boolean' },
        },
      },
      PrayerRequestCreateRequest: {
        type: 'object',
        additionalProperties: false,
        description: 'Ровно одно поле: готовая тема публикуется сразу, собственный текст отправляется на модерацию.',
        properties: {
          topicId: { type: 'string', pattern: '^[1-9][0-9]*$' },
          customText: { type: 'string', minLength: 10, maxLength: 2000 },
        },
        oneOf: [{ required: ['topicId'] }, { required: ['customText'] }],
      },
      PrayerRequestReviewRequest: {
        type: 'object',
        additionalProperties: false,
        properties: { reason: { type: 'string', minLength: 1, maxLength: 1000 } },
      },
      PrayerRequestPublic: {
        type: 'object',
        additionalProperties: true,
        required: ['id', 'group', 'topic', 'text', 'status', 'createdAt'],
        properties: {
          id: { type: 'string', pattern: '^[1-9][0-9]*$' },
          group: {
            type: 'object',
            required: ['id', 'name'],
            properties: { id: { type: 'string' }, name: { type: 'string' } },
          },
          topic: { oneOf: [{ $ref: '#/components/schemas/PrayerRequestTopic' }, { type: 'null' }] },
          text: { type: 'string' },
          status: { enum: ['PENDING', 'OPEN', 'REJECTED', 'CLOSED', 'FULFILLED'], description: 'В публичной выдаче всегда OPEN' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      PrayerRequestFulfilled: {
        type: 'object',
        required: ['id', 'status', 'closedAt'],
        properties: {
          id: { type: 'string' },
          status: { enum: ['FULFILLED'] },
          closedAt: { type: 'string', format: 'date-time' },
        },
      },
      MemberPermissions: {
        type: 'object',
        additionalProperties: false,
        minProperties: 1,
        properties: {
          canPublish: { type: 'boolean' },
          canCreatePrayer: { type: 'boolean' },
          canEditSchedule: { type: 'boolean' },
          canManageSettings: { type: 'boolean' },
          canFulfillPrayerRequests: { type: 'boolean' },
        },
      },
      PrayerRequestPrivate: {
        allOf: [
          { $ref: '#/components/schemas/PrayerRequestPublic' },
          {
            type: 'object',
            required: ['requester', 'moderationReason', 'moderatedAt', 'closedAt'],
            properties: {
              requester: { $ref: '#/components/schemas/PublicProfile' },
              status: { enum: ['PENDING', 'OPEN', 'REJECTED', 'CLOSED', 'FULFILLED'] },
              moderationReason: { type: ['string', 'null'] },
              moderatedAt: { type: ['string', 'null'], format: 'date-time' },
              closedAt: { type: ['string', 'null'], format: 'date-time' },
            },
          },
        ],
      },
      RequiredCatalogTags: {
        allOf: [{ $ref: '#/components/schemas/CatalogTagIds' }, { type: 'array', minItems: 1 }],
      },
      CatalogTagIds: {
        type: 'array',
        uniqueItems: true,
        maxItems: 5,
        items: { type: 'integer', minimum: 1, maximum: 2147483647 },
      },
      MiracleCard: {
        type: 'object',
        required: ['id', 'name', 'tagIds', 'reads'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          tagIds: { $ref: '#/components/schemas/CatalogTagIds' },
          reads: { type: 'integer', minimum: 0 },
        },
      },
      MiracleRead: { type: 'object', required: ['recorded'], properties: { recorded: { type: 'boolean' } } },
      MiracleTagsRequest: {
        type: 'object',
        required: ['tagIds'],
        additionalProperties: false,
        properties: { tagIds: { $ref: '#/components/schemas/RequiredCatalogTags' } },
      },
      MiracleTags: {
        type: 'object',
        required: ['id', 'tagIds'],
        properties: { id: { type: 'string' }, tagIds: { $ref: '#/components/schemas/CatalogTagIds' } },
      },
      MiraclePublic: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'title',
          'body',
          'status',
          'trustedAuthor',
          'publishedByPlatform',
          'authorAccountKind',
          'author',
          'publishedAt',
          'createdAt',
        ],
        properties: {
          id: { type: 'string', pattern: '^[1-9][0-9]*$' },
          tagIds: { $ref: '#/components/schemas/CatalogTagIds' },
          title: { type: 'string', minLength: 5, maxLength: 180 },
          body: { type: 'string', minLength: 30, maxLength: 50000 },
          status: { enum: ['PENDING', 'PUBLISHED', 'REJECTED'], description: 'В публичной выдаче всегда PUBLISHED' },
          trustedAuthor: { type: 'boolean' },
          publishedByPlatform: { type: 'boolean', description: 'Материал опубликован редакцией площадки' },
          authorAccountKind: { type: ['string', 'null'], enum: ['LAYPERSON', 'CLERGY', 'CHURCH', null] },
          author: { $ref: '#/components/schemas/PublicProfile' },
          publishedAt: { type: ['string', 'null'], format: 'date-time' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      MiraclePrivate: {
        allOf: [
          { $ref: '#/components/schemas/MiraclePublic' },
          {
            type: 'object',
            required: ['moderationReason', 'moderatedAt'],
            properties: {
              status: { enum: ['PENDING', 'PUBLISHED', 'REJECTED'] },
              moderationReason: { type: ['string', 'null'], maxLength: 1000 },
              moderatedAt: { type: ['string', 'null'], format: 'date-time' },
            },
          },
        ],
      },
      MiracleCreateRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'body', 'tagIds'],
        properties: {
          tagIds: { $ref: '#/components/schemas/RequiredCatalogTags' },
          title: { type: 'string', minLength: 5, maxLength: 180 },
          body: { type: 'string', minLength: 30, maxLength: 10000 },
        },
      },
      MiracleReviewRequest: {
        type: 'object',
        additionalProperties: false,
        properties: { reason: { type: 'string', minLength: 1, maxLength: 1000 } },
      },
      MiracleImportRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['items', 'tagIds'],
        properties: {
          tagIds: { $ref: '#/components/schemas/RequiredCatalogTags' },
          sourceFilename: { type: 'string', minLength: 1, maxLength: 255 },
          items: {
            type: 'array',
            minItems: 1,
            maxItems: 500,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['title', 'body'],
              properties: {
                title: { type: 'string', minLength: 5, maxLength: 180 },
                body: { type: 'string', minLength: 30, maxLength: 50000 },
              },
            },
          },
        },
      },
      ChurchGroupCreateRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['tagIds', 'ownerUserId', 'name', 'description', 'timezone'],
        properties: {
          tagIds: { $ref: '#/components/schemas/RequiredCatalogTags' },
          ownerUserId: { type: 'string', pattern: '^[1-9][0-9]*$' },
          name: { type: 'string', minLength: 1, maxLength: 100 },
          description: { type: 'string', minLength: 1, maxLength: 5000 },
          allowComments: { type: 'boolean', default: true },
          timezone: { type: 'string', maxLength: 255, example: 'Europe/Moscow' },
        },
      },
      ReligiousCommunityCreateRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['tagIds', 'name', 'description'],
        properties: {
          tagIds: { $ref: '#/components/schemas/RequiredCatalogTags' },
          name: { type: 'string', minLength: 1, maxLength: 100 },
          description: { type: 'string', minLength: 1, maxLength: 5000 },
          groupType: {
            enum: ['PUBLIC', 'INVITE_ONLY'],
            default: 'PUBLIC',
            description: 'Закрытое сообщество атомарно возвращает initialInvitation',
          },
          allowComments: { type: 'boolean', default: true },
          timezone: {
            type: 'string',
            maxLength: 255,
            description: 'IANA timezone, обязательный для аккаунта храма и не используемый для священнослужителя',
            example: 'Europe/Moscow',
          },
        },
      },
      GroupUpdateRequest: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tagIds: { $ref: '#/components/schemas/RequiredCatalogTags' },
          name: { type: 'string', minLength: 1, maxLength: 100 },
          description: { type: 'string', minLength: 1, maxLength: 5000 },
          groupType: { enum: ['PUBLIC', 'INVITE_ONLY'] },
          allowComments: { type: 'boolean' },
          timezone: { type: 'string', maxLength: 255, example: 'Europe/Moscow' },
        },
      },
      GroupSettingsUpdateRequest: {
        type: 'object',
        additionalProperties: false,
        properties: {
          autoPrayerSchedule: { type: 'boolean' },
          allowComments: { type: 'boolean' },
        },
      },
      AdminTimezoneUpdateRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['timezone', 'reason'],
        properties: {
          timezone: { type: 'string', maxLength: 255, example: 'Europe/Moscow' },
          reason: { type: 'string', minLength: 1, maxLength: 5000 },
        },
      },
      PublishingPermissionRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['canPublish'],
        properties: { canPublish: { type: 'boolean' } },
      },
      PrayerPermissionRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['canCreatePrayer'],
        properties: { canCreatePrayer: { type: 'boolean' } },
      },
      SchedulePermissionRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['canEditSchedule'],
        properties: { canEditSchedule: { type: 'boolean' } },
      },
      SettingsPermissionRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['canManageSettings'],
        properties: { canManageSettings: { type: 'boolean' } },
      },
      PostCommentsVisibilityRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['hidden'],
        properties: { hidden: { type: 'boolean' } },
      },
      PostLikeRequest: {
        type: 'object',
        additionalProperties: false,
        required: ['liked'],
        properties: { liked: { type: 'boolean' } },
      },
      PublicAttachment: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'originalName', 'mimeType', 'sizeBytes', 'sortOrder', 'url'],
        properties: {
          id: { type: 'string' },
          originalName: { type: 'string' },
          mimeType: { type: 'string' },
          sizeBytes: { type: 'string' },
          sortOrder: { type: 'integer' },
          url: { type: ['string', 'null'], format: 'uri' },
        },
      },
      PublicPost: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'group',
          'author',
          'title',
          'body',
          'commentsHidden',
          'commentsAllowed',
          'createdAt',
          'updatedAt',
          'editedAt',
          'commentCount',
          'likeCount',
          'likedByMe',
          'attachments',
        ],
        properties: {
          id: { type: 'string' },
          group: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'name', 'avatarUrl'],
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              avatarUrl: { type: ['string', 'null'], format: 'uri' },
            },
          },
          author: { $ref: '#/components/schemas/PublicProfile' },
          title: { type: 'string' },
          body: { type: 'string' },
          commentsHidden: { type: 'boolean' },
          commentsAllowed: { type: 'boolean' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
          editedAt: { type: ['string', 'null'], format: 'date-time' },
          commentCount: { type: 'integer', minimum: 0 },
          likeCount: { type: 'integer', minimum: 0 },
          likedByMe: { type: 'boolean' },
          attachments: { type: 'array', items: { $ref: '#/components/schemas/PublicAttachment' } },
        },
      },
      PublicComment: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'postId', 'author', 'body', 'createdAt', 'updatedAt', 'editedAt'],
        properties: {
          id: { type: 'string' },
          postId: { type: 'string' },
          author: { $ref: '#/components/schemas/PublicProfile' },
          body: { type: 'string' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
          editedAt: { type: ['string', 'null'], format: 'date-time' },
        },
      },
      PublicMember: {
        type: 'object',
        additionalProperties: false,
        required: [
          'user',
          'role',
          'canPublish',
          'canCreatePrayer',
          'canEditSchedule',
          'canManageSettings',
          'canFulfillPrayerRequests',
        ],
        properties: {
          user: { $ref: '#/components/schemas/PublicProfile' },
          role: { enum: ['OWNER', 'MODERATOR', 'MEMBER'] },
          canPublish: { type: 'boolean' },
          canCreatePrayer: { type: 'boolean' },
          canEditSchedule: { type: 'boolean' },
          canManageSettings: { type: 'boolean' },
          canFulfillPrayerRequests: { type: 'boolean' },
        },
      },
      Error: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message', 'details', 'requestId'],
            properties: {
              code: { type: 'string', example: 'RESOURCE_NOT_FOUND' },
              message: { type: 'string', example: 'Ресурс не найден' },
              details: { type: 'array', items: {} },
              requestId: { type: 'string' },
            },
          },
        },
      },
    },
    responses: {
      Error: {
        description: 'Ошибка',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
    },
  },
};
