/**
 * Real-time foreign exchange rates & conversion helper.
 *
 * Fetches live USD-based rates from open.er-api.com (160+ ISO 4217 currencies)
 * with Frankfurter (ECB) as secondary live fallback and deterministic baseline
 * rates as last-resort offline fallback.
 */

const CACHE_TTL_MS = 15 * 60 * 1000;

const FALLBACK_USD_RATES = {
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
  BRL: 5.8,
  ZAR: 18.1,
  KRW: 1395,
  THB: 34.5,
  IDR: 15850,
  PHP: 58.6,
  MXN: 20.1,
  SEK: 10.7,
  NOK: 11.0,
  DKK: 6.88,
  PLN: 4.05,
  TRY: 34.6,
  SAR: 3.75,
  QAR: 3.64,
  OMR: 0.385,
  KWD: 0.307,
  BHD: 0.376,
  NGN: 1650,
  KES: 129,
};

let cachedSnapshot = null;

function normalizeRateMap(rawRates) {
  const normalized = { USD: 1 };
  if (!rawRates || typeof rawRates !== 'object') return normalized;
  for (const [key, val] of Object.entries(rawRates)) {
    const code = String(key || '').trim().toUpperCase();
    const rate = Number(val);
    if (/^[A-Z]{3}$/.test(code) && Number.isFinite(rate) && rate > 0) {
      normalized[code] = rate;
    }
  }
  return normalized;
}

async function fetchJsonWithTimeout(url, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLiveRates(options = {}) {
  const { forceRefresh = false } = options;
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedSnapshot &&
    now - cachedSnapshot.fetchedAt < CACHE_TTL_MS &&
    cachedSnapshot.source === 'live'
  ) {
    return cachedSnapshot;
  }

  // Primary: open.er-api.com (supports 160+ world currencies including INR, AED, SAR, SGD, NZD, etc.)
  try {
    const data = await fetchJsonWithTimeout('https://open.er-api.com/v6/latest/USD');
    if (data?.rates && typeof data.rates === 'object') {
      cachedSnapshot = {
        base: 'USD',
        rates: normalizeRateMap(data.rates),
        source: 'live',
        provider: 'open.er-api.com',
        updatedAt: data.time_last_update_utc || new Date().toISOString(),
        fetchedAt: now,
      };
      return cachedSnapshot;
    }
  } catch (err) {
    console.warn('[fxRates] Primary live FX API unavailable:', err?.message || err);
  }

  // Secondary: Frankfurter (ECB reference rates)
  try {
    const data = await fetchJsonWithTimeout('https://api.frankfurter.dev/v1/latest?base=USD');
    if (data?.rates && typeof data.rates === 'object') {
      cachedSnapshot = {
        base: 'USD',
        rates: { ...FALLBACK_USD_RATES, ...normalizeRateMap(data.rates) },
        source: 'live',
        provider: 'frankfurter.dev',
        updatedAt: data.date || new Date().toISOString(),
        fetchedAt: now,
      };
      return cachedSnapshot;
    }
  } catch (err) {
    console.warn('[fxRates] Secondary live FX API unavailable:', err?.message || err);
  }

  // Last resort: cached live snapshot if any, else offline baseline
  if (cachedSnapshot) {
    return cachedSnapshot;
  }

  return {
    base: 'USD',
    rates: { ...FALLBACK_USD_RATES },
    source: 'fallback',
    provider: 'baseline',
    updatedAt: new Date().toISOString(),
    fetchedAt: now,
  };
}

export function getConversionRate(fromCode, toCode, rates = FALLBACK_USD_RATES) {
  const from = String(fromCode || '').trim().toUpperCase();
  const to = String(toCode || '').trim().toUpperCase();
  if (!from || !to) return null;
  if (from === to) return 1;

  const rateFrom = Number(rates[from]);
  const rateTo = Number(rates[to]);
  if (!Number.isFinite(rateFrom) || rateFrom <= 0 || !Number.isFinite(rateTo) || rateTo <= 0) {
    return null;
  }
  return rateTo / rateFrom;
}

export function convertAmountWithRates(amount, fromCode, toCode, rates = FALLBACK_USD_RATES) {
  const numericAmount = Number(amount);
  const from = String(fromCode || '').trim().toUpperCase();
  const to = String(toCode || '').trim().toUpperCase();
  if (!Number.isFinite(numericAmount)) {
    return { amount: 0, rate: 1, converted: false, fromCode: from, toCode: to };
  }
  if (!from || !to || from === to) {
    return { amount: numericAmount, rate: 1, converted: false, fromCode: from, toCode: to };
  }

  const rate = getConversionRate(from, to, rates);
  if (rate === null) {
    return { amount: numericAmount, rate: 1, converted: false, fromCode: from, toCode: to };
  }

  const convertedAmount = Math.round((numericAmount * rate + Number.EPSILON) * 100) / 100;
  return {
    amount: convertedAmount,
    rate,
    converted: true,
    fromCode: from,
    toCode: to,
  };
}
