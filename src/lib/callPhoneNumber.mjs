/**
 * Calling-number helpers shared by the dashboard and the server.
 *
 * An account can use exactly one outbound number for its calling agent, and
 * that number must carry the country dial code at the beginning (E.164 style,
 * e.g. +919876543210).
 */

export const COUNTRY_DIAL_CODES = {
  IN: { code: '91', nationalLength: 10 },
  US: { code: '1', nationalLength: 10 },
  CA: { code: '1', nationalLength: 10 },
  GB: { code: '44', nationalLength: 10 },
  AU: { code: '61', nationalLength: 9 },
  AE: { code: '971', nationalLength: 9 },
  SG: { code: '65', nationalLength: 8 },
};

/** Dial code for a two-letter ISO country code, or an empty string. */
export function countryDialCode(countryISO) {
  const iso = String(countryISO ?? '').trim().toUpperCase();
  return COUNTRY_DIAL_CODES[iso]?.code || '';
}

/**
 * Infer a two-letter ISO country from an international phone number's dial
 * code. Used when the DialNexa inventory row does not include `country_iso`.
 */
export function inferCountryISOFromPhoneNumber(number) {
  const digits = String(number ?? '').replace(/\D/g, '');
  if (!digits) return '';

  const entries = Object.entries(COUNTRY_DIAL_CODES).sort(
    (a, b) => b[1].code.length - a[1].code.length
  );
  for (const [iso, meta] of entries) {
    if (!digits.startsWith(meta.code)) continue;
    const local = digits.slice(meta.code.length);
    if (!meta.nationalLength || local.length === meta.nationalLength) return iso;
  }
  return '';
}

/**
 * Format a number as `+<dial code><local number>`.
 *
 * - Numbers that already start with `+` are kept international.
 * - Numbers that already include the dial code (e.g. 919876543210 for India)
 *   are not prefixed twice.
 * - A national trunk prefix `0` is dropped before the dial code is added.
 * - Without a known country the untouched value is returned, so a stored local
 *   number is never garbled.
 */
export function formatCallPhoneNumber(number, countryISO = '') {
  const raw = String(number ?? '').trim();
  if (!raw) return '';

  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';

  if (raw.startsWith('+')) return `+${digits}`;

  const iso = String(countryISO ?? '').trim().toUpperCase();
  const meta = COUNTRY_DIAL_CODES[iso];
  if (!meta) return raw;

  let local = digits;
  if (
    meta.nationalLength &&
    local.length === meta.nationalLength + 1 &&
    local.startsWith('0')
  ) {
    local = local.slice(1);
  }

  if (
    meta.nationalLength &&
    local.length === meta.nationalLength + meta.code.length &&
    local.startsWith(meta.code)
  ) {
    return `+${local}`;
  }

  return `+${meta.code}${local}`;
}

/**
 * Keep only the first number in a stored comma-separated value. Accounts are
 * limited to one calling number, so any legacy extra entries are ignored.
 */
export function firstCallPhoneNumber(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  return raw.split(',')[0].trim();
}
