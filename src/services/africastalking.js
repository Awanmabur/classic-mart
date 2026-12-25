import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { AppError } from '../core/errors.js';

// Africa's Talking: replies to shoppers who order by SMS, and the shared
// secret that proves an SMS or USSD callback came from our own account setup.

export function africasTalkingConfigured(configuration = env.africasTalking) {
  return Boolean(configuration.username && configuration.apiKey && configuration.callbackToken && configuration.callbackToken.length >= 24);
}

/** The callback URLs end with the secret token; compared in constant time. */
export function validCallbackToken(supplied, configuration = env.africasTalking) {
  if (!africasTalkingConfigured(configuration)) return false;
  const left = Buffer.from(String(supplied || ''), 'utf8'), right = Buffer.from(configuration.callbackToken, 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function createAfricasTalkingService({ configuration = env.africasTalking, fetchImpl = (...args) => fetch(...args), log = logger } = {}) {
  async function sendSms(to, message) {
    if (!africasTalkingConfigured(configuration)) throw new AppError('SMS shopping is not set up.', 503, 'SMS_SHOP_UNAVAILABLE');
    const recipient = String(to || '');
    if (!/^\+\d{8,15}$/.test(recipient)) throw new AppError('That phone number is not valid.', 422, 'SMS_RECIPIENT_INVALID');
    const body = new URLSearchParams({ username: configuration.username, to: recipient, message: String(message || '').slice(0, 918), bulkSMSMode: '1' });
    if (configuration.senderId) body.set('from', configuration.senderId);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), configuration.timeoutMs);
    timer.unref?.();
    try {
      const response = await fetchImpl(`${configuration.baseUrl}/version1/messaging`, {
        method: 'POST',
        headers: { apiKey: configuration.apiKey, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      const recipientStatus = data?.SMSMessageData?.Recipients?.[0];
      if (!response.ok || (recipientStatus && ![100, 101, 102].includes(Number(recipientStatus.statusCode)))) {
        log.warn({ status: response.status, providerStatus: recipientStatus?.statusCode || null }, 'SMS reply was not accepted');
        throw new AppError('The SMS was not accepted.', 502, 'SMS_SEND_FAILED');
      }
      return { id: recipientStatus?.messageId || '' };
    } catch (error) {
      if (error?.name === 'AbortError') throw new AppError('The SMS service did not answer in time.', 504, 'SMS_TIMEOUT');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  return { configured: () => africasTalkingConfigured(configuration), sendSms };
}

export const africasTalking = createAfricasTalkingService();
