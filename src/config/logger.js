const pino = require('pino');
const pinoHttp = require('pino-http');
const settings = require('./settings');

const logger = pino({
  level: settings.api.logger.level,
  base: {
    service: settings.api.serviceName,
    environment: settings.api.nodeEnv,
  },
  redact: {
    paths: settings.api.logger.paths,
    censor: settings.api.logger.censor,
  },
});

const requestLogger = pinoHttp({
  logger,
  autoLogging: {
    ignore: (req) => ['/health', '/ready'].includes(req.url?.split('?')[0]),
  },
  genReqId: (req) => req.id,
  customProps: (req) => ({ requestId: req.id }),
  serializers: {
    req: (req) => ({
      id: req.id,
      method: req.method,
      route: req.url
        ?.split('?')[0]
        .replace(/\b[1-9]\d*\b/g, ':id')
        .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':uuid'),
    }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
});

module.exports = { logger, requestLogger };
