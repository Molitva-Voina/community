const { errors } = require('../errors/app-error');

const forbiddenServiceFields = new Set([
  'actorUserId',
  'createdByUserId',
  'reviewedByUserId',
  'statusChangedByUserId',
  'reporterUserId',
  'senderUserId',
  'uploadedByUserId',
  'tokenHash',
]);

function fail(field, message) {
  throw errors.unprocessable('VALIDATION_FAILED', 'Ошибка валидации', [{ field, message }]);
}

function object(value, field = 'body') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(field, 'Ожидается объект');
  for (const key of Object.keys(value)) {
    if (forbiddenServiceFields.has(key)) fail(key, 'Служебное поле запрещено');
  }
  return value;
}

function string(value, field, { min = 0, max = Infinity, optional = false } = {}) {
  if (value == null && optional) return undefined;
  if (typeof value !== 'string') fail(field, 'Ожидается строка');
  const result = value.trim();
  if (result.length < min || result.length > max) fail(field, `Длина должна быть от ${min} до ${max}`);
  return result;
}

function boolean(value, field, optional = false) {
  if (value == null && optional) return undefined;
  if (typeof value !== 'boolean') fail(field, 'Ожидается boolean');
  return value;
}

function enumValue(value, field, allowed, optional = false) {
  if (value == null && optional) return undefined;
  if (!allowed.includes(value)) fail(field, `Допустимые значения: ${allowed.join(', ')}`);
  return value;
}

function id(value, field = 'id') {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint')
    fail(field, 'Некорректный ID');
  const raw = String(value);
  if (!/^[1-9]\d*$/.test(raw)) fail(field, 'ID должен быть положительным целым числом');
  return BigInt(raw);
}

function integer(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER, optional = false } = {}) {
  if (value == null && optional) return undefined;
  if (!Number.isInteger(value) || value < min || value > max) fail(field, `Ожидается целое число от ${min} до ${max}`);
  return value;
}

function date(value, field, optional = false) {
  if (value == null && optional) return undefined;
  const result = new Date(value);
  if (typeof value !== 'string' || Number.isNaN(result.getTime())) fail(field, 'Ожидается дата ISO 8601');
  return result;
}

function checksum(value, optional = false) {
  if (value == null && optional) return undefined;
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value))
    fail('checksumSha256', 'Ожидается SHA-256 в lowercase hex');
  return value;
}

function reason(value, field = 'reason') {
  return string(value, field, { min: 1, max: 5000 });
}

function timezone(value, field = 'timezone') {
  const candidate = string(value, field, { min: 1, max: 255 });
  if (/^[+-]\d{2}(?::?\d{2})?$/.test(candidate)) fail(field, 'Ожидается идентификатор часового пояса IANA');
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: candidate }).resolvedOptions().timeZone;
  } catch {
    fail(field, 'Ожидается идентификатор часового пояса IANA');
  }
}

module.exports = { object, string, boolean, enumValue, id, integer, date, checksum, reason, timezone, fail };
