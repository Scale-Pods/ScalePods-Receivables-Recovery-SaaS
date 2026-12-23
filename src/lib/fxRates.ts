/**
 * Client-side real-time exchange rate fetcher and conversion utility.
 * Reads Supabase exchange_rates (synced daily) first, falling back to
 * /api/exchange-rates, public open.er-api.com, and static baseline rates.
 */

import { getCurrencyCode, getCurrencySymbol } from './currency';
import { isSupabaseConfigured, supabase } from './supabase';
import type { Invoice } from '../dashboard/types/dashboard';

export interface ExchangeRatesSnapshot {
  base: string;
  rates: Record<string, number>;
  source: 'live' | 'fallback';
  provider?: string;
  updatedAt: string;
}

const CLIENT_CACHE_TTL_MS = 10 * 60 * 1000;

const BASELINE_USD_RATES: Record<string, number> = {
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
  BRL: 5.8,
  ZAR: 18.1,
};

let clientCache: { snapshot: ExchangeRatesSnapshot; fetchedAt: number } | null = null;

function normalizeClientRates(rawRates: unknown): Record<string, number> {
  const normalized: Record<string, number> = { USD: 1 };
  let parsed = rawRates;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return normalized;
    }
  }
  if (!parsed || typeof parsed !== 'object') return normalized;
  for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
    const code = String(key || '').trim().toUpperCase();
    const rate = Number(val);
    if (/^[A-Z]{3}$/.test(code) && Number.isFinite(rate) && rate > 0) {
      normalized[code] = rate;
    }
  }
  return normalized;
}

export async function fetchLiveExchangeRates(forceRefresh = false): Promise<ExchangeRatesSnapshot> {
  const now = Date.now();
  if (
    !forceRefresh &&
    clientCache &&
    now - clientCache.fetchedAt < CLIENT_CACHE_TTL_MS &&
    clientCache.snapshot.source === 'live'
  ) {
    return clientCache.snapshot;
  }

  // 1. Supabase daily exchange_rates table (populated by scheduled n8n sync)
  if (isSupabaseConfigured && supabase) {
    try {
      const { data, error } = await supabase
        .from('exchange_rates')
        .select('base, rates, updated_at')
        .eq('base', 'USD')
        .maybeSingle();
      if (!error && data?.rates) {
        const rates = normalizeClientRates(data.rates);
        if (Object.keys(rates).length > 1) {
          const snapshot: ExchangeRatesSnapshot = {
            base: data.base || 'USD',
            rates,
            source: 'live',
            provider: 'supabase:exchange_rates',
            updatedAt: data.updated_at || new Date().toISOString(),
          };
          clientCache = { snapshot, fetchedAt: now };
          return snapshot;
        }
      }
    } catch {
      // Fall through to /api/exchange-rates
    }
  }

  // 2. Server endpoint (/api/exchange-rates)
  try {
    const res = await fetch(forceRefresh ? '/api/exchange-rates?refresh=1' : '/api/exchange-rates', {
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      const json = await res.json();
      if (json?.rates && typeof json.rates === 'object') {
        const snapshot: ExchangeRatesSnapshot = {
          base: json.base || 'USD',
          rates: normalizeClientRates(json.rates),
          source: json.source === 'live' ? 'live' : 'fallback',
          provider: json.provider,
          updatedAt: json.updatedAt || new Date().toISOString(),
        };
        if (snapshot.source === 'live') {
          clientCache = { snapshot, fetchedAt: now };
        }
        return snapshot;
      }
    }
  } catch {
    // Fall through to direct browser fetch
  }

  // 3. Direct browser fallback to open.er-api.com
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/USD', {
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.rates && typeof data.rates === 'object') {
        const snapshot: ExchangeRatesSnapshot = {
          base: 'USD',
          rates: normalizeClientRates(data.rates),
          source: 'live',
          provider: 'open.er-api.com',
          updatedAt: data.time_last_update_utc || new Date().toISOString(),
        };
        clientCache = { snapshot, fetchedAt: now };
        return snapshot;
      }
    }
  } catch {
    // Fall through to baseline
  }

  if (clientCache) return clientCache.snapshot;

  return {
    base: 'USD',
    rates: { ...BASELINE_USD_RATES },
    source: 'fallback',
    provider: 'baseline',
    updatedAt: new Date().toISOString(),
  };
}

export function getFxRate(
  fromCurrency: unknown,
  toCurrency: unknown,
  rates: Record<string, number>
): number | null {
  const fromCode = getCurrencyCode(fromCurrency, '');
  const toCode = getCurrencyCode(toCurrency, '');
  if (!fromCode || !toCode) return null;
  if (fromCode === toCode) return 1;

  const rFrom = Number(rates[fromCode]);
  const rTo = Number(rates[toCode]);
  if (!Number.isFinite(rFrom) || rFrom <= 0 || !Number.isFinite(rTo) || rTo <= 0) {
    return null;
  }
  return rTo / rFrom;
}

export function convertCurrencyAmount(
  amount: number,
  fromCurrency: unknown,
  toCurrency: unknown,
  rates: Record<string, number>
): { amount: number; rate: number; converted: boolean; fromCode: string; toCode: string } {
  const fromCode = getCurrencyCode(fromCurrency, 'INR');
  const toCode = getCurrencyCode(toCurrency, 'INR');
  if (!Number.isFinite(amount)) {
    return { amount: 0, rate: 1, converted: false, fromCode, toCode };
  }
  if (fromCode === toCode) {
    return { amount, rate: 1, converted: false, fromCode, toCode };
  }

  const rate = getFxRate(fromCode, toCode, rates);
  if (rate === null) {
    return { amount, rate: 1, converted: false, fromCode, toCode };
  }

  const convertedAmount = Math.round((amount * rate + Number.EPSILON) * 100) / 100;
  return {
    amount: convertedAmount,
    rate,
    converted: true,
    fromCode,
    toCode,
  };
}

/**
 * Recalculates open cross-currency invoices for dashboard display using daily
 * rates, while leaving settled/paid invoices frozen at their collected amount.
 */
export function revalueOpenForeignInvoices(
  invoices: Invoice[],
  targetCurrencyInput: unknown,
  rates: Record<string, number>
): { invoices: Invoice[]; updatedCount: number } {
  const targetCode = getCurrencyCode(targetCurrencyInput, 'INR');
  const targetSymbol = getCurrencySymbol(targetCode, targetCode);
  let updatedCount = 0;

  const nextInvoices = invoices.map((inv) => {
    const isPaid = inv.status === 'paid' || inv.currentStage === 'Done';
    if (isPaid) return inv;

    const displayCode = getCurrencyCode(inv.currency, targetCode);
    const sourceCode = getCurrencyCode(
      inv.originalCurrencyCode || inv.originalCurrency || displayCode,
      displayCode
    );
    const sourceAmount =
      inv.originalAmount !== undefined && Number.isFinite(Number(inv.originalAmount))
        ? Number(inv.originalAmount)
        : Number(inv.amount || 0);
    let nextPaidAmount = inv.paidAmount;
    let nextPaymentHistory = inv.paymentHistory;
    if (displayCode !== targetCode) {
      if (inv.paidAmount !== undefined && inv.paidAmount > 0) {
        const paidConv = convertCurrencyAmount(inv.paidAmount, displayCode, targetCode, rates);
        if (paidConv.converted) nextPaidAmount = paidConv.amount;
      }
      if (inv.paymentHistory?.length) {
        nextPaymentHistory = inv.paymentHistory.map((entry) => {
          const entryConv = convertCurrencyAmount(entry.amount, displayCode, targetCode, rates);
          return entryConv.converted ? { ...entry, amount: entryConv.amount } : entry;
        });
      }
    }

    // Same billed & target currency with mismatched display currency (e.g. legacy row)
    if (sourceCode === targetCode) {
      if (displayCode === targetCode) return inv;
      updatedCount += 1;
      return {
        ...inv,
        amount: sourceAmount,
        paidAmount: nextPaidAmount,
        ...(nextPaymentHistory ? { paymentHistory: nextPaymentHistory } : {}),
        currency: targetSymbol,
        originalAmount: sourceAmount,
        originalCurrency: getCurrencySymbol(sourceCode, sourceCode),
        originalCurrencyCode: sourceCode,
        fxRate: 1,
      };
    }

    const conv = convertCurrencyAmount(sourceAmount, sourceCode, targetCode, rates);
    if (!conv.converted) return inv;

    if (
      inv.amount === conv.amount &&
      nextPaidAmount === inv.paidAmount &&
      nextPaymentHistory === inv.paymentHistory &&
      displayCode === targetCode &&
      inv.fxRate === conv.rate
    ) {
      return inv;
    }

    updatedCount += 1;
    return {
      ...inv,
      amount: conv.amount,
      paidAmount: nextPaidAmount,
      ...(nextPaymentHistory ? { paymentHistory: nextPaymentHistory } : {}),
      currency: targetSymbol,
      originalAmount: sourceAmount,
      originalCurrency: inv.originalCurrency || getCurrencySymbol(sourceCode, sourceCode),
      originalCurrencyCode: sourceCode,
      fxRate: conv.rate,
    };
  });

  return { invoices: nextInvoices, updatedCount };
}
