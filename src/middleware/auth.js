'use strict';

const { timingSafeEqualKey, config } = require('../config');

function requireApiKey(req, res, next) {
  const key = req.get('X-API-Key') || req.get('x-api-key');
  if (!timingSafeEqualKey(key)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  return next();
}

/** Soft auth for portal session cookie OR API key. */
function requirePortalOrApi(req, res, next) {
  const key = req.get('X-API-Key') || req.get('x-api-key');
  if (timingSafeEqualKey(key)) return next();
  if (req.session && req.session.user) return next();
  return res.status(401).json({ error: 'unauthorized' });
}

module.exports = { requireApiKey, requirePortalOrApi };
