const { AppError } = require('../errors/app-error');

const prismaCodeMap = {
  P2002: [409, 'RESOURCE_CONFLICT', 'Ресурс уже существует'],
  P2025: [404, 'RESOURCE_NOT_FOUND', 'Ресурс не найден'],
  P2003: [409, 'STATE_CONFLICT', 'Связанный ресурс не позволяет выполнить операцию'],
};

const notFoundHandler = (_req, _res, next) => {
  next(new AppError(404, 'RESOURCE_NOT_FOUND', 'Маршрут не найден'));
};

const errorHandler = (err, req, res, _next) => {
  if (res.headersSent) return;

  let safe = err;
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    safe = new AppError(400, 'JSON_INVALID', 'Некорректный JSON');
  } else if (
    !(err instanceof AppError) &&
    Number.isInteger(err.statusCode) &&
    err.statusCode >= 400 &&
    err.statusCode < 500
  ) {
    safe = new AppError(err.statusCode, err.code ?? 'REQUEST_REJECTED', err.message ?? 'Запрос отклонён');
  } else if (!(err instanceof AppError) && prismaCodeMap[err.code]) {
    safe = new AppError(...prismaCodeMap[err.code]);
  } else if (!(err instanceof AppError) && (err.type === 'entity.too.large' || err.status === 413)) {
    safe = new AppError(413, 'PAYLOAD_TOO_LARGE', 'Размер запроса превышает лимит');
  } else if (!(err instanceof AppError)) {
    safe = new AppError(500, 'INTERNAL_ERROR', 'Внутренняя ошибка');
  }

  const log = safe.statusCode >= 500 ? req.log?.error.bind(req.log) : req.log?.warn.bind(req.log);
  log?.({ err, code: safe.code, requestId: req.id }, 'Request failed');

  res.status(safe.statusCode).json({
    error: {
      code: safe.code,
      message: safe.message,
      details: safe.details ?? [],
      requestId: req.id,
    },
  });
};

module.exports = { notFoundHandler, errorHandler };
