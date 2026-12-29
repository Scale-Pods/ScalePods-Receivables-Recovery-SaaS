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
import {
  DEFAULT_AGENT_SYSTEM_PROMPT,
  DEFAULT_AGENT_WELCOME_MESSAGE,
  applyAgentIdentityToPrompt,
  resolveAgentName,
} from '../src/lib/agentIdentity.mjs';
import {
  DIALNEXA_API_BASE,
  resolveCompatibleDialnexaVoice,
  resolveSavedCallKey,
} from './dialnexaVoices.js';
import { normalizeDialnexaAgent } from './dialnexaAgents.js';

export const DIALNEXA_AGENTS_PATH = '/v1/agents';
export const DIALNEXA_CALLS_PATH = '/v1/calls';
export const DIALNEXA_PHONE_NUMBERS_PATH = '/v1/organization-phone-numbers';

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
    version_title: ['version_title', 'versionTitle'],
    description: ['description', 'summary'],
    system_prompt_text: ['system_prompt_text', 'system_prompt', 'systemPrompt'],
    prompt_text: ['prompt_text', 'promptText'],
    voice_id: ['voice_id', 'voiceId'],
    language_id: ['language_id', 'languageId'],
    llm_id: ['llm_id', 'llmId'],
    transcriber_id: ['transcriber_id', 'transcriberId'],
    timezone: ['timezone'],
    agent_type: ['agent_type', 'agentType'],
    pipeline_type: ['pipeline_type', 'pipelineType'],
    conversation_start_type: ['conversation_start_type', 'conversationStartType'],
    post_call_analysis: ['post_call_analysis', 'postcallanalysis', 'postCallAnalysis'],
    dynamic_variables: ['dynamic_variables', 'dynamicVariables'],
    default_dynamic_variables: ['default_dynamic_variables', 'defaultDynamicVariables'],
    voicemail_detection: ['voicemail_detection', 'voicemailDetection'],
    hangup_on_voicemail: ['hangup_on_voicemail', 'hangupOnVoicemail'],
    answering_machine_handling_enabled: [
      'answering_machine_handling_enabled',
      'answeringMachineHandlingEnabled',
    ],
    llm_temperature: ['llm_temperature', 'llmTemperature'],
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
 * Assign a DialNexa phone number to an agent.
 * Mirrors the n8n flow: POST /v1/agents/{agent_id}/phone-numbers
 * { phone_number_id, direction: "outbound", move: true }.
 */
export async function assignDialnexaAgentPhoneNumber(
  apiKey,
  agentId,
  { phoneNumberId, direction = 'outbound', move = true } = {},
  { env = process.env } = {}
) {
  const id = text(agentId);
  const numberId = text(phoneNumberId);
  if (!id) throw fail('Choose an agent before assigning a phone number.', 400);
  if (!numberId) throw fail('A DialNexa phone number id is required.', 400);

  const body = {
    phone_number_id: numberId,
    direction: text(direction) || 'outbound',
    move: Boolean(move),
  };

  return requestDialnexa(`${DIALNEXA_AGENTS_PATH}/${encodeURIComponent(id)}/phone-numbers`, apiKey, {
    env,
    method: 'POST',
    body,
    action: 'assign the phone number to the agent',
  });
}

/**
 * Enable shared outbound on a DialNexa phone number so multiple agents can use it.
 * DialNexa internal action: update_phone_number_shared_outbound -> { enabled: true }.
 * The public endpoint is not exposed in n8n; we try common REST shapes and keep
 * the call non-fatal for callers that treat it as best-effort.
 */
export async function enableDialnexaSharedOutbound(apiKey, phoneNumberId, { env = process.env } = {}) {
  const id = text(phoneNumberId);
  if (!id) throw fail('A phone number id is required to enable shared outbound.', 400);

  const attempts = [
    {
      path: `${DIALNEXA_PHONE_NUMBERS_PATH}/${encodeURIComponent(id)}/shared-outbound`,
      method: 'PATCH',
      body: { enabled: true },
    },
    {
      path: `${DIALNEXA_PHONE_NUMBERS_PATH}/${encodeURIComponent(id)}`,
      method: 'PATCH',
      body: { shared_outbound_enabled: true, shared_outbound: { enabled: true } },
    },
  ];

  let lastError;
  for (const attempt of attempts) {
    try {
      return await requestDialnexa(attempt.path, apiKey, {
        env,
        method: attempt.method,
        body: attempt.body,
        action: 'enable shared outbound on the phone number',
      });
    } catch (error) {
      lastError = error;
      // Try next shape only when the endpoint shape is unknown.
      if (error?.status && ![404, 405, 422].includes(error.status)) throw error;
    }
  }

  throw lastError || fail('Could not enable shared outbound on the phone number.', 502);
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

function digits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

function last10(value) {
  return digits(value).slice(-10);
}

function resolveDialnexaPhoneNumberMatch(phones, callingNumber) {
  const target = last10(callingNumber);
  if (!target) return null;
  const list = Array.isArray(phones) ? phones : [];
  const matches = list.filter((p) => last10(p?.phone_number ?? p?.phoneNumber ?? p?.number) === target);
  if (!matches.length) return null;
  const preferred = matches.find((p) => digits(p?.phone_number ?? p?.phoneNumber ?? p?.number).length === 12) || matches[0];
  const cc = digits(preferred?.country_iso ?? preferred?.countryIso ?? preferred?.country_code ?? '');
  const national = last10(preferred?.phone_number ?? preferred?.phoneNumber ?? preferred?.number);
  const raw = digits(preferred?.phone_number ?? preferred?.phoneNumber ?? preferred?.number);
  const callerId = raw.length === 12 ? raw : (cc ? `${cc}${national}` : national);
  return {
    phone_number_id: String(preferred?.id ?? preferred?.phone_number_id ?? '').trim(),
    caller_id: callerId,
    current_outbound_agent_id: preferred?.outbound_agent_id ?? preferred?.outboundAgentId ?? null,
    matching_records: matches.length,
  };
}

export async function listDialnexaOrganizationPhoneNumbers(apiKey, { env = process.env, page = 1, limit = 20 } = {}) {
  const query = new URLSearchParams({
    page: String(page),
    limit: String(limit),
    sortBy: 'id',
    sortOrder: 'ASC',
  });
  const payload = await requestDialnexa(`${DIALNEXA_PHONE_NUMBERS_PATH}?${query.toString()}`, apiKey, {
    env,
    method: 'GET',
    action: 'load DialNexa phone numbers',
  });
  const items = Array.isArray(payload?.data?.items)
    ? payload.data.items
    : Array.isArray(payload?.items)
      ? payload.items
      : Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload)
          ? payload
          : [];
  return { items, raw: payload };
}

export async function registerDialnexaUserWebhook(
  apiKey,
  { url, events = ['call.completed'], isActive = true, secret } = {},
  { env = process.env } = {}
) {
  const webhookUrl = text(url) || text(env?.DIALNEXA_WEBHOOK_CALLBACK_URL);
  if (!webhookUrl) throw fail('A webhook callback URL is required to register the DialNexa webhook.', 400);
  const body = {
    url: webhookUrl,
    events: Array.isArray(events) && events.length ? events : ['call.completed'],
    is_active: Boolean(isActive),
    ...(text(secret) ? { secret: text(secret) } : {}),
  };
  return requestDialnexa('/v1/user-webhooks', apiKey, {
    env,
    method: 'POST',
    body,
    action: 'register the DialNexa webhook',
  });
}

function buildReceivablesAgentConfig({
  title,
  promptText,
  voiceId,
  systemPromptText,
  welcomeMessage,
  agentName,
  defaultDynamicVariables,
  languageId,
  llmId,
  transcriberId,
  timezone,
}) {
  const personaName = resolveAgentName(agentName);
  const mainPrompt = applyAgentIdentityToPrompt(
    text(promptText) || 'Call the buyer courteously about the open invoice.',
    { name: personaName }
  );
  // For Single_Prompt_Agent keep system_prompt_text and prompt_text on the full
  // persona script so the chosen identity is used everywhere (mirrors save-sync).
  const systemPrompt = text(promptText)
    ? mainPrompt
    : applyAgentIdentityToPrompt(text(systemPromptText) || DEFAULT_AGENT_SYSTEM_PROMPT, {
        name: personaName,
      });
  const welcome = applyAgentIdentityToPrompt(
    text(welcomeMessage) || DEFAULT_AGENT_WELCOME_MESSAGE,
    { name: personaName }
  ).slice(0, AGENT_GUARDRAILS.welcomeMessageMaxLength);
  return {
    title,
    version_title: 'Version 0',
    agent_type: 'Single_Prompt_Agent',
    pipeline_type: 'Cascaded',
    timezone: text(timezone) || 'Asia/Kolkata',
    language_id: text(languageId) || 'lang_mfgsys4f62f0vb',
    voice_id: text(voiceId),
    llm_id: text(llmId) || 'llm_meqtu4wm4xh2c6',
    transcriber_id: text(transcriberId) || 'trs_tr0soniox001xx',
    system_prompt_text: systemPrompt,
    welcome_message: welcome,
    prompt_text: mainPrompt,
    default_dynamic_variables: defaultDynamicVariables && typeof defaultDynamicVariables === 'object' ? defaultDynamicVariables : {},
    voicemail_detection: true,
    hangup_on_voicemail: true,
    answering_machine_handling_enabled: true,
    end_call_on_silence_sec: 15,
    max_call_duration_sec: 900,
    llm_temperature: 0.4,
    post_call_analysis: [
      { field_name: 'payment_date', field_type: 'TEXT', field_description: 'The date on which the customer promised or expected to make the payment' },
      { field_name: 'payment_commitment_status', field_type: 'TEXT', field_description: 'Whether the customer committed to a payment date, refused, was unsure, or asked for a callback' },
      { field_name: 'payment_summary', field_type: 'TEXT', field_description: 'Short summary of what the customer said about the payment' },
    ],
  };
}

/**
 * Provision receivables FollowUp + Reminder agents (mirrors the n8n flow).
 * - creates two agents, patches/publishes them
 * - enables shared outbound on the phone number and assigns it to each agent
 * - registers a call.completed webhook
 * Returns agent IDs and per-step warnings; does not store plaintext keys.
 */
export async function provisionDialnexaReceivablesAgents(apiKey, params = {}, { env = process.env } = {}) {
  const key = text(apiKey);
  if (!key) throw fail('Enter the DialNexa API key before provisioning agents.', 400);
  const warnings = [];

  let followupVoiceId = text(
    params.followupVoiceId,
    params.followup_voice_id,
    params.followupVoice?.id,
    params.voiceId,
    params.voice_id
  );
  let reminderVoiceId = text(
    params.reminderVoiceId,
    params.reminder_voice_id,
    params.reminderVoice?.id,
    params.voiceId,
    params.voice_id
  );
  if (!followupVoiceId || !reminderVoiceId) {
    throw fail('Select a DialNexa voice for both the FollowUp and Reminder agents before provisioning agents.', 400);
  }

  // Only standard voices work on Cascaded agents; replace speech-to-speech
  // voice IDs with a compatible standard voice per agent if needed.
  let resolvedFollowupVoice = null;
  let resolvedReminderVoice = null;
  let voiceCatalogue;
  const resolveAgentVoice = async (voiceId, label, voiceName, onResolved) => {
    try {
      const match = await resolveCompatibleDialnexaVoice(key, voiceId, {
        env,
        ...(voiceCatalogue ? { voices: voiceCatalogue } : {}),
      });
      if (!voiceCatalogue && Array.isArray(match.voices)) voiceCatalogue = match.voices;
      if (match.voice) {
        onResolved(match.voice.id, match.voice);
        if (match.replaced) {
          warnings.push(
            `${voiceName || `${label} voice`} is a speech-to-speech voice not supported on Cascaded agents; using ${match.voice.name} (${match.voice.provider}) for the ${label} agent instead.`
          );
        }
      } else {
        onResolved(voiceId, null);
      }
    } catch (error) {
      warnings.push(`Could not verify ${label} voice compatibility: ${error.message}`);
      onResolved(voiceId, null);
    }
  };

  await resolveAgentVoice(
    followupVoiceId,
    'FollowUp',
    params.followupVoiceName || (followupVoiceId === reminderVoiceId ? params.voiceName : ''),
    (id, voice) => {
      followupVoiceId = id;
      resolvedFollowupVoice = voice;
    }
  );
  await resolveAgentVoice(
    reminderVoiceId,
    'Reminder',
    params.reminderVoiceName,
    (id, voice) => {
      reminderVoiceId = id;
      resolvedReminderVoice = voice;
    }
  );

  const callingNumber = text(params.callingNumber, params.phoneNumber, params.phone_number);
  const phoneNumberIdInput = text(params.phoneNumberId, params.phone_number_id);
  const followupPrompt = text(params.followupPrompt, params.call_followupprompt, params.prompt_text);
  const reminderPrompt = text(params.reminderPrompt, params.call_reminderprompt, params.prompt_text);
  const followupAgentName = resolveAgentName(
    text(
      params.followupAgentName,
      params.followup_agent_name,
      params.agentNames?.followup,
      params.followupName
    )
  );
  const reminderAgentName = resolveAgentName(
    text(
      params.reminderAgentName,
      params.reminder_agent_name,
      params.agentNames?.reminder,
      params.reminderName
    )
  );
  const systemPromptText = text(params.systemPromptText, params.system_prompt_text);
  const welcomeMessage = text(params.welcomeMessage, params.welcome_message);
  const languageId = text(params.languageId, params.language_id);
  const llmId = text(params.llmId, params.llm_id);
  const transcriberId = text(params.transcriberId, params.transcriber_id);
  const timezone = text(params.timezone);
  const webhookUrl = text(params.webhookUrl, params.webhook_url) || text(env?.DIALNEXA_WEBHOOK_CALLBACK_URL);
  const webhookSecret = text(params.webhookSecret, params.webhook_secret) || text(env?.DIALNEXA_WEBHOOK_SECRET);

  const defaultDynamicVariables = (params.defaultDynamicVariables && typeof params.defaultDynamicVariables === 'object')
    ? params.defaultDynamicVariables
    : { company: text(params.company) || 'ScalePods', party_name: '{{party_name}}', invoice_number: '{{invoice_number}}', billed_balance: '{{billed_balance}}', billed_currency: '{{billed_currency}}', due_date: '{{due_date}}' };

  let phoneNumberId = phoneNumberIdInput;
  let callerId = callingNumber;

  if (!phoneNumberId && callingNumber) {
    try {
      const owned = await listDialnexaOrganizationPhoneNumbers(key, { env });
      const match = resolveDialnexaPhoneNumberMatch(owned.items, callingNumber);
      if (match?.phone_number_id) {
        phoneNumberId = match.phone_number_id;
        callerId = match.caller_id || callerId;
      } else {
        warnings.push(`No DialNexa phone number matched ${callingNumber}.`);
      }
    } catch (error) {
      warnings.push(`Could not look up phone number: ${error.message}`);
    }
  }

  if (phoneNumberId) {
    try {
      await enableDialnexaSharedOutbound(key, phoneNumberId, { env });
    } catch (error) {
      warnings.push(`Shared outbound not enabled (${phoneNumberId}): ${error.message}`);
    }
  }

  const defs = [
    {
      kind: 'followup',
      title: 'Receivables FollowUp Agent',
      promptText: followupPrompt,
      agentName: followupAgentName,
      welcomeMessage: text(params.followupWelcomeMessage, params.followup_welcome_message, welcomeMessage),
    },
    {
      kind: 'reminder',
      title: 'Receivables Reminder Agent',
      promptText: reminderPrompt,
      agentName: reminderAgentName,
      welcomeMessage: text(params.reminderWelcomeMessage, params.reminder_welcome_message, welcomeMessage),
    },
  ];

  // Fallback ONLY for these two exact agent titles (created by our flow /
  // the old n8n flow). Never touch or infer ownership from other agents.
  const ownedTitles = new Set(defs.map((entry) => entry.title.toLowerCase()));
  let existingAgents = [];
  try {
    const listPayload = await requestDialnexa(DIALNEXA_AGENTS_PATH, key, {
      env,
      method: 'GET',
      action: 'load existing agents',
    });
    const rows = Array.isArray(listPayload)
      ? listPayload
      : Array.isArray(listPayload?.agents)
        ? listPayload.agents
        : Array.isArray(listPayload?.data)
          ? listPayload.data
          : Array.isArray(listPayload?.data?.items)
            ? listPayload.data.items
            : [];
    existingAgents = rows
      .map((row) => ({
        id: String(row?.id ?? row?.agent_id ?? '').trim(),
        title: String(
          row?.title ??
            row?.name ??
            row?.current_version?.title ??
            row?.versions?.[0]?.title ??
            ''
        ).trim(),
      }))
      .filter((entry) => entry.id && ownedTitles.has(entry.title.toLowerCase()));
  } catch (error) {
    warnings.push(`Could not check existing agents: ${error.message}`);
  }

  const agents = {};
  for (const def of defs) {
    const agentVoiceId = def.kind === 'reminder' ? reminderVoiceId : followupVoiceId;
    const config = buildReceivablesAgentConfig({
      title: def.title,
      promptText: def.promptText,
      voiceId: agentVoiceId,
      systemPromptText,
      welcomeMessage: def.welcomeMessage,
      agentName: def.agentName,
      defaultDynamicVariables,
      languageId,
      llmId,
      transcriberId,
      timezone,
    });

    const existing = existingAgents.find((entry) => entry.title.toLowerCase() === def.title.toLowerCase());
    let agentId = existing?.id || '';
    if (!agentId) {
      // Match the n8n flow's POST /v1/agents body exactly (no extra
      // conversation_start_type / is_published fields on create).
      const created = await requestDialnexa(DIALNEXA_AGENTS_PATH, key, {
        env,
        method: 'POST',
        body: config,
        action: `create ${def.title}`,
      });
      agentId = text(created?.data?.id, created?.agent?.id, created?.id);
    }
    if (!agentId) throw fail(`DialNexa did not return an id for ${def.title}.`, 502);

    // Mirror n8n: PATCH (version 0) then PATCH publish.
    try {
      await requestDialnexa(`${DIALNEXA_AGENTS_PATH}/${encodeURIComponent(agentId)}`, key, {
        env,
        method: 'PATCH',
        body: {
          version_number: 0,
          voice_id: config.voice_id,
          system_prompt_text: config.system_prompt_text,
          welcome_message: config.welcome_message,
          prompt_text: config.prompt_text,
        },
        action: `update ${def.title}`,
      });
    } catch (error) {
      warnings.push(`${def.title} update step failed: ${error.message}`);
    }

    try {
      await requestDialnexa(`${DIALNEXA_AGENTS_PATH}/${encodeURIComponent(agentId)}`, key, {
        env,
        method: 'PATCH',
        body: {
          version_number: 0,
          voice_id: config.voice_id,
          system_prompt_text: config.system_prompt_text,
          welcome_message: config.welcome_message,
          prompt_text: config.prompt_text,
          default_dynamic_variables: defaultDynamicVariables,
          is_published: true,
        },
        action: `publish ${def.title}`,
      });
    } catch (error) {
      // Fallback to our robust publish path.
      try {
        await syncAndPublishDialnexaAgent(key, agentId, { ...config, is_published: true }, { env });
      } catch (inner) {
        warnings.push(`${def.title} publish failed: ${inner.message || error.message}`);
      }
    }

    if (phoneNumberId) {
      try {
        await assignDialnexaAgentPhoneNumber(key, agentId, { phoneNumberId, direction: 'outbound', move: true }, { env });
      } catch (error) {
        warnings.push(`${def.title} phone assignment failed: ${error.message}`);
      }
    }

    if (webhookUrl) {
      try {
        await registerDialnexaUserWebhook(key, { url: webhookUrl, events: ['call.completed'], isActive: true, secret: webhookSecret }, { env });
      } catch (error) {
        warnings.push(`${def.title} webhook registration failed: ${error.message}`);
      }
    }

    agents[def.kind] = { id: agentId, title: def.title };
  }

  return {
    success: true,
    followupAgentId: agents.followup?.id || '',
    reminderAgentId: agents.reminder?.id || '',
    phoneNumberId: phoneNumberId || '',
    callerId: callerId || '',
    voiceId: followupVoiceId || reminderVoiceId,
    resolvedVoice: resolvedFollowupVoice || resolvedReminderVoice,
    followupVoiceId,
    reminderVoiceId,
    resolvedFollowupVoice,
    resolvedReminderVoice,
    followupAgentName,
    reminderAgentName,
    agentNames: { followup: followupAgentName, reminder: reminderAgentName },
    agents,
    warnings,
  };
}
