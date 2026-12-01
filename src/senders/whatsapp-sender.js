'use strict';

/**
 * Thin wrapper around the EXISTING WhatsApp Web client session.
 * Does not change src/whatsapp/client.js — only uses its public APIs.
 */

const { pickSendAccountWithQuota, isReady } = require('../whatsapp/client');
const { toWhatsAppId } = require('../utils/phone');
const { maskPhone } = require('../utils/mask');
const logger = require('../utils/logger');

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}_timeout_${ms}ms`)), ms);
    }),
  ]);
}

/**
 * @param {{ phone: string, text: string, messageId?: number, dryRun?: boolean, account?: object }} opts
 * @returns {Promise<{ ok: boolean, channel: string, providerId?: string|null, errorCode?: string|null, errorText?: string|null, retryable: boolean, notOnWhatsapp?: boolean, account?: object }>}
 */
async function send(opts) {
  const phone = opts.phone;
  const text = opts.text;
  const dryRun = Boolean(opts.dryRun);
  const phoneMasked = maskPhone(phone);

  if (dryRun) {
    logger.info({ phone: phoneMasked, channel: 'whatsapp', dryRun: true }, 'whatsapp-sender dry-run');
    return {
      ok: true,
      channel: 'whatsapp',
      providerId: null,
      errorCode: null,
      errorText: 'dry_run_simulated',
      retryable: false,
    };
  }

  if (!isReady()) {
    return {
      ok: false,
      channel: 'whatsapp',
      providerId: null,
      errorCode: 'wa_not_ready',
      errorText: 'WhatsApp not ready',
      retryable: true,
    };
  }

  const account = opts.account || (await pickSendAccountWithQuota());
  if (!account || !account.client) {
    return {
      ok: false,
      channel: 'whatsapp',
      providerId: null,
      errorCode: 'wa_no_account',
      errorText: 'No WhatsApp account with remaining quota',
      retryable: true,
    };
  }

  const wa = account.client;
  const jid = toWhatsAppId(phone);

  let numberId = null;
  try {
    numberId = await withTimeout(wa.getNumberId(jid), 45000, 'getNumberId');
  } catch (err) {
    const timeout = String(err.message || '').includes('timeout');
    return {
      ok: false,
      channel: 'whatsapp',
      providerId: null,
      errorCode: timeout ? 'getNumberId_timeout' : 'getNumberId_failed',
      errorText: String(err.message || 'getNumberId failed').slice(0, 200),
      retryable: timeout,
      account,
    };
  }

  if (!numberId) {
    return {
      ok: false,
      channel: 'whatsapp',
      providerId: null,
      errorCode: 'not_on_whatsapp',
      errorText: 'not_on_whatsapp',
      retryable: false,
      notOnWhatsapp: true,
      account,
    };
  }

  const chatId = numberId._serialized || jid;
  try {
    await withTimeout(wa.sendMessage(chatId, text), 60000, 'sendMessage');
  } catch (err) {
    return {
      ok: false,
      channel: 'whatsapp',
      providerId: null,
      errorCode: 'send_failed',
      errorText: String(err.message || 'send failed').slice(0, 200),
      retryable: true,
      account,
    };
  }

  logger.info({ phone: phoneMasked, channel: 'whatsapp', account: account.label }, 'whatsapp-sender sent');
  return {
    ok: true,
    channel: 'whatsapp',
    providerId: chatId,
    errorCode: null,
    errorText: null,
    retryable: false,
    account,
  };
}

module.exports = { send, channel: 'whatsapp' };
