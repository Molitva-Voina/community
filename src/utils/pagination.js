const { errors } = require('../errors/app-error');

function encodeCursor(row) {
  if (!row) return null;
  return Buffer.from(JSON.stringify({ id: String(row.id), at: row.createdAt ?? row.updatedAt })).toString('base64url');
}

function decodeCursor(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!/^[1-9]\d*$/.test(parsed.id)) throw new Error();
    return { id: BigInt(parsed.id), at: parsed.at ? new Date(parsed.at) : null };
  } catch {
    throw errors.badRequest('CURSOR_INVALID', 'Некорректный cursor');
  }
}

function page(query) {
  const limit = query.limit == null ? 20 : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw errors.badRequest('LIMIT_INVALID', 'limit должен быть от 1 до 100');
  }
  return { limit, take: limit + 1, cursor: decodeCursor(query.cursor) };
}

function result(rows, limit) {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return { items, nextCursor: hasMore ? encodeCursor(items.at(-1)) : null };
}

function cursorWhere(cursor, field = 'id') {
  return cursor ? { [field]: { lt: cursor.id } } : {};
}

module.exports = { cursorWhere, encodeCursor, decodeCursor, page, result };
