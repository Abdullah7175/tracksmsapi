'use strict';

const logger = require('../utils/logger');

function notFound(req, res) {
  res.status(404).json({ error: 'not_found' });
}

function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  logger.error({ err: err.message, path: req.path, status }, 'request error');
  res.status(status).json({
    error: status >= 500 ? 'internal_error' : err.message || 'error',
  });
}

module.exports = { notFound, errorHandler };
