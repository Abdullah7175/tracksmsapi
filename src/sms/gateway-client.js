'use strict';

/**
 * HTTP client for capcom6/android-sms-gateway (local server mode).
 * Payload format is configurable: `legacy` | `textMessage` (default).
 */

const logger = require('../utils/logger');
const { maskPhone } = require('../utils/mask');

const DEFAULT_TIMEOUT_MS = 15000;

function basicAuthHeader(username, password) {
  const token = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
  return `Basic ${token}`;
}

function buildPayload(format, { text, phoneE164, simSlot, withDeliveryReport }) {
  const phones = [phoneE164];
  const fmt = String(format || 'textMessage').toLowerCase();
  if (fmt === 'legacy' || fmt === 'message') {
    const body = {
      message: text,
      phoneNumbers: phones,
    };
    if (simSlot != null && Number(simSlot) >= 1) body.simNumber = Number(simSlot);
    if (withDeliveryReport != null) body.withDeliveryReport = Boolean(withDeliveryReport);
    return body;
  }
  // Newer API (default)
  const body = {
    textMessage: { text },
    phoneNumbers: phones,
  };
  if (simSlot != null && Number(simSlot) >= 1) body.simNumber = Number(simSlot);
  if (withDeliveryReport != null) body.withDeliveryReport = Boolean(withDeliveryReport);
  return body;
}

function mapHttpError(status, bodyText) {
  if (status === 401 || status === 403) {
    return { errorCode: 'sms_auth', errorText: 'Gateway auth failed', retryable: false };
  }
  if (status >= 500) {
    return { errorCode: 'sms_gateway_5xx', errorText: `Gateway HTTP ${status}`, retryable: true };
  }
  if (status === 404) {
    return { errorCode: 'sms_endpoint', errorText: 'Gateway endpoint not found', retryable: false };
  }
  return {
    errorCode: 'sms_http_error',
    errorText: `Gateway HTTP ${status}: ${String(bodyText || '').slice(0, 120)}`,
    retryable: status >= 408,
  };
}

/**
 * @param {object} device row from sms_gateways
 */
function createClient(device, options = {}) {
  const baseUrl = String(device.base_url || '').replace(/\/$/, '');
  const timeoutMs = Number(options.timeoutMs || device.timeout_ms || DEFAULT_TIMEOUT_MS);
  const sendPath = options.sendPath || device.send_path || '/messages';
  const healthPath = options.healthPath || device.health_path || '/';
  const payloadFormat = options.payloadFormat || device.payload_format || 'textMessage';

  async function request(method, path, body) {
    if (!baseUrl) {
      return { ok: false, errorCode: 'sms_no_url', errorText: 'base_url missing', retryable: false };
    }
    const url = `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {
        Accept: 'application/json',
        Authorization: basicAuthHeader(device.username || '', device.password || ''),
      };
      let payload;
      if (body != null) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      const res = await fetch(url, {
        method,
        headers,
        body: payload,
        signal: controller.signal,
      });
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch (_) {
        json = null;
      }
      if (!res.ok) {
        return { ok: false, status: res.status, ...mapHttpError(res.status, text), raw: json };
      }
      return { ok: true, status: res.status, data: json, rawText: text };
    } catch (err) {
      const aborted = err && err.name === 'AbortError';
      return {
        ok: false,
        errorCode: aborted ? 'sms_timeout' : 'sms_network',
        errorText: aborted ? 'Gateway timeout' : String(err.message || 'network error').slice(0, 200),
        retryable: true,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function healthCheck() {
    const r = await request('GET', healthPath);
    if (!r.ok) {
      // Some builds expose /health or /status
      if (healthPath === '/') {
        const alt = await request('GET', '/health');
        if (alt.ok) return { ok: true, detail: alt.data || 'ok' };
        const alt2 = await request('GET', '/status');
        if (alt2.ok) return { ok: true, detail: alt2.data || 'ok' };
      }
      return { ok: false, errorCode: r.errorCode, errorText: r.errorText };
    }
    return { ok: true, detail: r.data || 'ok' };
  }

  async function sendSms({ phoneE164, text, withDeliveryReport = true }) {
    const body = buildPayload(payloadFormat, {
      text,
      phoneE164,
      simSlot: device.sim_slot,
      withDeliveryReport,
    });
    logger.info(
      {
        gatewayId: device.id,
        phone: maskPhone(phoneE164),
        path: sendPath,
        format: payloadFormat,
      },
      'sms gateway send'
    );
    const r = await request('POST', sendPath, body);
    if (!r.ok) {
      return {
        ok: false,
        errorCode: r.errorCode,
        errorText: r.errorText,
        retryable: r.retryable,
      };
    }
    const id =
      (r.data && (r.data.id || r.data.messageId || r.data.message_id)) ||
      null;
    return {
      ok: true,
      providerId: id ? String(id) : null,
      data: r.data,
    };
  }

  return {
    device,
    healthCheck,
    sendSms,
    buildPayload: (args) => buildPayload(payloadFormat, args),
  };
}

module.exports = {
  createClient,
  buildPayload,
  DEFAULT_TIMEOUT_MS,
};
