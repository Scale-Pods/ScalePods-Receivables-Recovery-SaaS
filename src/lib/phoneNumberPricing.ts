/**
 * Format DialNexa phone-number inventory rental prices for display.
 *
 * DialNexa proxies Plivo's number inventory, whose `monthly_rental_rate` is
 * quoted in USD unless the row explicitly includes a currency. We show each
 * number's rental in the currency of its country (IN -> ₹, US -> $, etc.)
 * using the app's live FX rates, with a clean 2-decimal amount.
 */

import { convertCurrencyAmount } from './fxRates';
import { getCurrencySymbol, isValidIsoCurrencyCode } from './currency';

export const DIALNEXA_BASE_CURRENCY = 'USD';

export const COUNTRY_CURRENCY: Record<string, string> = {
  IN: 'INR',
  US: 'USD',
  GB: 'GBP',
  AE: 'AED',
  SA: 'SAR',
  SG: 'SGD',
  AU: 'AUD',
  NZ: 'NZD',
  CA: 'CAD',
  JP: 'JPY',
  CN: 'CNY',
  CH: 'CHF',
  HK: 'HKD',
  MY: 'MYR',
  DE: 'EUR',
  FR: 'EUR',
  ES: 'EUR',
  IT: 'EUR',
  NL: 'EUR',
  IE: 'EUR',
  BE: 'EUR',
  AT: 'EUR',
  PT: 'EUR',
  FI: 'EUR',
};

/** Fallback rates used only before live rates finish loading. */
export const BASELINE_RATES: Record<string, number> = {
  USD: 1,
  INR: 85,
  EUR: 0.92,
  GBP: 0.79,
  AED: 3.67,
  SAR: 3.75,
  SGD: 1.34,
  AUD: 1.53,
  CAD: 1.39,
  JPY: 152,
  CNY: 7.24,
  CHF: 0.88,
  HKD: 7.78,
  MYR: 4.42,
  NZD: 1.68,
};

export function formatPhoneNumberMonthlyPrice(
  rawPrice: unknown,
  rawCountryISO: unknown,
  rawCurrency: unknown,
  rates: Record<string, number>
): string | null {
  if (rawPrice === null || rawPrice === undefined) return null;
  const priceText = String(rawPrice).trim();
  if (!priceText) return null;

  const numericPrice = Number(priceText.replace(/,/g, ''));
  if (!Number.isFinite(numericPrice) || numericPrice < 0) return null;

  const suppliedCurrency = String(rawCurrency ?? '').trim().toUpperCase();
  const hasSuppliedCurrency = isValidIsoCurrencyCode(suppliedCurrency);
  const sourceCurrency = hasSuppliedCurrency ? suppliedCurrency : DIALNEXA_BASE_CURRENCY;

  const countryISO = String(rawCountryISO ?? '').trim().toUpperCase();
  const targetCurrency = COUNTRY_CURRENCY[countryISO] || sourceCurrency;

  const converted = convertCurrencyAmount(numericPrice, sourceCurrency, targetCurrency, rates);
  const value = converted.converted ? converted.amount : numericPrice;
  const symbol = getCurrencySymbol(targetCurrency, targetCurrency);
  const zeroDecimals = targetCurrency === 'JPY';
  const formatted = value.toLocaleString(targetCurrency === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: zeroDecimals || Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: zeroDecimals ? 0 : 2,
  });

  return `${converted.converted ? '≈ ' : ''}${symbol}${formatted}/mo`;
}
