const mongoose = require('mongoose');
const logger = require('../config/logger');
const SystemEvent = require('../shared/system-event.model');

module.exports = function systemEvent(req, res, next) {
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    if (mongoose.connection.readyState !== 1 || req.path === '/api/v1/health') return;
    const status = res.statusCode;
    const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
    SystemEvent.create({
      level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
      method: req.method,
      path: req.baseUrl + req.path,
      status,
      durationMs,
      message: res.locals.systemErrorCode || '',
      actor: req.user?.id || null,
    }).catch((err) => logger.error({ err }, 'Failed to save system event'));
  });
  next();
};
