/**
 * Server-side DialNexa AI Voice & Telephony client (`https://api.dialnexa.com/v1`).
 *
 * Multi-tenant by design: every request resolves the caller's decrypted DialNexa
 * key from the existing `Credentials.call_key` column (AES-256-GCM via
 * decryptAiKey / AI_CREDENTIALS_SECRET) before calling DialNexa. An explicit
 * submitted key or an optional platform fallback (DIALNEXA_API_KEY) is used
 * only when the tenant has no saved key; no tenant ever falls back to another
 * tenant's key. Plaintext keys never leave the server.
 *
 * Saving data intentionally continues through the existing flow:
 *   - Credentials.call_key / call_voice / "Call_AgentId" / "Call_PhNo" /
 *     call_reminderprompt / call_followupprompt (server/callCredentials.js)
 *   - recovery_outreach.call_N_* columns for call results (server/voiceWebhook.js)
 */

import {
  decryptAiKey,
  findCredentialRow,
  getCredentialsSupabaseClient,
  maskAiKey,
} from './aiCredentials.js';
import { COUNTRY_DIAL_CODES, formatCallPhoneNumber } from '../src/lib/callPhoneNumber.mjs';
import { DIALNEXA_API_BASE, resolveSavedCallKey } from './dialnexaVoices.js';
import { normalizeDialnexaAgent } from './dialnexaAgents.js';

export const DIALNEXA_AGENTS_PATH = '/v1/agents';
export const DIALNEXA_CALLS_PATH = '/v1/calls';

export const AGENT_GUARDRAILS = Object.freeze({
  welcomeMessageMaxLength: 240,
  boostedKeywordMaxTerms: 100,
  boostedKeywordMaxLength: 50,
  boostedKeywordsMaxTotalLength: 2000,
  silenceMinSec: 15,
  silenceMaxSec: 30,
  ringMinSec: 10,
  ringMaxSec: 30,
  maxCallDurationMinSec: 60,
  maxCallDurationMaxSec: 7200,
  reminderIntervalMinSec: 5,
  reminderIntervalMaxSec: 25,
});

const E164_RE = /^\+[1-9]\d{6,14}$/;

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

function objectValue(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function normalizeBearer(value) {
  const raw = String(value || '').trim();
  return /^Bearer\s+/i.test(raw) ? raw.slice(7).trim() : raw;
}

/** Validate a `+<country code><number>` E.164 string. */
export function isValidE164PhoneNumber(value) {
  return E164_RE.test(String(value || '').trim());
}

/**
 * Normalize any recipient or caller-ID number to E.164.
 *
 * Handles `+` prefixes, `00` international prefixes, national trunk `0`,
 * known dial-code prefixes, and country-scoped national numbers. Returns an
 * empty string when the number cannot be normalized confidently so callers
 * can report a clear validation error instead of dialling a malformed number.
 */
export function formatE164PhoneNumber(value, defaultCountryISO = '') {
  const raw = String(value ?? '').trim();
  if (!raw) return '';

  const hasPlus = raw.startsWith('+');
  const hasInternationalPrefix = /^00\d/.test(raw);
  let digits = raw.replace(/\D/g, '');
  if (!digits) return '';

  if (hasInternationalPrefix) digits = digits.slice(2);

  const iso = String(defaultCountryISO ?? '').trim().toUpperCase();
  const country = COUNTRY_DIAL_CODES[iso];

  if (hasPlus || hasInternationalPrefix) {
    return isValidE164PhoneNumber(`+${digits}`) ? `+${digits}` : '';
  }

  if (country) {
    const formatted = formatCallPhoneNumber(raw, iso);
    return isValidE164PhoneNumber(formatted) ? formatted : '';
  }

  // Recognize a full international number that already includes its dial code.
  const matchingCodes = Object.entries(COUNTRY_DIAL_CODES)
    .sort((a, b) => b[1].code.length - a[1].code.length)
    .filter(([, meta]) => digits.startsWith(meta.code));
  for (const [, meta] of matchingCodes) {
    const local = digits.slice(meta.code.length);
    if (meta.nationalLength && local.length !== meta.nationalLength) continue;
    if (isValidE164PhoneNumber(`+${digits}`)) return `+${digits}`;
  }

  // Eleven to fifteen digits are international by ITU-T E.164 convention.
  if (digits.length >= 11 && digits.length <= 15 && !/^0/.test(digits)) {
    return `+${digits}`;
  }

  return '';
}

/**
 * Resolve the tenant's DialNexa API key from the existing encrypted column.
 * Explicit submitted keys take precedence, then the account's saved key, then
 * an optional platform fallback key. Never returns another tenant's key.
 */
export async function resolveDialnexaCredential(env, identity = {}, { apiKey } = {}) {
  const submitted = normalizeBearer(apiKey);
  if (submitted) {
    return { apiKey: submitted, keyHint: maskAiKey(submitted), source: 'submitted' };
  }

  let tenantKey = '';
  try {
    tenantKey = await resolveSavedCallKey(env, identity);
  } catch (error) {
    // A saved key that cannot be decrypted must be re-entered by this tenant;
    // silently falling back to a platform key would hide the broken credential.
    if (/could not be decrypted/i.test(error?.message || '')) throw error;
    tenantKey = '';
  }

  if (tenantKey) {
    return { apiKey: tenantKey, keyHint: maskAiKey(tenantKey), source: 'tenant' };
  }

  const fallback = normalizeBearer(envValue(env, 'DIALNEXA_API_KEY'));
  if (fallback) {
    return { apiKey: fallback, keyHint: maskAiKey(fallback), source: 'platform' };
  }

  return { apiKey: '', keyHint: '', source: '' };
}

/**
 * Read a saved credential row and decrypt its DialNexa key without throwing
 * when no key exists yet. Used by connect/verify endpoints.
 */
export async function describeDialnexaConnection(env, identity = {}) {
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) return { hasKey: false, keyHint: '', needsReconnect: false };

  const row = await findCredentialRow(supabase, identity);
  const stored = String(row?.call_key || '').trim();
  if (!stored) return { hasKey: false, keyHint: '', needsReconnect: false };

  try {
    const key = decryptAiKey(stored, env);
    return { hasKey: Boolean(key), keyHint: maskAiKey(key), needsReconnect: false };
  } catch {
    return { hasKey: false, keyHint: '', needsReconnect: true };
  }
}

/**
 * Sanitize boosted keywords: alphanumeric + spaces only, max 100 unique terms,
 * 50 chars per term, 2000 chars total. Accepts an array or a delimited string.
 */
export function sanitizeBoostedKeywords(value) {
  if (value === undefined || value === null) return undefined;

  const rawTerms = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\n,;|]+/)
      : [];

  const seen = new Set();
  const result = [];
  let total = 0;

  for (const entry of rawTerms) {
    if (result.length >= AGENT_GUARDRAILS.boostedKeywordMaxTerms) break;
    const clean = String(entry ?? '')
      .replace(/[^a-zA-Z0-9 ]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, AGENT_GUARDRAILS.boostedKeywordMaxLength);
    if (!clean) continue;

    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    if (total + clean.length > AGENT_GUARDRAILS.boostedKeywordsMaxTotalLength) continue;

    seen.add(key);
    result.push(clean);
    total += clean.length;
  }

  return result;
}

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

/**
 * Enforce all known DialNexa agent guardrails and normalize camelCase aliases
 * to the snake_case fields DialNexa expects.
 *
 * Restricted flags (`listening_backchannel`, `predictive_preprocessing_enabled`)
 * are only ever included when explicitly `true`; sending `false` returns 403
 * for non-super-admin keys.
 */
export function sanitizeAgentConfig(input = {}) {
  const raw = objectValue(input) || {};
  const pick = (...keys) => {
    for (const key of keys) {
      if (raw[key] !== undefined && raw[key] !== null && raw[key] !== '') return raw[key];
    }
    return undefined;
  };

  const body = {};
  const simpleFields = {
    title: ['title', 'name', 'agent_name'],
    description: ['description', 'summary'],
    system_prompt_text: ['system_prompt_text', 'system_prompt', 'systemPrompt', 'prompt_text'],
    voice_id: ['voice_id', 'voiceId'],
    language_id: ['language_id', 'languageId'],
    llm_id: ['llm_id', 'llmId'],
    agent_type: ['agent_type', 'agentType'],
    pipeline_type: ['pipeline_type', 'pipelineType'],
    conversation_start_type: ['conversation_start_type', 'conversationStartType'],
    post_call_analysis: ['post_call_analysis', 'postcallanalysis', 'postCallAnalysis'],
    dynamic_variables: ['dynamic_variables', 'dynamicVariables'],
    functions: ['functions', 'tools'],
    temperature: ['temperature'],
    metadata: ['metadata'],
  };

  for (const [target, aliases] of Object.entries(simpleFields)) {
    const value = pick(...aliases);
    if (value !== undefined) body[target] = value;
  }

  body.conversation_start_type = text(body.conversation_start_type) || 'agent_defined';

  const welcome = pick('welcome_message', 'welcomeMessage', 'greeting');
  if (welcome !== undefined) {
    body.welcome_message = String(welcome).trim().slice(0, AGENT_GUARDRAILS.welcomeMessageMaxLength);
  }

  const keywords = pick('boosted_keywords', 'boostedKeywords');
  if (keywords !== undefined) {
    const sanitized = sanitizeBoostedKeywords(keywords);
    if (sanitized) body.boosted_keywords = sanitized;
  }

  const reminderInterval = pick('reminder_message_interval', 'reminderMessageInterval');
  const intervalSec =
    reminderInterval === undefined
      ? undefined
      : clampNumber(
          reminderInterval,
          AGENT_GUARDRAILS.reminderIntervalMinSec,
          AGENT_GUARDRAILS.reminderIntervalMaxSec,
          15
        );
  if (intervalSec !== undefined) body.reminder_message_interval = intervalSec;

  const silence = pick('end_call_on_silence_sec', 'endCallOnSilenceSec');
  if (silence !== undefined) {
    const floor = Math.max(
      AGENT_GUARDRAILS.silenceMinSec,
      (intervalSec ?? AGENT_GUARDRAILS.reminderIntervalMinSec) + 5
    );
    const minSec = Math.min(floor, AGENT_GUARDRAILS.silenceMaxSec);
    body.end_call_on_silence_sec = clampNumber(
      silence,
      minSec,
      AGENT_GUARDRAILS.silenceMaxSec,
      minSec
    );
  }

  const ring = pick('ring_duration_sec', 'ringDurationSec');
  if (ring !== undefined) {
    body.ring_duration_sec = clampNumber(
      ring,
      AGENT_GUARDRAILS.ringMinSec,
      AGENT_GUARDRAILS.ringMaxSec,
      20
    );
  }

  const maxDuration = pick('max_call_duration_sec', 'maxCallDurationSec');
  if (maxDuration !== undefined) {
    body.max_call_duration_sec = clampNumber(
      maxDuration,
      AGENT_GUARDRAILS.maxCallDurationMinSec,
      AGENT_GUARDRAILS.maxCallDurationMaxSec,
      600
    );
  }

  const outbound = pick('outbound_phone_numbers', 'outboundPhoneNumbers');
  if (outbound !== undefined) {
    const list = Array.isArray(outbound) ? outbound : [outbound];
    const numbers = list
      .map((entry) => {
        const candidate = objectValue(entry) || entry;
        const value = text(
          typeof candidate === 'object' ? candidate.phone_number ?? candidate.phoneNumber : candidate
        );
        if (!value) return null;
        const e164 = formatE164PhoneNumber(value);
        return e164 || null;
      })
      .filter(Boolean);
    if (numbers.length) body.outbound_phone_numbers = numbers;
  }

  for (const flag of ['listening_backchannel', 'predictive_preprocessing_enabled']) {
    if (raw[flag] === true || raw[flag] === 'true') body[flag] = true;
  }

  const isPublished = pick('is_published', 'isPublished', 'publish');
  body.is_published = isPublished === false || isPublished === 'false' ? false : true;

  if (raw.version_number !== undefined || raw.versionNumber !== undefined) {
    const version = Number(raw.version_number ?? raw.versionNumber);
    if (!Number.isInteger(version) || version < 0) {
      throw fail('The agent version number must be a non-negative whole number.', 400);
    }
    body.version_number = version;
  }

  return body;
}

async function requestDialnexa(path, apiKey, { env = process.env, method = 'GET', body, action = 'call DialNexa' } = {}) {
  const key = text(apiKey);
  if (!key) throw fail(`Enter the DialNexa API key before you ${action}.`, 400);

  const base = text(env?.DIALNEXA_API_BASE) || DIALNEXA_API_BASE;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);

  let response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw fail(`DialNexa took too long while trying to ${action}. Try again.`, 504);
    }
    throw fail(`Could not reach DialNexa to ${action}.`, 502);
  } finally {
    clearTimeout(timer);
  }

  let payload = null;
  try {
    const raw = await response.text();
    payload = raw ? JSON.parse(raw) : null;
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const message = text(
      payload?.message,
      payload?.error?.message,
      payload?.error,
      payload?.detail,
      payload?.msg
    );
    const status =
      response.status === 401
        ? 401
        : response.status === 404
          ? 404
          : response.status >= 500
            ? 502
            : response.status;
    throw fail(message || `DialNexa returned ${response.status} while trying to ${action}.`, status);
  }

  return payload;
}

/** Create a dedicated DialNexa agent with `conversation_start_type: "agent_defined"`. */
export async function createDialnexaAgent(apiKey, config = {}, { env = process.env } = {}) {
  const body = sanitizeAgentConfig({
    ...config,
    conversation_start_type: 'agent_defined',
    is_published: true,
  });
  const payload = await requestDialnexa(DIALNEXA_AGENTS_PATH, apiKey, {
    env,
    method: 'POST',
    body,
    action: 'create the DialNexa agent',
  });
  return { agent: normalizeDialnexaAgent(payload), raw: payload, sent: body };
}

/**
 * Read GET /v1/agents/{agent_id} to resolve the unpublished draft version
 * (preferred) or current published version, and any outbound phone numbers.
 */
export async function getDialnexaAgentDetails(apiKey, agentId, { env = process.env } = {}) {
  const id = text(agentId);
  if (!id) throw fail('Choose an agent before loading its details.', 400);

  const payload = await requestDialnexa(
    `${DIALNEXA_AGENTS_PATH}/${encodeURIComponent(id)}`,
    apiKey,
    { env, action: 'load the agent details' }
  );
  const record = objectValue(payload?.agent) || objectValue(payload?.data) || objectValue(payload) || {};
  return { record, raw: payload, agent: normalizeDialnexaAgent(payload) };
}

/** Resolve the version number DialNexa expects on PATCH /v1/agents/{id}. */
export function resolveAgentPatchTarget(record) {
  const data = objectValue(record) || {};
  const versions = Array.isArray(data.versions) ? data.versions.filter(objectValue) : [];
  const currentNumber = text(data.current_version_number);
  const current = objectValue(data.current_version);

  const numbered = (version) => Number(text(version?.version_number));
  const byNumber = (num) =>
    versions.find((version) => numbered(version) === num && version.is_published === false) || null;

  // Prefer the draft version matching current_version_number, then the highest
  // unpublished draft, then current_version_number, then the highest version.
  let draft = byNumber(currentNumber);
  if (!draft) {
    draft = versions
      .filter((version) => version.is_published === false)
      .sort((a, b) => numbered(b) - numbered(a))[0] || null;
  }

  const versionNumber = draft
    ? numbered(draft)
    : Number(currentNumber) ||
      numbered(current) ||
      (versions.length ? Math.max(...versions.map(numbered)) : 0);

  const outboundPhoneNumbers =
    data.outbound_phone_numbers ??
    draft?.outbound_phone_numbers ??
    current?.outbound_phone_numbers ??
    data.outboundPhoneNumbers ??
    null;

  return { versionNumber, outboundPhoneNumbers, isDraft: Boolean(draft) };
}

/**
 * GET the agent first, resolve its draft/current version and outbound numbers,
 * then PATCH with `is_published: true` so outbound calls immediately use the
 * latest prompt, greeting, voice, LLM and post-call analysis fields.
 */
export async function syncAndPublishDialnexaAgent(apiKey, agentId, config = {}, { env = process.env } = {}) {
  const id = text(agentId);
  if (!id) throw fail('Choose an agent before publishing it.', 400);

  const { record } = await getDialnexaAgentDetails(apiKey, id, { env });
  const target = resolveAgentPatchTarget(record);

  const merged = {
    ...config,
    version_number: config.version_number ?? config.versionNumber ?? target.versionNumber,
    is_published: true,
  };
  if (merged.outbound_phone_numbers === undefined && target.outboundPhoneNumbers) {
    merged.outbound_phone_numbers = target.outboundPhoneNumbers;
  }

  const body = sanitizeAgentConfig(merged);
  if (body.version_number === undefined) {
    throw fail('DialNexa did not return a version number for that agent.', 502);
  }

  const payload = await requestDialnexa(
    `${DIALNEXA_AGENTS_PATH}/${encodeURIComponent(id)}`,
    apiKey,
    { env, method: 'PATCH', body, action: 'publish the agent' }
  );

  return {
    agent: normalizeDialnexaAgent(payload) || normalizeDialnexaAgent(record),
    raw: payload,
    versionNumber: body.version_number,
    outboundPhoneNumbers: body.outbound_phone_numbers || null,
    sent: body,
  };
}

/**
 * Dispatch an outbound call via POST /v1/calls.
 * Sends `phone_number` (E.164), `agent_id`, optional `phone_number_id`,
 * `dynamic_variables` and `metadata` for webhook correlation.
 */
export async function placeDialnexaCall(apiKey, params = {}, { env = process.env } = {}) {
  const agentId = text(params.agent_id, params.agentId);
  const phoneNumber = formatE164PhoneNumber(
    params.phone_number ?? params.phoneNumber,
    params.countryISO ?? params.country_iso
  );
  const phoneNumberId = text(params.phone_number_id, params.phoneNumberId);
  const rawVersion = params.agent_version_number ?? params.agentVersionNumber;

  if (!agentId) throw fail('Select a DialNexa agent before placing a call.', 400);
  if (!phoneNumber) {
    throw fail('Enter a valid phone number in E.164 format (for example +919876543210).', 400);
  }
  if (rawVersion !== undefined && (!Number.isInteger(Number(rawVersion)) || Number(rawVersion) < 1)) {
    throw fail('Agent version number must be at least 1.', 400);
  }

  const body = {
    phone_number: phoneNumber,
    agent_id: agentId,
    ...(phoneNumberId ? { phone_number_id: phoneNumberId } : {}),
    ...(rawVersion !== undefined ? { agent_version_number: Number(rawVersion) } : {}),
    ...(objectValue(params.dynamic_variables ?? params.dynamicVariables)
      ? { dynamic_variables: params.dynamic_variables ?? params.dynamicVariables }
      : {}),
    ...(objectValue(params.metadata) ? { metadata: params.metadata } : {}),
  };

  const payload = await requestDialnexa(DIALNEXA_CALLS_PATH, apiKey, {
    env,
    method: 'POST',
    body,
    action: 'place the call',
  });

  const data = objectValue(payload?.data) || objectValue(payload) || {};
  return {
    success: true,
    callId: String(text(data.call_id, data.id, data.callId) || ''),
    phoneNumber,
    agentId,
    phoneNumberId,
    sent: body,
    message: text(data.message, typeof payload === 'string' ? payload : '') || 'Call placed successfully.',
    raw: payload,
  };
}
