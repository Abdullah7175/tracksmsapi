'use strict';

const pino = require('pino');
const { config } = require('../config');

const logger = pino({
  level: process.env.LOG_LEVEL || (config.nodeEnv === 'production' ? 'info' : 'debug'),
  transport:
    config.nodeEnv === 'production'
      ? undefined
      : {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'SYS:standard' },
        },
  redact: {
    paths: ['phone', 'number', 'text', 'password', 'apiKey', 'req.headers["x-api-key"]'],
    remove: true,
  },
});

module.exports = logger;
