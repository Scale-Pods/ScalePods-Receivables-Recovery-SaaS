/**
 * Shared currency detection helpers.
 *
 * Invoice amounts are stored as plain numbers. The currency is detected from
 * the document (code or symbol) and carried alongside the amount so the UI
 * never silently assumes INR.
 */

export interface CurrencyInfo {
  code: string;
  symbol: string;
  label: string;
  aliases: string[];
}

export const CURRENCY_OPTIONS: CurrencyInfo[] = [
  { code: 'INR', symbol: '₹', label: 'INR — Indian Rupee', aliases: ['inr', 'rs', 'rs.', 'rupee', 'rupees', '₹'] },
  { code: 'USD', symbol: '$', label: 'USD — US Dollar', aliases: ['usd', 'us$', '$', 'dollar', 'dollars'] },
  { code: 'EUR', symbol: '€', label: 'EUR — Euro', aliases: ['eur', '€', 'euro', 'euros'] },
  { code: 'GBP', symbol: '£', label: 'GBP — British Pound', aliases: ['gbp', '£', 'pound', 'pounds'] },
  { code: 'AED', symbol: 'د.إ', label: 'AED — UAE Dirham', aliases: ['aed', 'د.إ', 'dirham', 'dirhams'] },
  { code: 'SAR', symbol: '﷼', label: 'SAR — Saudi Riyal', aliases: ['sar', '﷼', 'riyal', 'riyals'] },
  { code: 'SGD', symbol: 'S$', label: 'SGD — Singapore Dollar', aliases: ['sgd', 's$', 'singapore dollar', 'singapore dollars'] },
  { code: 'AUD', symbol: 'A$', label: 'AUD — Australian Dollar', aliases: ['aud', 'a$', 'australian dollar', 'australian dollars'] },
  { code: 'CAD', symbol: 'C$', label: 'CAD — Canadian Dollar', aliases: ['cad', 'c$', 'canadian dollar', 'canadian dollars'] },
  { code: 'JPY', symbol: '¥', label: 'JPY — Japanese Yen', aliases: ['jpy', '¥', 'yen'] },
  { code: 'CNY', symbol: 'CN¥', label: 'CNY — Chinese Yuan', aliases: ['cny', 'cn¥', 'rmb', 'yuan'] },
  { code: 'CHF', symbol: 'Fr', label: 'CHF — Swiss Franc', aliases: ['chf', 'fr', 'swiss franc', 'swiss francs'] },
  { code: 'HKD', symbol: 'HK$', label: 'HKD — Hong Kong Dollar', aliases: ['hkd', 'hk$', 'hong kong dollar'] },
  { code: 'MYR', symbol: 'RM', label: 'MYR — Malaysian Ringgit', aliases: ['myr', 'rm', 'ringgit'] },
];

const ASCII_ALIAS = /^[\x00-\x7F]+$/;
const THREE_LETTER_CODE = /^[A-Z]{3}$/;

export const OTHER_CURRENCY_VALUE = '__OTHER__';

const SUPPORTED_ISO_CODES: Set<string> | null = (() => {
  try {
    const fn = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
    if (typeof fn === 'function') {
      return new Set(fn('currency').map((c) => c.toUpperCase()));
    }
  } catch {
    // Fallback if runtime lacks Intl.supportedValuesOf
  }
  return null;
})();

export function isValidIsoCurrencyCode(value?: unknown): boolean {
  if (typeof value !== 'string') return false;
  const upper = value.trim().toUpperCase();
  if (!THREE_LETTER_CODE.test(upper)) return false;
  if (SUPPORTED_ISO_CODES) return SUPPORTED_ISO_CODES.has(upper);
  try {
    new Intl.NumberFormat('en-US', { style: 'currency', currency: upper });
    return true;
  } catch {
    return false;
  }
}

export function resolveIsoSymbol(code: string): string {
  const upper = code.trim().toUpperCase();
  const preset = CURRENCY_OPTIONS.find((c) => c.code === upper);
  if (preset) return preset.symbol;
  try {
    const parts = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: upper,
      currencyDisplay: 'narrowSymbol',
    }).formatToParts(0);
    const part = parts.find((p) => p.type === 'currency')?.value?.trim();
    if (part) return part;
  } catch {
    // Fallback below
  }
  return upper;
}

export function getCurrencyLabel(code: string): string {
  const upper = code.trim().toUpperCase();
  const preset = CURRENCY_OPTIONS.find((c) => c.code === upper);
  if (preset) return preset.label;
  try {
    const DisplayNamesCtor = (Intl as unknown as { DisplayNames?: new (locales: string[], opts: { type: string }) => { of: (c: string) => string | undefined } }).DisplayNames;
    if (DisplayNamesCtor) {
      const name = new DisplayNamesCtor(['en'], { type: 'currency' }).of(upper);
      if (name && name.toUpperCase() !== upper) return `${upper} — ${name}`;
    }
  } catch {
    // Ignore
  }
  return upper;
}

export function isPresetCurrency(code?: unknown): boolean {
  const upper = String(code || '').trim().toUpperCase();
  return CURRENCY_OPTIONS.some((c) => c.code === upper);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesAlias(text: string, alias: string): boolean {
  if (!ASCII_ALIAS.test(alias)) return text.includes(alias);
  const escaped = escapeRegExp(alias);
  return new RegExp(`(^|[^A-Z0-9])${escaped}(?=$|[^A-Z0-9]|[0-9])`, 'i').test(text);
}

/** Accepts an ISO code, symbol, label, or an object containing any of them. */
export function getCurrencyInfo(value?: unknown): CurrencyInfo | null {
  if (value === null || value === undefined) return null;

  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return getCurrencyInfo(
      record.code ??
        record.currency_code ??
        record.currencyCode ??
        record.iso ??
        record.symbol ??
        record.name ??
        record.currency
    );
  }

  const text = String(value).trim();
  if (!text) return null;

  const upper = text.toUpperCase();
  const exact = CURRENCY_OPTIONS.find((currency) => currency.code === upper || currency.symbol === text);
  if (exact) return exact;

  for (const currency of CURRENCY_OPTIONS) {
    if (currency.aliases.some((alias) => matchesAlias(text, alias))) return currency;
  }

  if (isValidIsoCurrencyCode(text)) {
    return {
      code: upper,
      symbol: resolveIsoSymbol(upper),
      label: getCurrencyLabel(upper),
      aliases: [upper.toLowerCase()],
    };
  }
  return null;
}

/** Scans free text (for example an AI summary or raw invoice text) for a currency. */
export function detectCurrencyFromText(value?: unknown): CurrencyInfo | null {
  return getCurrencyInfo(value);
}

export function getCurrencySymbol(value?: unknown, fallback = '₹'): string {
  const info = getCurrencyInfo(value);
  if (info) return info.symbol;
  if (typeof value === 'string' && value.trim()) return value.trim();
  return fallback;
}

export function getCurrencyCode(value?: unknown, fallback = 'INR'): string {
  const info = getCurrencyInfo(value);
  if (info) return info.code;
  if (typeof value === 'string' && THREE_LETTER_CODE.test(value.trim().toUpperCase())) {
    return value.trim().toUpperCase();
  }
  return fallback;
}
