import { ZERO_DECIMAL_CURRENCIES, majorAmount, moneyStep } from '../core/plain-amounts.js';
import { assetUrl } from '../core/public-assets.js';
import { hasPermission, roleLabel } from '../core/roles.js';
import { env } from '../config/env.js';
import { displayDashboardReference, dashboardRecordHeading } from '../dashboard/display-labels.js';
import { africasTalkingConfigured } from '../services/africastalking.js';

const SOCIAL_CHANNELS = Object.freeze([
  ['facebook', 'Facebook', '/assets/icons/facebook-f.svg'],
  ['x', 'X', '/assets/icons/x-twitter.svg'],
  ['instagram', 'Instagram', '/assets/icons/instagram.svg'],
  ['youtube', 'YouTube', '/assets/icons/youtube.svg'],
  ['pinterest', 'Pinterest', '/assets/icons/pinterest.svg'],
]);

function configuredSocialLinks() {
  return SOCIAL_CHANNELS.flatMap(([key, label, icon]) => {
    const value = String(env.social?.[key] || '').trim();
    if (!value) return [];
    try {
      const url = new URL(value);
      return url.protocol === 'https:' ? [{ label, icon, url: url.toString() }] : [];
    } catch {
      return [];
    }
  });
}

const socialLinks = Object.freeze(configuredSocialLinks());

const whatsappShopNumber = env.whatsapp.accessToken && env.whatsapp.phoneNumberId && env.whatsapp.appSecret && env.whatsapp.verifyToken
  && /^\d{8,15}$/.test(env.whatsapp.displayNumber) ? env.whatsapp.displayNumber : '';
// Order by SMS and USSD, shown once Africa's Talking is set up.
const smsShop = africasTalkingConfigured() && (env.africasTalking.smsNumber || env.africasTalking.ussdCode)
  ? Object.freeze({ number: env.africasTalking.smsNumber, ussd: env.africasTalking.ussdCode, ussdLink: env.africasTalking.ussdCode ? `tel:${env.africasTalking.ussdCode.replace('#', '%23')}` : '' })
  : null;

export function viewLocals(request, response, next) {
  const moneyFormatters = new Map();
  let dateFormatter;
  const flash = request.session?.flash;
  if (flash) delete request.session.flash;
  Object.assign(response.locals, {
    flash, assetUrl,
    hasPermission,
    roleLabel,
    dashboardDisplay: (value, options) => displayDashboardReference(value, { ...options, user: request.user }),
    dashboardRecordHeading,
    socialLinks,
    // Shop on WhatsApp: the public number, once WhatsApp shopping is set up.
    smsShop,
    whatsappShop: whatsappShopNumber ? { number: whatsappShopNumber, link: `https://wa.me/${whatsappShopNumber}?text=${encodeURIComponent('Hi Classic Mart')}` } : null,
    currentPath: request.originalUrl || request.url || '/',
    deliveryCity: String(request.session?.deliveryCity || ''),
    deliveryLocation: request.session?.deliveryCity ? `${request.session.deliveryCity}, ${request.country?.name || ''}`.replace(/,\s*$/, '') : request.country?.name,
    majorAmount, moneyStep,
    formatMoney(value, currency = request.country?.currency || request.user?.currency || 'UGX') {
      const code = String(currency || 'UGX').toUpperCase();
      const minor = Number(value || 0);
      const zeroDecimal = ZERO_DECIMAL_CURRENCIES;
      const major = zeroDecimal.has(code) ? minor : minor / 100;
      try {
        if (!moneyFormatters.has(code)) moneyFormatters.set(code, new Intl.NumberFormat(request.user?.locale || request.country?.locale || 'en-UG', {
          style: 'currency', currency: code, maximumFractionDigits: zeroDecimal.has(code) ? 0 : 2,
        }));
        return moneyFormatters.get(code).format(major);
      } catch {
        return `${code} ${major.toLocaleString('en-US', { maximumFractionDigits: zeroDecimal.has(code) ? 0 : 2 })}`;
      }
    },
    formatDate(value) {
      if (!value) return 'Not available';
      dateFormatter ||= new Intl.DateTimeFormat(
        request.user?.locale || request.country?.locale || 'en-UG',
        { dateStyle: 'medium', timeStyle: 'short', timeZone: request.country?.timeZone || 'Africa/Kampala' },
      );
      return dateFormatter.format(new Date(value));
    },
  });
  next();
}

export function setFlash(request, type, message, details) {
  request.session.flash = { type, message, details };
}
