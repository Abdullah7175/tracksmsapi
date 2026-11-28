'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { z } = require('zod');
const { queryApp } = require('../db');
const { config } = require('../config');

const router = express.Router();

/** In-memory portal sessions (local office use). */
const sessions = new Map();

function createSession(username) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, {
    username,
    createdAt: Date.now(),
    expiresAt: Date.now() + 12 * 60 * 60 * 1000,
  });
  return token;
}

function getSession(token) {
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (Date.now() > s.expiresAt) {
    sessions.delete(token);
    return null;
  }
  return s;
}

function destroySession(token) {
  sessions.delete(token);
}

async function verifyPortalPassword(password) {
  if (config.portalPasswordHash) {
    return bcrypt.compare(password, config.portalPasswordHash);
  }
  if (config.portalPassword) {
    const a = Buffer.from(String(password));
    const b = Buffer.from(String(config.portalPassword));
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
  // Fall back to users table
  const [rows] = await queryApp(
    'SELECT password_hash FROM users WHERE username = ? AND active = 1 LIMIT 1',
    [config.portalUser]
  );
  if (!rows.length) return false;
  return bcrypt.compare(password, rows[0].password_hash);
}

router.post('/login', async (req, res, next) => {
  try {
    const parsed = z
      .object({
        username: z.string().min(1),
        password: z.string().min(1),
      })
      .safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'validation' });

    if (parsed.data.username !== config.portalUser) {
      return res.status(401).json({ error: 'invalid_credentials' });
    }
    const ok = await verifyPortalPassword(parsed.data.password);
    if (!ok) return res.status(401).json({ error: 'invalid_credentials' });

    const token = createSession(parsed.data.username);
    res.json({ ok: true, token, username: parsed.data.username });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', (req, res) => {
  const token = req.get('X-Portal-Token') || req.body?.token;
  destroySession(token);
  res.json({ ok: true });
});

router.get('/me', (req, res) => {
  const token = req.get('X-Portal-Token');
  const s = getSession(token);
  if (!s) return res.status(401).json({ error: 'unauthorized' });
  res.json({ ok: true, username: s.username });
});

function portalAuth(req, res, next) {
  const apiKey = req.get('X-API-Key');
  if (apiKey) {
    const { timingSafeEqualKey } = require('../config');
    if (timingSafeEqualKey(apiKey)) return next();
  }
  const token = req.get('X-Portal-Token');
  const s = getSession(token);
  if (!s) return res.status(401).json({ error: 'unauthorized' });
  req.portalUser = s.username;
  return next();
}

module.exports = router;
module.exports.portalAuth = portalAuth;
module.exports.getSession = getSession;
