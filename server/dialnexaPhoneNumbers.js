/**
 * DialNexa phone-number inventory and purchases for the Voice Calls channel.
 *
 * Available numbers come from the provider inventory:
 * GET /v1/organization-phone-numbers/plivo-numbers?country_iso=..&type=..
 * The pricing endpoint only returns a reference catalogue (it has no numbers to
 * buy and is often empty), so the dashboard searches live inventory instead.
 * A number is bought with POST /v1/organization-phone-numbers/purchase.
 *
 * Both calls use the account's DialNexa API key (the one just entered, or the
 * encrypted `call_key` already stored on the account).
 *
 * An account can use exactly one outbound calling number. Purchased/owned
 * numbers replace `Credentials."Call_PhNo"` and are stored with their country
 * dial code (for example `+919876543210`).
 */

import {
  findCredentialRow,
  getCredentialsSupabaseClient,
} from './aiCredentials.js';
import {
  DIALNEXA_API_BASE,
  resolveSavedCallKey,
} from './dialnexaVoices.js';
import {
  firstCallPhoneNumber,
  formatCallPhoneNumber,
} from '../src/lib/callPhoneNumber.mjs';

export const DIALNEXA_PHONE_PRICING_PATH = '/v1/phone-number-pricing';
export const DIALNEXA_PHONE_SEARCH_PATH = '/v1/organization-phone-numbers/plivo-numbers';
export const DIALNEXA_OWNED_PHONE_NUMBERS_PATH = '/v1/organization-phone-numbers';
export const DIALNEXA_PHONE_PURCHASE_PATH = '/v1/organization-phone-numbers/purchase';
// DialNexa's Plivo provider id. The pricing catalogue and the workspace's own
// numbers are checked first; this keeps buying possible on a fresh workspace.
export const DIALNEXA_PLIVO_PROVIDER_ID = 'mh00mke5j83neo';
export const DIALNEXA_PHONE_TYPES = ['local', 'tollfree', 'mobile'];

function envValue(env, key) {
  return env?.[key] || process.env[key] || '';
}

function text(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && typeof value !== 'object' && String(value).trim() !== '') {
      return String(value).trim();
    }
  }
  return '';
}

function fail(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function schemaErrorMessage(message) {
  const raw = message || 'Could not save the phone number.';
  if (
    /Call_PhNo/i.test(raw) &&
    /(does not exist|schema cache|Could not find|column)/i.test(raw)
  ) {
    return 'The Credentials."Call_PhNo" column is missing. Run the database schema migration, then retry.';
  }
  return raw;
}

/** Split a stored `Call_PhNo` value into a clean, de-duplicated list. */
export function parseCallPhoneNumbers(value) {
  const raw = text(value);
  if (!raw) return [];

  const numbers = [];
  for (const part of raw.split(',')) {
    const number = part.trim();
    if (number && !numbers.includes(number)) numbers.push(number);
  }
  return numbers;
}

/**
 * Return the single outbound number a `Call_PhNo` value should hold. When a
 * selection is provided it wins; otherwise the first stored legacy number is
 * kept. Accounts are limited to one calling number.
 */
export function preferCallPhoneNumber(existing, selected) {
  const preferred = text(selected);
  if (preferred) return preferred;
  return parseCallPhoneNumbers(existing)[0] || '';
}

/** Append one or more numbers to an existing `Call_PhNo` value. */
export function appendCallPhoneNumbers(existing, additions) {
  const numbers = parseCallPhoneNumbers(existing);
  const incoming = Array.isArray(additions) ? additions : [additions];

  for (const addition of incoming) {
    const number =
      typeof addition === 'string'
        ? addition.trim()
        : text(addition?.phoneNumber, addition?.phone_number);
    if (number && !numbers.includes(number)) numbers.push(number);
  }

  return numbers.join(',');
}

function nestedObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/**
 * Normalize a pricing row. The pricing endpoint is tolerant of the common
 * shapes DialNexa uses (flat fields or nested country / provider / price
 * objects) so the UI always gets the three fields the purchase call needs.
 */
export function normalizeDialnexaPhoneNumber(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const provider = nestedObject(raw.telephonyProvider) || nestedObject(raw.telephony_provider);
  const country = nestedObject(raw.country);
  const price = nestedObject(raw.price);

  const phoneNumber = text(
    raw.phoneNumber,
    raw.phone_number,
    raw.number,
    raw.msisdn,
    raw.e164,
    raw.phone
  );
  if (!phoneNumber) return null;

  const telephonyProviderId = text(
    raw.telephonyProviderId,
    raw.telephony_provider_id,
    raw.providerId,
    raw.provider_id,
    provider?.id,
    provider?._id,
    provider?.telephonyProviderId
  );

  const countryISO = text(
    raw.countryISO,
    raw.country_iso,
    raw.countryIso,
    raw.isoCountry,
    raw.iso_country,
    raw.countryCode,
    raw.country_code,
    country?.isoCode,
    country?.iso,
    country?.code,
    country?.countryISO
  ).toUpperCase();

  const priceValue = text(
    raw.monthlyPrice,
    raw.monthly_price,
    raw.monthlyRentalRate,
    raw.monthly_rental_rate,
    raw.pricePerMonth,
    raw.price_per_month,
    raw.rentalRate,
    raw.rental_rate,
    raw.cost,
    raw.amount,
    raw.rate,
    price?.amount,
    price?.value,
    price?.price
  );
  const currency = text(
    raw.currency,
    raw.currencyCode,
    raw.currency_code,
    price?.currency,
    price?.currencyCode
  ).toUpperCase();

  const providerName = text(
    raw.telephonyProviderName,
    raw.providerName,
    raw.provider_name,
    provider?.name,
    provider?.label
  );
  const region = text(
    raw.region,
    raw.state,
    raw.city,
    raw.locality,
    raw.area,
    raw.location,
    raw.countryName,
    country?.name,
    country?.title
  );
  const label =
    text(raw.label, raw.displayName, raw.display_name, raw.friendlyName, raw.friendly_name) ||
    [phoneNumber, region].filter(Boolean).join(' · ');

  return {
    id: text(raw.id, raw._id, raw.uuid) || phoneNumber,
    phoneNumber,
    telephonyProviderId,
    countryISO,
    price: priceValue,
    currency,
    providerName,
    region,
    label,
    type: text(raw.type, raw.numberType, raw.number_type),
  };
}

function collectRows(payload) {
  if (Array.isArray(payload)) return payload;
  const record = nestedObject(payload);
  if (!record) return [];

  const listKeys = [
    'data',
    'phoneNumbers',
    'phone_numbers',
    'numbers',
    'items',
    'results',
    'pricing',
    'records',
    'list',
    'objects',
  ];

  for (const key of listKeys) {
    const value = record[key];
    if (Array.isArray(value)) return value;
    if (nestedObject(value)) {
      const nested = collectRows(value);
      if (nested.length) return nested;
    }
  }

  const collected = [];
  for (const value of Object.values(record)) {
    if (Array.isArray(value)) collected.push(...value);
    else if (nestedObject(value)) collected.push(...collectRows(value));
  }
  return collected;
}

/** Normalize a pricing payload (bare array or common envelopes) into rows. */
export function normalizeDialnexaPhoneNumberList(payload) {
  const seen = new Set();
  const numbers = [];

  for (const row of collectRows(payload)) {
    const number = normalizeDialnexaPhoneNumber(row);
    if (!number || seen.has(number.phoneNumber)) continue;
    seen.add(number.phoneNumber);
    numbers.push(number);
  }

  return numbers;
}

async function requestDialnexa(path, apiKey, { method = 'GET', body, env, action } = {}) {
  const key = text(apiKey);
  if (!key) {
    throw fail(`Enter the DialNexa API key before ${action || 'using phone numbers'}.`, 400);
  }

  const base = text(envValue(env, 'DIALNEXA_API_BASE')) || DIALNEXA_API_BASE;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  let response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw fail('DialNexa took too long to respond. Try again.', 504);
    }
    throw fail(`Could not reach DialNexa to ${action || 'load phone numbers'}.`, 502);
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 401) {
    throw fail('DialNexa rejected that API key. Check the key and try again.', 401);
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // Some errors return an empty/non-JSON body; fall back to the status.
  }

  if (!response.ok) {
    const message = text(
      payload?.message,
      payload?.error?.message,
      payload?.error,
      payload?.detail
    );
    if (response.status === 403) {
      throw fail(
        message ||
          'DialNexa denied this request. Complete the telephony KYC in your DialNexa workspace, then try again.',
        403
      );
    }
    throw fail(
      message || `DialNexa returned ${response.status} while trying to ${action || 'load phone numbers'}.`,
      response.status >= 500 ? 502 : 400
    );
  }

  return payload;
}

/**
 * Read DialNexa's reference pricing catalogue. The catalogue is informational:
 * it does not contain buyable numbers and can legitimately be empty.
 */
export async function fetchDialnexaPhoneNumberPricing(apiKey, { env = process.env } = {}) {
  const payload = await requestDialnexa(DIALNEXA_PHONE_PRICING_PATH, apiKey, {
    env,
    action: 'load phone number pricing',
  });
  const numbers = normalizeDialnexaPhoneNumberList(payload);
  return { phoneNumbers: numbers, count: numbers.length };
}

function normalizeCountryISO(value) {
  const country = text(value).toUpperCase();
  return /^[A-Z]{2}$/.test(country) ? country : '';
}

/**
 * Resolve the telephony provider id a Plivo inventory purchase needs. The
 * pricing catalogue is the documented source, but it can be empty, so the
 * workspace's existing numbers are used as a fallback before the global Plivo
 * provider id from DialNexa's examples.
 */
async function resolveDialnexaPlivoProviderId(apiKey, { env = process.env } = {}) {
  const [pricing, owned] = await Promise.allSettled([
    requestDialnexa(DIALNEXA_PHONE_PRICING_PATH, apiKey, {
      env,
      action: 'load phone number pricing',
    }),
    requestDialnexa(`${DIALNEXA_OWNED_PHONE_NUMBERS_PATH}?page=1&limit=50`, apiKey, {
      env,
      action: 'load workspace phone numbers',
    }),
  ]);

  for (const result of [pricing, owned]) {
    if (result.status !== 'fulfilled') continue;
    const match = normalizeDialnexaPhoneNumberList(result.value).find(
      (number) => number.telephonyProviderId
    );
    if (match) return match.telephonyProviderId;
  }

  return DIALNEXA_PLIVO_PROVIDER_ID;
}

/**
 * Search the Plivo inventory for numbers that are actually available to buy.
 * Matches DialNexa's `GET /v1/organization-phone-numbers/plivo-numbers` endpoint:
 * `type` defaults to `tollfree`, and `countryISO` is optional so the caller can
 * request all countries (`?type=tollfree`) or narrow to one (`?country_iso=IN&type=tollfree`).
 */
export async function fetchDialnexaAvailablePhoneNumbers(
  apiKey,
  { countryISO = '', type = 'tollfree', region = '' } = {},
  { env = process.env } = {}
) {
  const requestedCountry = text(countryISO).toUpperCase();
  const country = normalizeCountryISO(countryISO);
  if (requestedCountry && !country) {
    throw fail('Choose a valid two-letter country code (for example IN or US).', 400);
  }

  const numberType = text(type).toLowerCase() || 'tollfree';
  if (!DIALNEXA_PHONE_TYPES.includes(numberType)) {
    throw fail('Choose a phone number type: local, tollfree or mobile.', 400);
  }

  const regionValue = text(region);
  const query = new URLSearchParams({ type: numberType });
  if (country) query.set('country_iso', country);
  if (regionValue) query.set('region', regionValue);

  const [searchResult, providerResult] = await Promise.allSettled([
    requestDialnexa(`${DIALNEXA_PHONE_SEARCH_PATH}?${query.toString()}`, apiKey, {
      env,
      action: 'search phone numbers',
    }),
    resolveDialnexaPlivoProviderId(apiKey, { env }),
  ]);

  if (searchResult.status === 'rejected') throw searchResult.reason;

  const providerId =
    providerResult.status === 'fulfilled' ? providerResult.value : DIALNEXA_PLIVO_PROVIDER_ID;
  const payload = searchResult.value;
  const numbers = normalizeDialnexaPhoneNumberList(payload).map((number) => ({
    ...number,
    telephonyProviderId: number.telephonyProviderId || providerId,
    countryISO: number.countryISO || country,
  }));

  return {
    phoneNumbers: numbers,
    count: numbers.length,
    providerId,
    countryISO: country,
    type: numberType,
    region: regionValue,
    // Plivo explains an empty result in data.error while still returning 200.
    warning: text(payload?.data?.error),
  };
}

/**
 * Load the numbers that already belong to the API key's DialNexa workspace.
 * This is checked before offering a purchase, so an account that already has a
 * number can start calling without buying another one.
 */
export async function fetchDialnexaOwnedPhoneNumbers(apiKey, { env = process.env } = {}) {
  const payload = await requestDialnexa(
    `${DIALNEXA_OWNED_PHONE_NUMBERS_PATH}?page=1&limit=50`,
    apiKey,
    { env, action: 'load workspace phone numbers' }
  );
  const phoneNumbers = normalizeDialnexaPhoneNumberList(payload);
  return { phoneNumbers, count: phoneNumbers.length };
}

/** Buy a phone number for the workspace. */
export async function purchaseDialnexaPhoneNumber(
  apiKey,
  { phoneNumber, telephonyProviderId, countryISO } = {},
  { env = process.env } = {}
) {
  const number = text(phoneNumber);
  const providerId = text(telephonyProviderId);
  const country = text(countryISO).toUpperCase();

  if (!number || !providerId || !country) {
    throw fail(
      'Choose a phone number with its provider and country before buying.',
      400
    );
  }

  const payload = await requestDialnexa(DIALNEXA_PHONE_PURCHASE_PATH, apiKey, {
    method: 'POST',
    env,
    action: 'buy the phone number',
    body: {
      phoneNumber: number,
      telephonyProviderId: providerId,
      countryISO: country,
    },
  });

  return { phoneNumber: number, telephonyProviderId: providerId, countryISO: country, result: payload };
}

/**
 * Persist the account's single calling number in `Credentials."Call_PhNo"`.
 * Any previous value is replaced, and extra incoming entries are ignored.
 */
export async function saveCallPhoneNumbers(
  env,
  { uid, email } = {},
  phoneNumbers,
  countryISO = ''
) {
  const incoming = (Array.isArray(phoneNumbers) ? phoneNumbers : [phoneNumbers])
    .map((value) =>
      text(
        typeof value === 'string' ? value : value?.phoneNumber,
        value?.phone_number
      )
    )
    .filter(Boolean);

  if (!incoming.length) throw fail('A phone number is required.', 400);

  const singleNumber = formatCallPhoneNumber(incoming[0], countryISO) || incoming[0];
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) throw new Error('The cloud database is not configured on the server.');

  const row = await findCredentialRow(supabase, { uid, email });
  if (!row) {
    throw new Error(
      'No account record was found for this login. Sign in again and retry, or create the Credentials row first.'
    );
  }

  const { data, error } = await supabase
    .from('Credentials')
    .update({ 'Call_PhNo': singleNumber })
    .eq('id', row.id)
    .select('*')
    .maybeSingle();

  if (error) throw new Error(schemaErrorMessage(error.message));

  const stored = firstCallPhoneNumber(data?.['Call_PhNo'] ?? singleNumber);
  return {
    success: true,
    phoneNumber: stored,
    phoneNumbers: stored ? [stored] : [],
  };
}

/** Persist a purchased number in `Credentials."Call_PhNo"`. */
export async function savePurchasedCallPhoneNumber(
  env,
  identity,
  phoneNumber,
  countryISO = ''
) {
  return saveCallPhoneNumbers(env, identity, [phoneNumber], countryISO);
}

/** Read the single calling number saved on the account. */
export async function describeCallPhoneNumbers(env, { uid, email } = {}) {
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) return [];

  try {
    const row = await findCredentialRow(supabase, { uid, email });
    const stored = firstCallPhoneNumber(row?.['Call_PhNo']);
    return stored ? [stored] : [];
  } catch {
    return [];
  }
}

/** Use the submitted key for this request, otherwise fall back to the saved key. */
export async function resolveDialnexaPhoneKey(env, identity, apiKey) {
  const submitted = text(apiKey);
  if (submitted) return submitted;
  return resolveSavedCallKey(env, identity);
}
