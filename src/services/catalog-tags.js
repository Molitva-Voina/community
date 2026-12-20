const v = require('../utils/validation');
const { errors } = require('../errors/app-error');
const { requestJson } = require('../integrations/http');
const settings = require('../config/settings');

const validId = (id) => Number.isInteger(id) && id > 0 && id <= 2147483647;

function tagFilter(tagId) {
  if (tagId === undefined) return {};
  if (typeof tagId !== 'string' || !/^[1-9]\d{0,9}$/.test(tagId) || !validId(Number(tagId)))
    v.fail('tagId', 'Некорректный тег');
  return { tagIds: { has: Number(tagId) } };
}

// Только запись зависит от Content. Поиск и чтение работают без сетевого вызова.
async function groupTags(ids) {
  if (ids === undefined) return {};
  if (!Array.isArray(ids) || ids.length > 5 || !ids.every(validId) || new Set(ids).size !== ids.length)
    v.fail('tagIds', 'Выберите до пяти разных тегов');
  if (ids.length) {
    const response = await requestJson(
      new URL('/api/v1/library/tags', settings.contentBaseUrl),
      {},
      5000,
      'Справочник тегов',
    );
    if (!Array.isArray(response?.data))
      throw errors.unavailable('DEPENDENCY_UNAVAILABLE', 'Справочник тегов недоступен');
    const known = new Set(response.data.map((tag) => tag.id));
    if (ids.some((id) => !known.has(id))) v.fail('tagIds', 'Выберите теги из справочника');
  }
  return { tagIds: ids };
}

module.exports = { groupTags, tagFilter };
