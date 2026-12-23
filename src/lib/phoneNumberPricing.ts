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
  INR: 90.5,
  EUR: 0.92,
  GBP: 0.79,
  AED: 3.67,
  SAR: 3.75,
  SGD: 1.35,
  AUD: 1.53,
  CAD: 1.39,
  JPY: 152,
  CNY: 7.24,
  CHF: 0.88,
  HKD: 7.8,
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
  const localCurrency = COUNTRY_CURRENCY[countryISO] || sourceCurrency;

  const sourceSymbol = getCurrencySymbol(sourceCurrency, sourceCurrency);
  const sourceZeroDecimals = sourceCurrency === 'JPY';
  const sourceFormatted = numericPrice.toLocaleString(sourceCurrency === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: sourceZeroDecimals || Number.isInteger(numericPrice) ? 0 : 2,
    maximumFractionDigits: sourceZeroDecimals ? 0 : 2,
  });

  // Show the provider/API price in its source currency. DialNexa's final billed
  // rental can include margin/taxes, so a converted local "final" price is misleading.
  if (localCurrency === sourceCurrency) {
    return `${sourceSymbol}${sourceFormatted}/mo`;
  }

  const converted = convertCurrencyAmount(numericPrice, sourceCurrency, localCurrency, rates);
  if (!converted.converted) {
    return `${sourceSymbol}${sourceFormatted}/mo`;
  }

  const localSymbol = getCurrencySymbol(localCurrency, localCurrency);
  const localZeroDecimals = localCurrency === 'JPY';
  const localFormatted = converted.amount.toLocaleString(localCurrency === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: localZeroDecimals || Number.isInteger(converted.amount) ? 0 : 2,
    maximumFractionDigits: localZeroDecimals ? 0 : 2,
  });

  return `${sourceSymbol}${sourceFormatted}/mo (≈ ${localSymbol}${localFormatted})`;
}
