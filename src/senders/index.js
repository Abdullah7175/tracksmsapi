'use strict';

const whatsappSender = require('./whatsapp-sender');
const smsSender = require('./sms-sender');

const SENDERS = {
  whatsapp: whatsappSender,
  sms: smsSender,
};

function getSender(channel) {
  const key = String(channel || 'whatsapp').toLowerCase();
  const sender = SENDERS[key];
  if (!sender) {
    throw Object.assign(new Error(`Unknown channel: ${channel}`), { status: 400 });
  }
  return sender;
}

/**
 * @param {string} channel
 * @param {{ phone: string, text: string, messageId?: number, dryRun?: boolean, account?: object }} payload
 */
async function sendVia(channel, payload) {
  const sender = getSender(channel);
  return sender.send(payload);
}

module.exports = {
  getSender,
  sendVia,
  SENDERS,
};
