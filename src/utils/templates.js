'use strict';

const { queryApp } = require('../db');
const { config } = require('../config');

const HELPLINES = '03112964699, 02134330888, 02134330887';

/** Bump when shipping a one-time rewrite of stock ur_/en_ bodies. */
const TEMPLATES_PACK_VERSION = 3;

/** 5 Urdu variants — respectful wording (معزز صارف), no گاہک */
const URDU_TEMPLATES = [
  {
    name: 'ur_v1',
    body: [
      'معزز صارف، آپ کی وہیکل {{objects}} میں نصب شدہ ٹریکر سے ہمارا رابطہ منقطع ہو گیا ہے۔',
      '',
      'آپ سے گزارش ہے کہ اپنے ٹریکر کو فعال کرنے کے لیے فوری طور پر ہماری ہیلپ لائن پر رابطہ فرمائیں۔',
      '',
      HELPLINES,
      '',
      'کسی بھی ناگہانی صورتِ حال میں کمپنی ذمہ دار نہیں ہو گی۔',
      'آپ کے سالانہ ٹریکر چارجز بھی بقایا ہوں تو براہِ کرم جلد از جلد ادا فرما دیں۔',
      '',
      'آپ کے تعاون کا شکریہ',
    ].join('\n'),
  },
  {
    name: 'ur_v2',
    body: [
      'محترم صارف، آپ کی گاڑی {{objects}} کے GPS ٹریکر سے ہمارا کنکشن ختم ہو چکا ہے۔',
      '',
      'براہِ کرم ٹریکر دوبارہ فعال کرانے کے لیے فوری ہماری ہیلپ لائن پر رابطہ فرمائیں۔',
      '',
      HELPLINES,
      '',
      'کسی بھی غیر متوقع صورتحال میں کمپنی ذمہ دار نہیں ہو گی۔',
      'سالانہ ٹریکر چارجز اگر بقایا ہوں تو جلد از جلد ادا کر دیجیے۔',
      '',
      'آپ کے تعاون کا شکریہ',
    ].join('\n'),
  },
  {
    name: 'ur_v3',
    body: [
      'معزز صارف، اطلاع: وہیکل {{objects}} میں نصب ٹریکر آف لائن ہے اور ہمارا رابطہ منقطع ہے۔',
      '',
      'ٹریکر فعال کرنے کے لیے فوری طور پر ہیلپ لائن پر کال فرمائیں۔',
      '',
      HELPLINES,
      '',
      'ناگہانی صورتِ حال میں کمپنی ذمہ دار نہیں ہو گی۔',
      'آپ کے سالانہ ٹریکر چارجز بھی بقایا ہو سکتے ہیں — براہِ کرم جلد ادا فرمائیں۔',
      '',
      'آپ کے تعاون کا شکریہ',
    ].join('\n'),
  },
  {
    name: 'ur_v4',
    body: [
      'محترم صارف، آپ کی وہیکل {{objects}} کے ٹریکر سے سگنل موصول نہیں ہو رہا اور رابطہ منقطع ہو گیا ہے۔',
      '',
      'گزارش ہے کہ ٹریکر چیک / فعال کرانے کے لیے ہماری ہیلپ لائن سے رابطہ فرمائیں۔',
      '',
      HELPLINES,
      '',
      'کسی بھی ناگہانی صورتحال میں کمپنی ذمہ دار نہیں ہو گی۔',
      'سالانہ ٹریکر چارجز بقایا ہوں تو براہِ کرم جلد از جلد کلیئر فرما دیں۔',
      '',
      'آپ کے تعاون کا شکریہ',
    ].join('\n'),
  },
  {
    name: 'ur_v5',
    body: [
      'معزز صارف، {{objects}} میں نصب شدہ ٹریکر سے ہمارا رابطہ کٹ چکا ہے۔',
      '',
      'اپنے ٹریکر کو فعال کرنے کے لیے فوری ہماری ہیلپ لائن پر رابطہ فرمائیں۔',
      '',
      HELPLINES,
      '',
      'کسی بھی ناگہانی صورتِ حال میں کمپنی ذمہ دار نہیں ہو گی۔',
      'آپ کے سالانہ ٹریکر چارجز بھی بقایا ہیں؛ براہِ کرم جلد ادا فرمائیں۔',
      '',
      'آپ کے تعاون کا شکریہ',
    ].join('\n'),
  },
];

/** 5 English variants matching the same structure */
const ENGLISH_TEMPLATES = [
  {
    name: 'en_v1',
    body: [
      'The tracker installed in your vehicle {{objects}} is no longer in contact with us.',
      '',
      'Please contact our helpline immediately to reactivate your tracker.',
      '',
      HELPLINES,
      '',
      'The company will not be responsible for any unforeseen situation.',
      'Your annual tracker charges may also be outstanding — please clear them as soon as possible.',
      '',
      'Thank you for your cooperation.',
    ].join('\n'),
  },
  {
    name: 'en_v2',
    body: [
      'Dear Customer, we have lost connection with the GPS tracker on your vehicle {{objects}}.',
      '',
      'Kindly call our helpline right away so we can help reactivate the device.',
      '',
      HELPLINES,
      '',
      'The company is not liable for any emergency or unexpected incident.',
      'If annual tracker charges are pending, please pay them at the earliest.',
      '',
      'Thank you for your cooperation.',
    ].join('\n'),
  },
  {
    name: 'en_v3',
    body: [
      'Notice: The tracker fitted in {{objects}} is offline and our link has been disconnected.',
      '',
      'Please contact the helpline immediately to activate your tracker.',
      '',
      HELPLINES,
      '',
      'The company will not be responsible in case of any unforeseen situation.',
      'Outstanding annual tracker charges should also be paid promptly.',
      '',
      'Thank you for your cooperation.',
    ].join('\n'),
  },
  {
    name: 'en_v4',
    body: [
      'We are not receiving a signal from the tracker on your vehicle {{objects}}; contact has been lost.',
      '',
      'Please reach our helpline to have the tracker checked and reactivated.',
      '',
      HELPLINES,
      '',
      'The company will not be responsible for any unforeseen circumstances.',
      'Please also clear any pending annual tracker charges as soon as possible.',
      '',
      'Thank you for your cooperation.',
    ].join('\n'),
  },
  {
    name: 'en_v5',
    body: [
      'Customer notice: Contact with the tracker installed in {{objects}} has been disconnected.',
      '',
      'Please call our helpline immediately to reactivate your tracker.',
      '',
      HELPLINES,
      '',
      'The company will not be responsible for any unforeseen situation.',
      'Your annual tracker charges may also be due — please pay them promptly.',
      '',
      'Thank you for your cooperation.',
    ].join('\n'),
  },
];

const DEFAULT_TEMPLATES = [
  ...URDU_TEMPLATES.map((t) => ({ ...t, lang: 'ur' })),
  ...ENGLISH_TEMPLATES.map((t) => ({ ...t, lang: 'en' })),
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

async function ensureTemplateSchema() {
  try {
    await queryApp(
      "ALTER TABLE message_templates ADD COLUMN lang CHAR(2) NOT NULL DEFAULT 'en' AFTER body"
    );
  } catch (_) {}
  try {
    await queryApp(
      'ALTER TABLE message_templates ADD INDEX idx_templates_lang_active (lang, active)'
    );
  } catch (_) {}
}

/**
 * Ensure bilingual pack exists.
 * IMPORTANT: never overwrite an existing template body on every page load
 * (that was wiping portal Save edits). One-time pack upgrades use TEMPLATES_PACK_VERSION.
 */
async function ensureDefaultTemplates() {
  await ensureTemplateSchema();
  const settings = require('../settings');

  for (const t of DEFAULT_TEMPLATES) {
    const [existing] = await queryApp(
      'SELECT id FROM message_templates WHERE name = ? LIMIT 1',
      [t.name]
    );
    if (!existing.length) {
      const active = t.lang === 'ur' ? 1 : 0;
      await queryApp(
        'INSERT INTO message_templates (name, body, lang, active, weight) VALUES (?, ?, ?, ?, 1)',
        [t.name, t.body, t.lang, active]
      );
    } else {
      // Keep lang column in sync only — do not touch body
      await queryApp('UPDATE message_templates SET lang = ? WHERE id = ? AND (lang IS NULL OR lang = \'\')', [
        t.lang,
        existing[0].id,
      ]);
    }
  }

  // Soft-deactivate legacy offline_v* names so they don't mix into rotation
  await queryApp(
    `UPDATE message_templates SET active = 0
     WHERE name LIKE 'offline_v%' AND name NOT LIKE 'ur_%' AND name NOT LIKE 'en_%'`
  );

  // One-time respectful Urdu pack (fixes گاہک → معزز/محترم صارف)
  const packVer = Number(settings.get('templates_pack_version') || 0);
  if (packVer < TEMPLATES_PACK_VERSION) {
    for (const t of DEFAULT_TEMPLATES) {
      await queryApp(
        'UPDATE message_templates SET body = ?, lang = ? WHERE name = ?',
        [t.body, t.lang, t.name]
      );
    }
    await settings.setMany({ templates_pack_version: TEMPLATES_PACK_VERSION });
  }

  // Align active flags with message_lang setting
  await applyLanguageActiveFlags();
}

async function getMessageLang() {
  try {
    const settings = require('../settings');
    const lang = String(settings.get('message_lang') || 'ur').toLowerCase();
    return lang === 'en' ? 'en' : 'ur';
  } catch (_) {
    return 'ur';
  }
}

/** Activate all templates for selected lang; deactivate the other lang. */
async function applyLanguageActiveFlags(lang) {
  const L = lang || (await getMessageLang());
  await queryApp('UPDATE message_templates SET active = 0 WHERE lang <> ?', [L]);
  // Only turn on ur_/en_ pack for that language (keep exclusive single if already only one)
  const [activeInLang] = await queryApp(
    `SELECT COUNT(*) AS c FROM message_templates WHERE lang = ? AND active = 1 AND name LIKE ?`,
    [L, `${L}_%`]
  );
  if (!activeInLang[0].c) {
    await queryApp(
      `UPDATE message_templates SET active = 1 WHERE lang = ? AND name LIKE ?`,
      [L, `${L}_%`]
    );
  }
}

async function setMessageLang(lang) {
  const L = lang === 'en' ? 'en' : 'ur';
  const settings = require('../settings');
  await settings.setMany({ message_lang: L });
  // Activate all 5 for that language (rotate mode by default on switch)
  await queryApp('UPDATE message_templates SET active = 0');
  await queryApp(
    `UPDATE message_templates SET active = 1, weight = 1 WHERE lang = ? AND name LIKE ?`,
    [L, `${L}_%`]
  );
  return L;
}

async function pickTemplate() {
  const lang = await getMessageLang();
  const [rows] = await queryApp(
    'SELECT id, name, body, weight, lang FROM message_templates WHERE active = 1 AND lang = ?',
    [lang]
  );
  if (!rows.length) {
    const fallback = DEFAULT_TEMPLATES.find((t) => t.lang === lang) || DEFAULT_TEMPLATES[0];
    return { id: null, name: fallback.name, body: fallback.body, lang };
  }
  const total = rows.reduce((s, r) => s + (r.weight || 1), 0);
  let n = Math.random() * total;
  for (const r of rows) {
    n -= r.weight || 1;
    if (n <= 0) return r;
  }
  return rows[rows.length - 1];
}

function formatObjectsList(names, lang) {
  const list = (Array.isArray(names) ? names : String(names || '').split('|'))
    .map((s) => String(s).trim())
    .filter(Boolean);
  const L = lang || 'en';
  if (!list.length) return L === 'ur' ? 'آپ کی گاڑی' : 'your vehicle';
  if (list.length === 1) return list[0];
  if (L === 'ur') {
    if (list.length === 2) return `${list[0]} اور ${list[1]}`;
    return `${list.slice(0, -1).join('، ')} اور ${list[list.length - 1]}`;
  }
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.slice(0, -1).join(', ')}, and ${list[list.length - 1]}`;
}

/** Build final WhatsApp text for a sheet/customer row using current lang templates. */
async function buildMessageForRow(row) {
  const lang = await getMessageLang();
  const tpl = await pickTemplate();
  const names = String(row.object_names || '').split('|').filter(Boolean);
  const { formatDisplayDt } = require('./time');
  const since = formatDisplayDt(row.oldest_offline_at);
  const body = appendFooter(
    renderTemplate(tpl.body, {
      objects: formatObjectsList(names, lang),
      name: names[0] || (lang === 'ur' ? 'گاہک' : 'Customer'),
      object: names[0] || '',
      since: since || '',
      count: String(names.length),
    })
  );
  return { text: body, template: tpl, lang };
}

module.exports = {
  DEFAULT_TEMPLATES,
  URDU_TEMPLATES,
  ENGLISH_TEMPLATES,
  renderTemplate,
  appendFooter,
  ensureDefaultTemplates,
  ensureTemplateSchema,
  pickTemplate,
  formatObjectsList,
  getMessageLang,
  setMessageLang,
  applyLanguageActiveFlags,
  buildMessageForRow,
};
