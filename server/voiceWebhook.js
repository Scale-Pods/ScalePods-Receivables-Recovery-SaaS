/**
 * DialNexa webhook receiver (`POST /api/voice/webhook`).
 *
 * Security:
 *   1. HMAC-SHA256 signature via x-nexa-signature / x-dialnexa-signature
 *      (optional `sha256=` prefix), verified against DIALNEXA_WEBHOOK_SECRET
 *      using crypto.timingSafeEqual.
 *   2. Shared-secret fallback via x-webhook-secret or Authorization: Bearer.
 *
 * Handling:
 *   - Verification challenge events return 200 { success: true } immediately.
 *   - Test calls (`is_test_call` in root/payload/metadata) return 200 without
 *     mutating any domain/CRM data.
 *   - Completed calls are deduplicated, metered in `dialnexa_webhook_events`,
 *     and written to the SAME `recovery_outreach.call_N_*` columns used by the
 *     existing dashboard (call_N_date/status/sent_at/content/recording_url/
 *     note/sentiment), keeping the old data-saving flow intact.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { getCredentialsSupabaseClient } from './aiCredentials.js';

const COMPLETED_STATUS_RE = /complete|completed|done|finished|ended|success|answered|delivered/i;
const FAILED_STATUS_RE = /fail|busy|no-answer|no_answer|undeliver|error|reject|invalid|blocked|cancel/i;
const TEST_FLAG_RE = /^(true|1|yes|on)$/i;

// Small in-memory guard for local/dev runs where the idempotency table is not
// installed yet. The durable guard is `dialnexa_webhook_events` in Postgres.
const processedEvents = new Set();
const MAX_IN_MEMORY_EVENTS = 5000;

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

function getHeader(headers, name) {
  const target = String(name || '').toLowerCase();
  if (!headers) return '';
  if (typeof headers.get === 'function') {
    try {
      return String(headers.get(target) || '');
    } catch {
      return '';
    }
  }
  for (const [key, value] of Object.entries(headers)) {
    if (String(key).toLowerCase() === target) return String(value ?? '');
  }
  return '';
}

function safeEqual(a, b) {
  const left = Buffer.isBuffer(a) ? a : Buffer.from(String(a ?? ''), 'utf8');
  const right = Buffer.isBuffer(b) ? b : Buffer.from(String(b ?? ''), 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Verify the incoming request against DIALNEXA_WEBHOOK_SECRET.
 * Returns `{ ok: true, method }` or `{ ok: false, status, reason }`.
 */
export function verifyWebhookSignature(rawBody, headers, env = process.env) {
  const secret =
    envValue(env, 'DIALNEXA_WEBHOOK_SECRET') ||
    envValue(env, 'DIALNEXA_WEBHOOK_SHARED_SECRET') ||
    envValue(env, 'WEBHOOK_SECRET');
  if (!secret) {
    return { ok: false, status: 503, reason: 'DialNexa webhook secret is not configured on the server.' };
  }

  const body = typeof rawBody === 'string' ? rawBody : String(rawBody ?? '');
  const signatureHeader = text(
    getHeader(headers, 'x-nexa-signature'),
    getHeader(headers, 'x-dialnexa-signature')
  ).replace(/^sha256=/i, '');

  if (signatureHeader) {
    const digest = createHmac('sha256', secret).update(body, 'utf8').digest();
    const candidate = /^[0-9a-f]{64}$/i.test(signatureHeader)
      ? Buffer.from(signatureHeader, 'hex')
      : Buffer.from(signatureHeader, 'base64');
    if (safeEqual(digest, candidate)) return { ok: true, method: 'hmac-sha256' };
    return { ok: false, status: 401, reason: 'Invalid DialNexa webhook signature.' };
  }

  const sharedSecret = text(getHeader(headers, 'x-webhook-secret'));
  if (sharedSecret && safeEqual(sharedSecret, secret)) {
    return { ok: true, method: 'shared-secret' };
  }

  const auth = getHeader(headers, 'authorization');
  const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim() || '';
  if (bearer && safeEqual(bearer, secret)) {
    return { ok: true, method: 'bearer-secret' };
  }

  return { ok: false, status: 401, reason: 'Missing or invalid DialNexa webhook credentials.' };
}

function isTruthyFlag(value) {
  if (value === true) return true;
  if (value === false || value === null || value === undefined) return false;
  return TEST_FLAG_RE.test(String(value).trim());
}

function extractTestFlag(...sources) {
  for (const source of sources) {
    const obj = objectValue(source);
    if (!obj) continue;
    for (const key of ['is_test_call', 'isTestCall', 'test_call', 'testCall', 'is_test', 'isTest']) {
      if (isTruthyFlag(obj[key])) return true;
    }
  }
  return false;
}

function parseDuration(value) {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.trunc(value));
  const raw = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(raw)) return Math.max(0, Math.trunc(Number(raw)));
  const mmss = /^(\d+):([0-5]\d)$/.exec(raw);
  if (mmss) return Number(mmss[1]) * 60 + Number(mmss[2]);
  const seconds = raw.match(/(\d+)\s*s(?:ec)?/i);
  if (seconds) return Number(seconds[1]);
  return 0;
}

function parseJsonMaybe(value) {
  if (objectValue(value) || Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeSpeaker(raw) {
  const label = String(raw || '').toLowerCase();
  if (/customer|debtor|caller|user|contact|recipient|client/.test(label)) return 'Customer';
  if (/sia|assistant|agent|ai|bot|dialnexa/.test(label)) return 'Agent';
  return 'Agent';
}

function normalizeTranscript(raw) {
  const parsed = parseJsonMaybe(raw);
  const entries = Array.isArray(parsed)
    ? parsed
    : typeof raw === 'string' && raw.trim()
      ? raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      : [];

  const lines = [];
  for (const entry of entries) {
    if (typeof entry === 'string') {
      const match = entry.match(/^(?:\[([^\]]+)\]\s*)?([A-Za-z][A-Za-z ]{0,20}):\s*(.*)$/);
      if (match) {
        lines.push({
          time: (match[1] || '').trim(),
          speaker: normalizeSpeaker(match[2]),
          text: match[3].trim(),
        });
      } else {
        lines.push({ time: '', speaker: 'Agent', text: entry });
      }
      continue;
    }
    const obj = objectValue(entry);
    if (!obj) continue;
    const content = text(
      obj.text,
      obj.content,
      obj.message,
      obj.transcript,
      obj.utterance,
      obj.speech
    );
    if (!content) continue;
    lines.push({
      time: text(obj.time, obj.timestamp, obj.at, obj.offset),
      speaker: normalizeSpeaker(obj.speaker, obj.role, obj.from, obj.party),
      text: content,
    });
  }
  return lines;
}

/**
 * Handle both flat webhook bodies and nested `payload.call` / `payload` / `data`
 * envelopes, extracting the fields the dashboard and metering need.
 */
export function parseVoiceWebhookPayload(payload) {
  const root = objectValue(payload) || {};
  const nested =
    objectValue(root.call) ||
    objectValue(root.data?.call) ||
    objectValue(root.payload?.call) ||
    objectValue(root.payload) ||
    objectValue(root.data) ||
    objectValue(root.body) ||
    root;

  const envelope = objectValue(root.payload) || objectValue(root.data) || objectValue(root.body) || {};
  const rootMeta = objectValue(root.metadata) || {};
  const envelopeMeta = objectValue(envelope.metadata) || {};
  const nestedMeta = objectValue(nested.metadata) || objectValue(nested.custom_data) || {};
  const metadata = { ...rootMeta, ...envelopeMeta, ...nestedMeta };
  const analysis = parseJsonMaybe(
    nested.post_call_analysis ??
      nested.postcallanalysis ??
      nested.post_call_analysis_result ??
      nested.analysis ??
      root.post_call_analysis ??
      root.postcallanalysis
  );

  const transcript = normalizeTranscript(
    nested.transcript ??
      nested.transcription ??
      nested.conversation ??
      nested.messages ??
      root.transcript ??
      root.transcription
  );

  const callId = text(
    nested.call_id,
    nested.callId,
    nested.id,
    root.call_id,
    root.callId
  );
  const eventType = text(
    root.event_type,
    root.type,
    root.event,
    nested.event_type,
    nested.type,
    nested.event
  ).toLowerCase();
  const status = text(
    nested.status,
    nested.call_status,
    nested.disposition,
    root.status,
    root.call_status
  );

  return {
    eventType,
    eventId: text(root.event_id, root.id, nested.event_id) || callId,
    callId,
    durationSec: parseDuration(
      nested.duration ?? nested.duration_sec ?? nested.call_duration ?? root.duration
    ),
    status,
    transcript,
    transcriptText: transcript
      .map((line) => `[${line.time}] ${line.speaker}: ${line.text}`)
      .join('\n'),
    postCallAnalysis: analysis,
    recordingUrl: text(
      nested.recording_url,
      nested.recordingUrl,
      nested.recording,
      nested.audio_url,
      nested.audioUrl,
      root.recording_url,
      root.recordingUrl
    ),
    notes: text(
      nested.notes,
      nested.note,
      nested.summary,
      root.notes,
      root.note,
      analysis?.summary,
      analysis?.notes
    ),
    sentiment: text(
      analysis?.sentiment,
      nested.sentiment,
      root.sentiment
    ),
    promisedDate: text(
      analysis?.promised_date,
      analysis?.promisedDate,
      analysis?.payment_promise_date
    ),
    metadata,
    isTestCall: extractTestFlag(root, nested, rootMeta, nestedMeta, root.payload, root.data),
    raw: root,
  };
}

/** Format a parsed webhook into the report layout `parseCallReport` reads. */
export function formatCallReport(parsed) {
  const sections = [
    `Status: ${parsed.status || 'completed'}`,
    `Summary: ${parsed.notes || 'AI voice call completed.'}`,
  ];
  if (parsed.recordingUrl) sections.push(`Recording: ${parsed.recordingUrl}`);
  if (parsed.promisedDate) sections.push(`Promised date: ${parsed.promisedDate}`);
  if (parsed.durationSec) sections.push(`Duration: ${parsed.durationSec}s`);
  if (parsed.postCallAnalysis) {
    sections.push(`Post-call analysis: ${JSON.stringify(parsed.postCallAnalysis)}`);
  }
  if (parsed.transcriptText) {
    sections.push(`Transcript:\n${parsed.transcriptText}`);
  }
  return sections.join('\n');
}

function isCompletedCall(parsed) {
  if (FAILED_STATUS_RE.test(parsed.status)) return false;
  return COMPLETED_STATUS_RE.test(parsed.status) || parsed.durationSec > 0 || !parsed.status;
}

function resolveEntityId(metadata) {
  const raw = text(
    metadata.entity_id,
    metadata.entityId,
    metadata.recovery_outreach_id,
    metadata.outreach_id,
    metadata.invoice_id,
    metadata.invoiceId,
    metadata.row_id,
    metadata.rowId,
    metadata.contact_id,
    metadata.contactId
  );
  return /^\d+$/.test(raw) ? Number(raw) : '';
}

/**
 * Write the call result into the existing `recovery_outreach.call_N_*` slot.
 * Returns `{ saved: false, reason }` when no matching entity row exists.
 */
export async function saveCallResultToEntity(env, parsed, { now = new Date() } = {}) {
  const entityId = resolveEntityId(parsed.metadata);
  if (!entityId) return { saved: false, reason: 'No entity id in webhook metadata.' };

  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) return { saved: false, reason: 'Cloud database is not configured.' };

  const ownerUid = text(parsed.metadata.customer_uid, parsed.metadata.uid, parsed.metadata.account_id);
  const ownerEmail = text(parsed.metadata.customer_email, parsed.metadata.email).toLowerCase();
  // Always scope by tenant, so one workspace can never write call results onto
  // another workspace's invoice row even if it guesses a recovery_outreach id.
  if (!ownerUid && !ownerEmail) {
    return { saved: false, reason: 'No tenant identity in webhook metadata.' };
  }
  const attempts = [];
  if (ownerUid) {
    attempts.push(supabase.from('recovery_outreach').select('*').eq('id', entityId).eq('customer_uid', ownerUid));
  }
  if (ownerEmail) {
    const escaped = ownerEmail.replace(/[%_]/g, '\\$&');
    attempts.push(
      supabase.from('recovery_outreach').select('*').eq('id', entityId).ilike('customer_email', `%${escaped}%`)
    );
  }

  let row = null;
  for (const attempt of attempts) {
    const { data, error } = await attempt.limit(1);
    if (!error && Array.isArray(data) && data.length) {
      row = data[0];
      break;
    }
  }
  if (!row) {
    return { saved: false, reason: 'No matching recovery_outreach row for this tenant.' };
  }
  const preferredSlot = Number(parsed.metadata.call_step, parsed.metadata.step);
  let slot = -1;
  if (Number.isInteger(preferredSlot) && preferredSlot >= 1 && preferredSlot <= 10) {
    const key = `call_${preferredSlot}_content`;
    if (!text(row[key]) && !text(row[`call_${preferredSlot}_sent_at`])) slot = preferredSlot;
  }
  if (slot < 0) {
    for (let i = 1; i <= 10; i += 1) {
      if (!text(row[`call_${i}_content`]) && !text(row[`call_${i}_sent_at`])) {
        slot = i;
        break;
      }
    }
  }
  if (slot < 0) slot = 10;

  const patch = {
    [`call_${slot}_date`]: now.toISOString().slice(0, 10),
    [`call_${slot}_sent_at`]: now.toISOString(),
    [`call_${slot}_status`]: parsed.status || 'completed',
    [`call_${slot}_content`]: formatCallReport(parsed),
  };
  if (parsed.recordingUrl) patch[`call_${slot}_recording_url`] = parsed.recordingUrl;
  if (parsed.notes) patch[`call_${slot}_note`] = parsed.notes.slice(0, 4000);
  if (parsed.sentiment) patch[`call_${slot}_sentiment`] = parsed.sentiment.slice(0, 100);

  // Optional additive entity mapping columns (installed by the DialNexa migration).
  // Updates are attempted separately so older databases stay on the old schema.
  const mapping = {};
  if (text(parsed.metadata.agent_id, parsed.metadata.dialnexa_agent_id)) {
    mapping.dialnexa_agent_id = text(parsed.metadata.agent_id, parsed.metadata.dialnexa_agent_id);
  }
  if (text(parsed.metadata.agent_version, parsed.metadata.dialnexa_agent_version)) {
    mapping.dialnexa_agent_version = Number(parsed.metadata.agent_version ?? parsed.metadata.dialnexa_agent_version);
  }
  if (text(parsed.metadata.phone_number_id)) {
    mapping.phone_number_id = text(parsed.metadata.phone_number_id);
  }

  const { error: updateError } = await supabase.from('recovery_outreach').update(patch).eq('id', entityId);
  if (updateError) return { saved: false, reason: updateError.message };

  if (Object.keys(mapping).length) {
    const { error: mapError } = await supabase.from('recovery_outreach').update(mapping).eq('id', entityId);
    if (mapError) console.warn('voice-webhook: entity mapping columns not available:', mapError.message);
  }

  return { saved: true, slot, entityId };
}

async function claimEventIdempotency(env, eventId, parsed, { now = new Date() } = {}) {
  if (!eventId) return { duplicate: false, metered: false };
  const fingerprint = `${eventId}:${parsed.callId || ''}`;
  if (processedEvents.has(fingerprint)) return { duplicate: true, metered: false };

  const supabase = getCredentialsSupabaseClient(env);
  if (supabase) {
    const { data, error } = await supabase
      .from('dialnexa_webhook_events')
      .insert({
        event_id: eventId,
        call_id: parsed.callId || '',
        account_id: text(parsed.metadata.customer_uid, parsed.metadata.uid, parsed.metadata.account_id) || null,
        entity_id: resolveEntityId(parsed.metadata) || null,
        status: parsed.status || 'unknown',
        duration_sec: parsed.durationSec,
        is_test_call: Boolean(parsed.isTestCall),
        received_at: now.toISOString(),
      })
      .select('event_id')
      .maybeSingle();

    if (error) {
      // Duplicate key => already processed. Missing table/column => degrade to
      // the in-memory guard so the webhook still works on older installs.
      if (/duplicate|unique|already exists/i.test(error.message || '')) {
        processedEvents.add(fingerprint);
        return { duplicate: true, metered: false };
      }
      console.warn('voice-webhook: idempotency table unavailable:', error.message);
    } else if (!data) {
      processedEvents.add(fingerprint);
      return { duplicate: true, metered: false };
    }
  }

  processedEvents.add(fingerprint);
  if (processedEvents.size > MAX_IN_MEMORY_EVENTS) {
    processedEvents.delete(processedEvents.values().next().value);
  }
  return { duplicate: false, metered: isCompletedCall(parsed) };
}

/** Optional status lookup for a previously received webhook event. */
export async function lookupVoiceWebhookEvent(env, callId) {
  const id = text(callId);
  if (!id) return null;
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) return null;
  const { data, error } = await supabase
    .from('dialnexa_webhook_events')
    .select('*')
    .eq('call_id', id)
    .limit(1);
  if (error || !Array.isArray(data) || !data.length) return null;
  return data[0];
}

/**
 * Full webhook pipeline: verify -> parse -> challenge/test guards ->
 * idempotency/metering -> save to existing outreach columns.
 */
export async function processVoiceWebhook(rawBody, headers, env = process.env, { now = new Date() } = {}) {
  const verification = verifyWebhookSignature(rawBody, headers, env);
  if (!verification.ok) {
    return { status: verification.status, body: { success: false, error: verification.reason } };
  }

  let payload;
  try {
    payload = typeof rawBody === 'string' ? JSON.parse(rawBody || '{}') : objectValue(rawBody) || {};
  } catch {
    return { status: 400, body: { success: false, error: 'Invalid JSON body.' } };
  }

  const parsed = parseVoiceWebhookPayload(payload);

  if (parsed.eventType === 'verification') {
    return { status: 200, body: { success: true } };
  }

  // Test calls never mutate production contact/CRM records.
  if (parsed.isTestCall) {
    return { status: 200, body: { success: true, testCall: true } };
  }

  const eventId = parsed.eventId || (parsed.callId ? `call:${parsed.callId}` : createHash('sha256').update(rawBody || '').digest('hex'));
  const claim = await claimEventIdempotency(env, eventId, parsed, { now });
  if (claim.duplicate) {
    return { status: 200, body: { success: true, duplicate: true } };
  }

  const saved = claim.metered
    ? await saveCallResultToEntity(env, parsed, { now })
    : { saved: false, reason: 'Call not completed.' };

  return {
    status: 200,
    body: {
      success: true,
      callId: parsed.callId,
      status: parsed.status,
      duration: parsed.durationSec,
      metered: claim.metered,
      entityUpdated: saved.saved,
      slot: saved.slot,
      ...(saved.saved ? {} : saved.reason ? { note: saved.reason } : {}),
    },
  };
}
