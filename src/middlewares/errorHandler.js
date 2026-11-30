const ApiError = require('../utils/ApiError');
const logger = require('../config/logger');
const env = require('../config/env');
const { recordDenied } = require('../shared/deniedAccess');

// Single place that turns any thrown error into a response. Never leak stack/internal info.
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (err instanceof ApiError) {
    res.locals.systemErrorCode = err.code;
    if (err.status === 403 && req.user) {
      recordDenied(req, err.requiredRoles || [], err.message).catch((recordError) =>
        req.log?.error({ err: recordError }, 'Failed to write denied-access log'),
      );
    }
    return res.status(err.status).json({
      success: false,
      message: err.message,
      code: err.code,
      errors: err.errors,
    });
  }

  logger.error({ err }, 'Unhandled error');
  res.locals.systemErrorCode = 'INTERNAL_ERROR';
  return res.status(500).json({
    success: false,
    message: env.NODE_ENV === 'production' ? 'Internal server error' : err.message,
    code: 'INTERNAL_ERROR',
    errors: [],
  });
}

module.exports = errorHandler;
