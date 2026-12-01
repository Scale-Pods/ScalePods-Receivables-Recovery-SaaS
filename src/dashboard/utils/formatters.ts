/**
 * Currency & Number Formatting Utilities
 *
 * formatINR is kept for aggregates that are genuinely INR-only. Invoice-level
 * amounts should use formatMoney so the currency detected during extraction is
 * preserved in the UI.
 */

import { getCurrencyCode, getCurrencyInfo, getCurrencySymbol } from '../../lib/currency';

type FormatOptions = { compact?: boolean; hideSymbol?: boolean };

export function formatMoney(amount: number, currency?: string | null, options?: FormatOptions): string {
  if (isNaN(amount)) return `${options?.hideSymbol ? '' : getCurrencySymbol(currency)}0`;

  const info = getCurrencyInfo(currency);
  const code = getCurrencyCode(currency);
  const rawSymbol = options?.hideSymbol ? '' : getCurrencySymbol(currency);
  const symbol = rawSymbol && rawSymbol === code ? `${rawSymbol} ` : rawSymbol;
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);

  if (options?.compact) {
    if (code === 'INR') {
      if (abs >= 10000000) {
        return `${sign}${symbol}${(abs / 10000000).toFixed(2).replace(/\.00$/, '')} Cr`;
      }
      if (abs >= 100000) {
        return `${sign}${symbol}${(abs / 100000).toFixed(1).replace(/\.0$/, '')}L`;
      }
    }
    if (abs >= 1000000000) {
      return `${sign}${symbol}${(abs / 1000000000).toFixed(1).replace(/\.0$/, '')}B`;
    }
    if (abs >= 1000000) {
      return `${sign}${symbol}${(abs / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
    }
    if (abs >= 1000) {
      return `${sign}${symbol}${(abs / 1000).toFixed(0)}k`;
    }
    return `${sign}${symbol}${abs}`;
  }

  // Indian grouping for INR, standard grouping for every other currency.
  const formatted = new Intl.NumberFormat(code === 'INR' || info?.code === 'INR' ? 'en-IN' : 'en-US', {
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  }).format(amount);

  return `${symbol}${formatted}`;
}

export function formatINR(amount: number, options?: FormatOptions): string {
  return formatMoney(amount, 'INR', options);
}

export function formatLakhs(amount: number): string {
  const lakhs = (amount / 100000).toFixed(1).replace(/\.0$/, '');
  return `₹${lakhs} Lakhs`;
}
