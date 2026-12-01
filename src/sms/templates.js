'use strict';

const { queryApp } = require('../db');
const settings = require('../settings');
const { formatDisplayDt } = require('../utils/time');

/** GSM-7 basic set (approx) — if any char outside, treat as Unicode. */
function isGsm7(text) {
  // eslint-disable-next-line no-control-regex
  const gsm =
    /^[\x00-\x7f£¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-.\/:;<=>?¡0-9A-Za-zÄÖÑÜ§¿äöñüà^{}\[~\]|€]*$/;
  return gsm.test(String(text || ''));
}

function countSegments(text) {
  const t = String(text || '');
  const gsm = isGsm7(t);
  const limit = gsm ? 160 : 70;
  const concatLimit = gsm ? 153 : 67;
  if (t.length === 0) return { encoding: gsm ? 'gsm7' : 'ucs2', chars: 0, segments: 0, limit, warn: false };
  if (t.length <= limit) {
    return { encoding: gsm ? 'gsm7' : 'ucs2', chars: t.length, segments: 1, limit, warn: false };
  }
  const segments = Math.ceil(t.length / concatLimit);
  return {
    encoding: gsm ? 'gsm7' : 'ucs2',
    chars: t.length,
    segments,
    limit: concatLimit,
    warn: segments > 2,
  };
}

function truncateObjects(objectNames, maxPlates = 3) {
  const parts = String(objectNames || '')
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length <= maxPlates) return parts.join(', ') || 'your vehicle';
  const head = parts.slice(0, maxPlates).join(', ');
  return `${head} +${parts.length - maxPlates} more`;
}

async function ensureSmsTemplateColumn() {
  try {
    await queryApp(
      `ALTER TABLE message_templates ADD COLUMN channel VARCHAR(16) NOT NULL DEFAULT 'whatsapp'`
    );
  } catch (_) {}
  try {
    await queryApp(
      `UPDATE message_templates SET channel = 'whatsapp' WHERE channel IS NULL OR channel = ''`
    );
  } catch (_) {}
}

async function ensureDefaultSmsTemplates() {
  await ensureSmsTemplateColumn();
  const [rows] = await queryApp(
    `SELECT COUNT(*) AS c FROM message_templates WHERE channel = 'sms'`
  );
  if (Number(rows[0].c) > 0) return;

  const company = String(settings.get('company_name') || 'our technical team');
  const phone = String(settings.get('support_phone') || '');
  const contact = phone ? `${company}: ${phone}` : company;

  const seeds = [
    [
      'sms_en_v1',
      'en',
      `Dear customer, your tracker {{objects}} offline since {{since}}. Contact ${contact}.`,
    ],
    [
      'sms_en_v2',
      'en',
      `Service notice: {{objects}} GPS offline since {{since}}. Please call ${contact}.`,
    ],
    [
      'sms_roman_v1',
      'en',
      `Assalam o Alaikum, aap ka tracker {{objects}} {{since}} se offline hai. Rabta: ${contact}.`,
    ],
  ];
  for (const [name, lang, body] of seeds) {
    await queryApp(
      `INSERT INTO message_templates (name, body, lang, active, weight, channel)
       VALUES (?, ?, ?, 1, 1, 'sms')`,
      [name, body, lang]
    );
  }
}

async function pickSmsTemplate() {
  await ensureSmsTemplateColumn();
  const [rows] = await queryApp(
    `SELECT * FROM message_templates WHERE channel = 'sms' AND active = 1 ORDER BY id ASC`
  );
  if (!rows.length) {
    await ensureDefaultSmsTemplates();
    const [again] = await queryApp(
      `SELECT * FROM message_templates WHERE channel = 'sms' AND active = 1 ORDER BY id ASC`
    );
    if (!again.length) return null;
    return weightedPick(again);
  }
  return weightedPick(rows);
}

function weightedPick(rows) {
  const weights = rows.map((r) => Math.max(1, Number(r.weight) || 1));
  const total = weights.reduce((a, b) => a + b, 0);
  let n = Math.random() * total;
  for (let i = 0; i < rows.length; i += 1) {
    n -= weights[i];
    if (n <= 0) return rows[i];
  }
  return rows[rows.length - 1];
}

function renderSmsBody(templateBody, vars) {
  return String(templateBody || '')
    .replace(/\{\{\s*objects\s*\}\}/gi, vars.objects || '')
    .replace(/\{\{\s*since\s*\}\}/gi, vars.since || '')
    .replace(/\{\{\s*company\s*\}\}/gi, vars.company || '')
    .replace(/\{\{\s*support_phone\s*\}\}/gi, vars.supportPhone || '');
}

async function buildSmsMessageForRow(row) {
  const tpl = await pickSmsTemplate();
  const company = String(settings.get('company_name') || 'technical team');
  const supportPhone = String(settings.get('support_phone') || '');
  const objects = truncateObjects(row.object_names || row.object_imeis);
  const since = row.oldest_offline_at
    ? formatDisplayDt(row.oldest_offline_at)
    : 'recently';
  let text = tpl
    ? renderSmsBody(tpl.body, { objects, since, company, supportPhone })
    : `Dear customer, tracker ${objects} offline since ${since}. Contact ${company}${supportPhone ? ': ' + supportPhone : ''}.`;

  let meta = countSegments(text);
  // Fit into max 2 segments by truncating objects further if needed
  if (meta.segments > 2) {
    const shortObj = truncateObjects(row.object_names || row.object_imeis, 1);
    text = tpl
      ? renderSmsBody(tpl.body, { objects: shortObj, since, company, supportPhone })
      : `Tracker ${shortObj} offline since ${since}. Contact ${company}.`;
    meta = countSegments(text);
  }
  return { text, template: tpl, segments: meta };
}

module.exports = {
  isGsm7,
  countSegments,
  truncateObjects,
  ensureSmsTemplateColumn,
  ensureDefaultSmsTemplates,
  pickSmsTemplate,
  buildSmsMessageForRow,
  renderSmsBody,
};
