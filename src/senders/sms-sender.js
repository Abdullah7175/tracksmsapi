'use strict';

/**
 * SMS sender — delegates to Android SMS gateway pool.
 * Fully separate from WhatsApp; respects dry-run.
 */

const { sendViaPool } = require('../sms/gateway-pool');
const { maskPhone } = require('../utils/mask');
const logger = require('../utils/logger');
const { toSmsE164 } = require('../sms/phone-format');

/**
 * @param {{ phone: string, text: string, messageId?: number, dryRun?: boolean }} opts
 */
async function send(opts) {
  const phoneMasked = maskPhone(opts.phone);
  const e164 = toSmsE164(opts.phone);
  if (!e164) {
    return {
      ok: false,
      channel: 'sms',
      providerId: null,
      errorCode: 'invalid_phone',
      errorText: 'Cannot format phone for SMS',
      retryable: false,
    };
  }

  if (opts.dryRun) {
    logger.info({ phone: phoneMasked, channel: 'sms', dryRun: true }, 'sms-sender dry-run');
    return {
      ok: true,
      channel: 'sms',
      providerId: null,
      errorCode: null,
      errorText: 'dry_run_simulated',
      retryable: false,
      smsGatewayId: null,
    };
  }

  const result = await sendViaPool({
    phoneE164: e164,
    text: opts.text,
    messageId: opts.messageId,
  });

  return {
    ok: result.ok,
    channel: 'sms',
    providerId: result.providerId || null,
    errorCode: result.errorCode || null,
    errorText: result.errorText || null,
    retryable: Boolean(result.retryable),
    smsGatewayId: result.gatewayId || null,
  };
}

module.exports = { send, channel: 'sms' };
