'use strict';

const { queryApp } = require('../db');
const { config } = require('../config');

const DEFAULT_TEMPLATES = [
  {
    name: 'offline_v1',
    body:
      'Dear Customer, your vehicle tracker {{objects}} has been offline since {{since}}. Please contact our technical team for a checkup.',
  },
  {
    name: 'offline_v2',
    body:
      'Assalam-o-Alaikum, tracker {{objects}} is offline since {{since}}. Kindly reach our technical team so we can check the device.',
  },
  {
    name: 'offline_v3',
    body:
      'Hello, we noticed {{objects}} has not reported GPS data since {{since}}. Please contact our support team for assistance.',
  },
  {
    name: 'offline_v4',
    body:
      'Service notice: {{objects}} tracker offline since {{since}}. Contact our technical team for a checkup at your earliest convenience.',
  },
  {
    name: 'offline_v5',
    body:
      'Reminder: Your tracker {{objects}} went offline on {{since}}. Please get in touch with our technical team for inspection.',
  },
];

function renderTemplate(body, vars = {}) {
  return String(body).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key) => {
    const v = vars[key];
    return v == null ? '' : String(v);
  });
}

function appendFooter(text) {
  const settings = require('../settings');
  const footer = String(settings.get('opt_out_footer') ?? config.optOutFooter ?? '').trim();
  if (!footer) return text;
  if (text.includes(footer)) return text;
  return `${text.trim()}\n\n${footer}`;
}

async function ensureDefaultTemplates() {
  const [rows] = await queryApp('SELECT COUNT(*) AS c FROM message_templates');
  if (rows[0].c > 0) return;
  for (const t of DEFAULT_TEMPLATES) {
    await queryApp(
      'INSERT INTO message_templates (name, body, active, weight) VALUES (?, ?, 1, 1)',
      [t.name, t.body]
    );
  }
}

async function pickTemplate() {
  const [rows] = await queryApp(
    'SELECT id, name, body, weight FROM message_templates WHERE active = 1'
  );
  if (!rows.length) {
    return { id: null, name: 'fallback', body: DEFAULT_TEMPLATES[0].body };
  }
  const total = rows.reduce((s, r) => s + (r.weight || 1), 0);
  let n = Math.random() * total;
  for (const r of rows) {
    n -= r.weight || 1;
    if (n <= 0) return r;
  }
  return rows[rows.length - 1];
}

function formatObjectsList(names) {
  const list = (Array.isArray(names) ? names : String(names || '').split('|'))
    .map((s) => String(s).trim())
    .filter(Boolean);
  if (!list.length) return 'your vehicle';
  if (list.length === 1) return list[0];
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.slice(0, -1).join(', ')}, and ${list[list.length - 1]}`;
}

module.exports = {
  DEFAULT_TEMPLATES,
  renderTemplate,
  appendFooter,
  ensureDefaultTemplates,
  pickTemplate,
  formatObjectsList,
};
