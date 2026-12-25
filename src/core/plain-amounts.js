import { AppError } from './errors.js';

export const ZERO_DECIMAL_CURRENCIES = new Set(['UGX', 'RWF', 'JPY', 'KRW']);
const decimals = currency => ZERO_DECIMAL_CURRENCIES.has(currency) ? 0 : 2;

/** The number a person types for a saved amount: 2500 minor KES becomes 25. */
export const majorAmount = (minor, currency) => Number(minor || 0) / 10 ** decimals(currency);

/** The step a number field needs so people can type cents only where they exist. */
export const moneyStep = currency => decimals(currency) ? '0.01' : '1';

/** One typed amount, such as `25.50`, as the saved minor amount. */
export const minorAmount = (value, currency) => scaled(value, 10 ** decimals(currency), decimals(currency),
  decimals(currency) ? `Enter ${currency} amounts with up to 2 decimal places.` : `Enter whole ${currency} amounts.`);

function scaled(value, factor, places, message) {
  if (Array.isArray(value)) return value.map(item => scaled(item, factor, places, message));
  const text = String(value ?? '').trim();
  if (!/^\d{1,13}(?:\.\d+)?$/.test(text) || (text.split('.')[1] || '').replace(/0+$/, '').length > places) {
    throw new AppError(message, 422, 'AMOUNT_INVALID');
  }
  return Math.round(Number(text) * factor);
}

/**
 * Forms ask for percentages, multiples and everyday money. Stored policy uses
 * basis points and minor units, so `taxPercent` becomes `taxBps`,
 * `multiplierTimes` becomes `multiplierBps` and `priceAmount` becomes `priceMinor`.
 */
export function plainAmounts(input, currency) {
  const result = {};
  for (const [name, value] of Object.entries(input)) {
    if (name.endsWith('Percent')) result[name.slice(0, -7) + 'Bps'] = scaled(value, 100, 2, 'Enter percentages as numbers such as 5 or 7.5.');
    else if (name.endsWith('Times')) result[name.slice(0, -5) + 'Bps'] = scaled(value, 10_000, 4, 'Enter a multiple such as 1 or 1.5.');
    else if (name.endsWith('Amount')) {
      if (!currency) throw new AppError('Choose a market before entering an amount.', 422, 'AMOUNT_CURRENCY_REQUIRED');
      result[name.slice(0, -6) + 'Minor'] = minorAmount(value, currency);
    } else result[name] = value;
  }
  return result;
}
