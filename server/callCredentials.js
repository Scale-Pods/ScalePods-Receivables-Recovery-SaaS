/**
 * Per-account DialNexa call credentials.
 *
 * The call channel needs the DialNexa API key, the outbound number, the voice
 * selected during setup and the DialNexa agent that voice belongs to. The key
 * is encrypted with the same AES-256-GCM helper as AI keys and stored in
 * `Credentials.call_key`; the chosen voice is stored as JSON in
 * `Credentials.call_voice`; the selected agent id is stored in
 * `Credentials."Call_AgentId"`. The selected number is persisted in
 * `Credentials."Call_PhNo"` and forwarded to the webhook.
 *
 * Nothing is forwarded to n8n while the user is fetching or auditioning
 * voices. The n8n webhook is notified only for a new setup (no saved key/voice,
 * or a key change) so the calling workflow can be provisioned once. Later
 * voice/number/agent updates are persisted here and pushed to DialNexa through
 * the agent PATCH endpoint, without re-notifying the webhook.
 */

import {
  decryptAiKey,
  encryptAiKey,
  findCredentialRow,
  getCredentialsSupabaseClient,
  maskAiKey,
} from './aiCredentials.js';
import { normalizeDialnexaVoice } from './dialnexaVoices.js';
import {
  parseCallPhoneNumbers,
  preferCallPhoneNumber,
} from './dialnexaPhoneNumbers.js';
import { provisionDialnexaReceivablesAgents, syncAndPublishDialnexaAgent } from './dialnexaClient.js';
import {
  DEFAULT_AGENT_NAME,
  applyAgentIdentityToPrompt,
  buildAgentWelcomeMessage,
  sanitizeAgentName,
} from '../src/lib/agentIdentity.mjs';

// Optional legacy n8n webhook. Agent provisioning is handled in-code; only call
// this when explicitly configured.
export const DEFAULT_CALL_WEBHOOK_URL = '';

function envValue(env, key) {
  return env?.[key] || process.env[key] || '';
}

function text(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim();
    }
  }
  return '';
}

function schemaErrorMessage(message, fallback) {
  const raw = message || fallback;
  if (
    /call_voice/i.test(raw) &&
    /(does not exist|schema cache|Could not find|column)/i.test(raw)
  ) {
    return 'The Credentials.call_voice column is missing. Run the database schema migration, then retry.';
  }
  if (
    /Call_PhNo/i.test(raw) &&
    /(does not exist|schema cache|Could not find|column)/i.test(raw)
  ) {
    return 'The Credentials."Call_PhNo" column is missing. Run the database schema migration, then retry.';
  }
  if (
    /call_agent_reminder|call_agent_followup|Call_AgentId/i.test(raw) &&
    /(does not exist|schema cache|Could not find|column)/i.test(raw)
  ) {
    return 'The call agent columns are missing (call_agent_reminder/call_agent_followup). Run the database schema migration, then retry.';
  }
  if (
    /call_reminderprompt|call_followupprompt|call_reminder_prompt|call_followup_prompt/i.test(raw) &&
    /(does not exist|schema cache|Could not find|column)/i.test(raw)
  ) {
    return 'The call prompt columns are missing. Run the database schema migration (call_reminderprompt/call_followupprompt), then retry.';
  }
  return raw;
}

const MAX_CALL_PROMPT_LENGTH = 12000;

function normalizeCallPrompt(value) {
  if (value === undefined || value === null) return undefined;
  const prompt = String(value).trim();
  if (!prompt) return '';
  if (prompt.length > MAX_CALL_PROMPT_LENGTH) {
    throw new Error(`Call prompts must be ${MAX_CALL_PROMPT_LENGTH} characters or fewer.`);
  }
  return prompt;
}

function buildIdentifiedPrompt(base, name, previousName) {
  const raw = base
    ? applyAgentIdentityToPrompt(base, {
        name,
        previousNames: [previousName, DEFAULT_AGENT_NAME],
      })
    : '';
  if (!raw) return '';
  return normalizeCallPrompt(raw) || '';
}

/** Validate and normalize the voice chosen during setup. */
export function normalizeCallVoice(value) {
  const voice = normalizeDialnexaVoice(value);
  if (!voice) {
    throw new Error('Select a DialNexa voice before finalizing Voice Calls.');
  }
  return voice;
}

/** Read a stored `call_voice` JSONB value (object or JSON string). */
export function parseStoredCallVoice(value) {
  let raw = value;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return normalizeDialnexaVoice(raw);
}

/**
 * Serialize the per-agent voices into the single `Credentials.call_voice` JSONB
 * column (no schema changes). Top-level fields mirror the FollowUp (or Reminder)
 * voice so legacy readers of `parseStoredCallVoice` still get a valid voice.
 */
export function serializeCallVoices({ followup, reminder, agentNames, followupName, reminderName } = {}) {
  const followupVoice = followup ? normalizeDialnexaVoice(followup) : null;
  const reminderVoice = reminder ? normalizeDialnexaVoice(reminder) : null;
  const primary = followupVoice || reminderVoice;
  if (!primary) return null;
  const namesInput = agentNames && typeof agentNames === 'object' ? agentNames : {};
  const resolvedFollowupName = sanitizeAgentName(
    namesInput.followup !== undefined ? namesInput.followup : followupName
  );
  const resolvedReminderName = sanitizeAgentName(
    namesInput.reminder !== undefined ? namesInput.reminder : reminderName
  );
  return {
    ...primary,
    followup: followupVoice,
    reminder: reminderVoice,
    ...(resolvedFollowupName || resolvedReminderName
      ? {
          agentNames: {
            followup: resolvedFollowupName,
            reminder: resolvedReminderName,
          },
        }
      : {}),
  };
}

/** Read stored per-agent persona names from `Credentials.call_voice`. */
export function parseStoredCallAgentNames(value) {
  let raw = value;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { followup: '', reminder: '' };
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { followup: '', reminder: '' };
  }
  const names = raw.agentNames && typeof raw.agentNames === 'object' ? raw.agentNames : {};
  return {
    followup: sanitizeAgentName(
      names.followup ?? raw.followupName ?? raw.followup_agent_name
    ),
    reminder: sanitizeAgentName(
      names.reminder ?? raw.reminderName ?? raw.reminder_agent_name
    ),
  };
}

/**
 * Read per-agent voices from `Credentials.call_voice`. Legacy rows that stored a
 * single voice object hydrate both agents with that voice so nothing breaks.
 */
export function parseStoredCallVoices(value) {
  let raw = value;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { followup: null, reminder: null };
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { followup: null, reminder: null };
  }
  const legacy = normalizeDialnexaVoice(raw);
  const nested = raw.voices && typeof raw.voices === 'object' && !Array.isArray(raw.voices) ? raw.voices : {};
  const resolveOne = (key) => {
    if (raw[key] !== undefined) return normalizeDialnexaVoice(raw[key]);
    return (
      normalizeDialnexaVoice(raw[`${key}Voice`]) ||
      normalizeDialnexaVoice(nested[key]) ||
      legacy
    );
  };
  return { followup: resolveOne('followup'), reminder: resolveOne('reminder') };
}

export function buildCallWebhookPayload(row, { uid, email }, apiKey, voice, phoneNumber) {
  const selectedVoice = voice ? normalizeDialnexaVoice(voice) : null;
  const savedNumbers = parseCallPhoneNumbers(row?.['Call_PhNo']).slice(0, 1);
  const callingNumber = text(phoneNumber);

  return {
    // Keep the original event name so existing n8n flows keep matching.
    event: 'call_key_saved',
    stage: 'voice_finalized',
    channel: 'call',
    provider: 'DialNexa',
    uid: text(row?.uid, row?.customer_uid, row?.id, uid),
    email: text(row?.Email, row?.email, email),
    name: text(row?.Name, row?.name, row?.full_name, row?.fullName),
    company: text(row?.companyName, row?.company_name, row?.Company, row?.company),
    phone: text(row?.Phone, row?.phone, row?.mobile, row?.Mobile),
    planTier: text(row?.Tier, row?.tier, row?.plan_tier),
    apiKey,
    // `phoneNumber` is the outbound number selected during setup;
    // `phoneNumbers` is every number saved on the account.
    phoneNumber: callingNumber,
    callingNumber,
    phoneNumbers: savedNumbers,
    agentId: text(
      row?.call_agent_followup,
      row?.call_agent_reminder,
      row?.['Call_AgentId'],
      row?.call_agent_id,
      row?.callAgentId,
      row?.agent_id
    ),
    followupAgentId: text(row?.call_agent_followup),
    reminderAgentId: text(row?.call_agent_reminder),
    reminderPrompt: text(row?.call_reminderprompt, row?.call_reminder_prompt),
    followupPrompt: text(row?.call_followupprompt, row?.call_followup_prompt),
    voiceId: selectedVoice?.id || '',
    voiceName: selectedVoice?.name || '',
    voiceProvider: selectedVoice?.provider || '',
    voiceGender: selectedVoice?.gender || '',
    voiceAccent: selectedVoice?.accent || '',
    voice: selectedVoice,
    followupVoice: parseStoredCallVoices(row?.call_voice).followup || selectedVoice,
    reminderVoice: parseStoredCallVoices(row?.call_voice).reminder || selectedVoice,
    savedAt: new Date().toISOString(),
  };
}

/**
 * Only notify the legacy n8n workflow when explicitly configured.
 * Agent provisioning is handled in-code via /api/dialnexa-agents (action: provision).
 */
export function shouldNotifyCallWebhook(env = process.env) {
  return Boolean(String(envValue(env, 'N8N_CALL_WEBHOOK_URL') || '').trim());
}

function pickWebhookMessage(parsed, raw) {
  const candidates = [];
  const push = (v) => {
    if (typeof v === 'string' && v.trim()) candidates.push(v.trim());
  };
  const read = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    push(obj.message);
    push(obj.msg);
    push(obj.status);
    push(obj.result);
    push(obj.output);
    push(obj.text);
    if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
      push(obj.data.message);
      push(obj.data.status);
      push(obj.data.result);
    }
  };
  if (Array.isArray(parsed)) {
    for (const item of parsed) read(item);
  } else {
    read(parsed);
  }
  if (!candidates.length && typeof raw === 'string' && raw.trim()) {
    return raw.trim().slice(0, 500);
  }
  return candidates[0] || '';
}

function isAgentCreatedMessage(value) {
  const msg = String(value || '').toLowerCase();
  if (!msg) return false;
  return (
    (msg.includes('successfully') && msg.includes('created') && msg.includes('agent')) ||
    (msg.includes('agent') && msg.includes('created') && msg.includes('success'))
  );
}

function hasAgentCreatedFlag(parsed) {
  const items = Array.isArray(parsed) ? parsed : [parsed];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (item.agentCreated === true || item.agent_created === true) return true;
    if (item.success === true && typeof item.agentId === 'string' && item.agentId.trim()) return true;
    if (item.success === true && typeof item.agent_id === 'string' && item.agent_id.trim()) return true;
  }
  return false;
}

async function sendCallWebhook(env, payload) {
  const url = envValue(env, 'N8N_CALL_WEBHOOK_URL') || DEFAULT_CALL_WEBHOOK_URL;
  if (!url) return { sent: false, error: '', agentCreated: false, message: '', skipped: true };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const raw = await response.text().catch(() => '');
    let parsed = null;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      return { sent: false, error: `Webhook responded with ${response.status}.`, agentCreated: false, message: '' };
    }

    const message = pickWebhookMessage(parsed, raw);
    const agentCreated =
      isAgentCreatedMessage(message) || isAgentCreatedMessage(raw) || hasAgentCreatedFlag(parsed);
    return { sent: true, error: '', agentCreated, message };
  } catch (error) {
    return { sent: false, error: error?.message || 'Could not reach the call webhook.', agentCreated: false, message: '' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Safe representation for the dashboard (never returns the key itself).
 * `configured` requires both the key and a finalized voice.
 */
export async function describeCallCredentials(env, { uid, email } = {}) {
  const emptyResult = (overrides = {}) => ({
    configured: false,
    keyHint: '',
    hasKey: false,
    voice: null,
    followupVoice: null,
    reminderVoice: null,
    voices: { followup: null, reminder: null },
    followupAgentName: '',
    reminderAgentName: '',
    agentNames: { followup: '', reminder: '' },
    phoneNumber: '',
    phoneNumbers: [],
    agentId: '',
    followupAgentId: '',
    reminderAgentId: '',
    reminderPrompt: '',
    followupPrompt: '',
    companyName: '',
    ...overrides,
  });

  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) return emptyResult();

  try {
    const row = await findCredentialRow(supabase, { uid, email });
    const phoneNumbers = parseCallPhoneNumbers(row?.['Call_PhNo']);
    const phoneNumber = phoneNumbers[0] || '';
    const followupAgentId = text(row?.call_agent_followup);
    const reminderAgentId = text(row?.call_agent_reminder);
    const agentId = text(
      followupAgentId,
      reminderAgentId,
      row?.['Call_AgentId'],
      row?.call_agent_id,
      row?.callAgentId,
      row?.agent_id
    );
    const companyName = text(row?.companyName, row?.company_name, row?.Company, row?.company);
    const reminderPrompt = text(row?.call_reminderprompt, row?.call_reminder_prompt);
    const followupPrompt = text(row?.call_followupprompt, row?.call_followup_prompt);
    const storedNames = parseStoredCallAgentNames(row?.call_voice);
    const baseFields = {
      phoneNumber,
      phoneNumbers,
      agentId,
      followupAgentId,
      reminderAgentId,
      reminderPrompt,
      followupPrompt,
      companyName,
      followupAgentName: storedNames.followup,
      reminderAgentName: storedNames.reminder,
      agentNames: storedNames,
    };
    const storedKey = String(row?.call_key || '').trim();
    if (!row || !storedKey) return emptyResult(baseFields);

    let keyHint = '';
    try {
      keyHint = maskAiKey(decryptAiKey(storedKey, env));
    } catch {
      // The stored key cannot be read (for example the encryption secret
      // changed). Report that a key exists so the UI can ask to reconnect it.
      return emptyResult({
        ...baseFields,
        needsReconnect: true,
        followupAgentName: storedNames.followup || DEFAULT_AGENT_NAME,
        reminderAgentName: storedNames.reminder || DEFAULT_AGENT_NAME,
        agentNames: {
          followup: storedNames.followup || DEFAULT_AGENT_NAME,
          reminder: storedNames.reminder || DEFAULT_AGENT_NAME,
        },
      });
    }

    const storedVoices = parseStoredCallVoices(row.call_voice);
    const voice = storedVoices.followup || storedVoices.reminder || parseStoredCallVoice(row.call_voice);
    const resolvedNames = {
      followup: storedNames.followup || DEFAULT_AGENT_NAME,
      reminder: storedNames.reminder || DEFAULT_AGENT_NAME,
    };
    return emptyResult({
      ...baseFields,
      configured: Boolean(storedVoices.followup && storedVoices.reminder),
      keyHint,
      hasKey: true,
      voice,
      followupVoice: storedVoices.followup,
      reminderVoice: storedVoices.reminder,
      voices: { followup: storedVoices.followup, reminder: storedVoices.reminder },
      followupAgentName: resolvedNames.followup,
      reminderAgentName: resolvedNames.reminder,
      agentNames: resolvedNames,
    });
  } catch {
    return emptyResult();
  }
}

/**
 * Encrypt and persist the DialNexa API key + selected voice + calling number,
 * then forward the user details, plaintext key, number, and voice to the n8n
 * webhook once.
 *
 * A blank `apiKey` keeps the currently stored key, so an account that already
 * has a key can finalize a voice without re-entering it. The one-time n8n
 * webhook is called for a new setup only; later updates are saved without it.
 * A webhook failure does not roll back the saved credentials; the response
 * reports it so the UI can surface a warning.
 */
export async function saveCallCredentials(
  env,
  {
    uid,
    email,
    apiKey,
    voice,
    followupVoice,
    reminderVoice,
    phoneNumber,
    agentId,
    followupAgentId,
    reminderAgentId,
    reminderPrompt,
    followupPrompt,
    followupAgentName,
    reminderAgentName,
    agentNames,
  } = {}
) {
  // Per-agent voices are preferred; legacy `voice` applies to both when either
  // per-agent voice is omitted. Omitted values fall back to the stored voices.
  const hasLegacyVoiceInput = voice !== undefined && voice !== null;
  const hasFollowupVoiceInput = followupVoice !== undefined || hasLegacyVoiceInput;
  const hasReminderVoiceInput = reminderVoice !== undefined || hasLegacyVoiceInput;
  const legacyVoice = hasLegacyVoiceInput ? normalizeCallVoice(voice) : null;
  const explicitFollowupVoice = followupVoice !== undefined ? normalizeCallVoice(followupVoice) : legacyVoice;
  const explicitReminderVoice = reminderVoice !== undefined ? normalizeCallVoice(reminderVoice) : legacyVoice;
  let selectedFollowupVoice = explicitFollowupVoice;
  let selectedReminderVoice = explicitReminderVoice;
  const submittedKey = String(apiKey || '').trim();
  const selectedNumber = String(phoneNumber || '').trim();
  // Absent values keep stored agents; explicit empty values clear them.
  const hasFollowupAgentSelection = followupAgentId !== undefined || agentId !== undefined;
  const hasReminderAgentSelection = reminderAgentId !== undefined;
  const selectedFollowupAgentId = hasFollowupAgentSelection
    ? String((followupAgentId !== undefined ? followupAgentId : agentId) ?? '').trim()
    : '';
  const selectedReminderAgentId = hasReminderAgentSelection
    ? String(reminderAgentId ?? '').trim()
    : '';
  // Legacy single-agent field kept for backward compatibility with older clients.
  const hasAgentSelection = hasFollowupAgentSelection || hasReminderAgentSelection;
  const selectedAgentId = selectedFollowupAgentId || selectedReminderAgentId;
  const hasReminderPrompt = reminderPrompt !== undefined;
  const hasFollowupPrompt = followupPrompt !== undefined;
  const normalizedReminderPrompt = hasReminderPrompt ? normalizeCallPrompt(reminderPrompt) : undefined;
  const normalizedFollowupPrompt = hasFollowupPrompt ? normalizeCallPrompt(followupPrompt) : undefined;
  const namesInput = agentNames && typeof agentNames === 'object' ? agentNames : {};
  const hasFollowupNameInput =
    followupAgentName !== undefined || namesInput.followup !== undefined;
  const hasReminderNameInput =
    reminderAgentName !== undefined || namesInput.reminder !== undefined;

  if (!selectedNumber) {
    throw new Error('Choose a calling number before finalizing Voice Calls.');
  }

  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) throw new Error('The cloud database is not configured on the server.');

  const row = await findCredentialRow(supabase, { uid, email });
  if (!row) {
    throw new Error(
      'No account record was found for this login. Sign in again and retry, or create the Credentials row first.'
    );
  }

  const ownedNumbers = parseCallPhoneNumbers(row['Call_PhNo']);
  if (ownedNumbers.length && !ownedNumbers.includes(selectedNumber)) {
    throw new Error(
      'Choose a phone number saved on this account, then finalize the calling voice.'
    );
  }

  const storedVoices = parseStoredCallVoices(row.call_voice);
  selectedFollowupVoice = selectedFollowupVoice || storedVoices.followup || storedVoices.reminder;
  selectedReminderVoice = selectedReminderVoice || storedVoices.reminder || storedVoices.followup;
  if (!selectedFollowupVoice || !selectedReminderVoice) {
    throw new Error('Choose a voice for both the Reminder and FollowUp agents before finalizing Voice Calls.');
  }

  // Per-agent persona names persist inside call_voice JSONB (no new columns).
  const storedNames = parseStoredCallAgentNames(row.call_voice);
  const resolvedFollowupAgentName =
    (hasFollowupNameInput
      ? sanitizeAgentName(namesInput.followup !== undefined ? namesInput.followup : followupAgentName)
      : '') ||
    storedNames.followup ||
    DEFAULT_AGENT_NAME;
  const resolvedReminderAgentName =
    (hasReminderNameInput
      ? sanitizeAgentName(namesInput.reminder !== undefined ? namesInput.reminder : reminderAgentName)
      : '') ||
    storedNames.reminder ||
    DEFAULT_AGENT_NAME;

  const identifiedFollowupPrompt = buildIdentifiedPrompt(
    hasFollowupPrompt
      ? normalizedFollowupPrompt || ''
      : text(row.call_followupprompt, row.call_followup_prompt),
    resolvedFollowupAgentName,
    storedNames.followup
  );
  const identifiedReminderPrompt = buildIdentifiedPrompt(
    hasReminderPrompt
      ? normalizedReminderPrompt || ''
      : text(row.call_reminderprompt, row.call_reminder_prompt),
    resolvedReminderAgentName,
    storedNames.reminder
  );
  const shouldSaveFollowupPrompt = hasFollowupPrompt || (hasFollowupNameInput && Boolean(identifiedFollowupPrompt));
  const shouldSaveReminderPrompt = hasReminderPrompt || (hasReminderNameInput && Boolean(identifiedReminderPrompt));

  const storedKey = String(row.call_key || '').trim();
  let plainKey = submittedKey;

  if (!plainKey) {
    if (!storedKey) throw new Error('Enter the DialNexa API key before saving.');
    try {
      plainKey = decryptAiKey(storedKey, env);
    } catch {
      throw new Error(
        'The saved DialNexa key could not be decrypted. Re-enter the key to reconnect Voice Calls.'
      );
    }
  }

  const resolvedAgentNames = {
    followup: resolvedFollowupAgentName,
    reminder: resolvedReminderAgentName,
  };
  const encryptedKey = submittedKey ? encryptAiKey(submittedKey, env) : storedKey;
  const serializedVoices = serializeCallVoices({
    followup: selectedFollowupVoice,
    reminder: selectedReminderVoice,
    agentNames: resolvedAgentNames,
  });
  const primaryVoice = selectedFollowupVoice || selectedReminderVoice;
  // Store the chosen number as the account's single calling number so the
  // selection survives reloads and is available to the webhook on future finalizes.
  const preferredNumbers = preferCallPhoneNumber(row['Call_PhNo'], selectedNumber);

  // Legacy n8n provisioning webhook is opt-in only (N8N_CALL_WEBHOOK_URL).
  // Primary agent provisioning is handled in-code via /api/dialnexa-agents.
  const notifyWebhook = shouldNotifyCallWebhook(env);

  const { data, error } = await supabase
    .from('Credentials')
    .update({
      call_key: encryptedKey,
      call_voice: serializedVoices,
      ...(preferredNumbers ? { 'Call_PhNo': preferredNumbers } : {}),
      ...(hasFollowupAgentSelection ? { call_agent_followup: selectedFollowupAgentId || null } : {}),
      ...(hasReminderAgentSelection ? { call_agent_reminder: selectedReminderAgentId || null } : {}),
      ...(shouldSaveReminderPrompt ? { call_reminderprompt: identifiedReminderPrompt || null } : {}),
      ...(shouldSaveFollowupPrompt ? { call_followupprompt: identifiedFollowupPrompt || null } : {}),
    })
    .eq('id', row.id)
    .select('*')
    .maybeSingle();

  if (error) throw new Error(schemaErrorMessage(error.message, 'Could not save the call credentials.'));

  const savedRow = data || {
    ...row,
    call_key: encryptedKey,
    call_voice: serializedVoices,
    'Call_PhNo': preferredNumbers,
    ...(hasFollowupAgentSelection ? { call_agent_followup: selectedFollowupAgentId || null } : {}),
    ...(hasReminderAgentSelection ? { call_agent_reminder: selectedReminderAgentId || null } : {}),
    ...(shouldSaveReminderPrompt ? { call_reminderprompt: identifiedReminderPrompt || null } : {}),
    ...(shouldSaveFollowupPrompt ? { call_followupprompt: identifiedFollowupPrompt || null } : {}),
  };

  let webhook = { sent: false, error: '', agentCreated: false, message: '' };
  let provisioned = null;

  // Code-native agent provisioning (replaces n8n webhook flow).
  const existingFollowup = text(savedRow?.call_agent_followup);
  const existingReminder = text(savedRow?.call_agent_reminder);
  const shouldProvision = !existingFollowup || !existingReminder;
  if (shouldProvision) {
    try {
      provisioned = await provisionDialnexaReceivablesAgents(
        plainKey,
        {
          voiceId: selectedFollowupVoice.id,
          followupVoiceId: selectedFollowupVoice.id,
          reminderVoiceId: selectedReminderVoice.id,
          followupVoiceName: selectedFollowupVoice.name,
          reminderVoiceName: selectedReminderVoice.name,
          followupAgentName: resolvedFollowupAgentName,
          reminderAgentName: resolvedReminderAgentName,
          agentNames: resolvedAgentNames,
          callingNumber: selectedNumber,
          followupPrompt: identifiedFollowupPrompt || text(savedRow?.call_followupprompt),
          reminderPrompt: identifiedReminderPrompt || text(savedRow?.call_reminderprompt),
          company: text(savedRow?.companyName, savedRow?.company_name, savedRow?.Company),
        },
        { env }
      );

      if (provisioned.resolvedFollowupVoice) {
        selectedFollowupVoice = normalizeCallVoice(provisioned.resolvedFollowupVoice);
      }
      if (provisioned.resolvedReminderVoice) {
        selectedReminderVoice = normalizeCallVoice(provisioned.resolvedReminderVoice);
      }

      const provisionUpdate = {
        ...(provisioned.followupAgentId ? { call_agent_followup: provisioned.followupAgentId } : {}),
        ...(provisioned.reminderAgentId ? { call_agent_reminder: provisioned.reminderAgentId } : {}),
        call_voice: serializeCallVoices({
          followup: selectedFollowupVoice,
          reminder: selectedReminderVoice,
          agentNames: resolvedAgentNames,
        }),
      };
      if (Object.keys(provisionUpdate).length) {
        await supabase.from('Credentials').update(provisionUpdate).eq('id', row.id);
        Object.assign(savedRow, provisionUpdate);
      }
      webhook = {
        sent: true,
        error: '',
        agentCreated: Boolean(provisioned.followupAgentId || provisioned.reminderAgentId),
        message: provisioned.warnings?.length ? provisioned.warnings.join(' ') : 'Agents provisioned.',
        skipped: false,
      };
    } catch (provisionError) {
      console.warn('call-credentials: in-code agent provisioning failed:', provisionError?.message || provisionError);
      webhook = {
        sent: false,
        error: provisionError?.message || 'Agent provisioning failed.',
        agentCreated: false,
        message: '',
        skipped: false,
      };
    }
  } else if (notifyWebhook) {
    webhook = await sendCallWebhook(
      env,
      buildCallWebhookPayload(savedRow, { uid, email }, plainKey, primaryVoice, selectedNumber)
    );
    if (!webhook.sent) {
      console.warn('Call webhook was not notified:', webhook.error);
    }
  } else {
    webhook = { sent: false, error: '', agentCreated: false, message: '', skipped: true };
  }

  // If agents already exist, push each agent's own voice and prompt changes to DialNexa and publish.
  const agentSync = { updated: false, warnings: [] };
  if (!shouldProvision) {
    const followupId = text(savedRow?.call_agent_followup);
    const reminderId = text(savedRow?.call_agent_reminder);
    const syncJobs = [];
    if ((hasFollowupPrompt || hasFollowupVoiceInput || hasFollowupNameInput) && followupId) {
      const followupConfig = {
        ...(identifiedFollowupPrompt
          ? { system_prompt_text: identifiedFollowupPrompt, prompt_text: identifiedFollowupPrompt }
          : {}),
        ...(hasFollowupVoiceInput && selectedFollowupVoice ? { voice_id: selectedFollowupVoice.id } : {}),
        ...(hasFollowupNameInput ? { welcome_message: buildAgentWelcomeMessage(resolvedFollowupAgentName) } : {}),
      };
      syncJobs.push(
        syncAndPublishDialnexaAgent(plainKey, followupId, followupConfig, { env })
          .then(() => ({ which: 'followup', ok: true }))
          .catch((error) => ({ which: 'followup', ok: false, error }))
      );
    }
    if ((hasReminderPrompt || hasReminderVoiceInput || hasReminderNameInput) && reminderId) {
      const reminderConfig = {
        ...(identifiedReminderPrompt
          ? { system_prompt_text: identifiedReminderPrompt, prompt_text: identifiedReminderPrompt }
          : {}),
        ...(hasReminderVoiceInput && selectedReminderVoice ? { voice_id: selectedReminderVoice.id } : {}),
        ...(hasReminderNameInput ? { welcome_message: buildAgentWelcomeMessage(resolvedReminderAgentName) } : {}),
      };
      syncJobs.push(
        syncAndPublishDialnexaAgent(plainKey, reminderId, reminderConfig, { env })
          .then(() => ({ which: 'reminder', ok: true }))
          .catch((error) => ({ which: 'reminder', ok: false, error }))
      );
    }
    if (syncJobs.length) {
      const results = await Promise.all(syncJobs);
      agentSync.updated = results.some((r) => r.ok);
      agentSync.warnings = results
        .filter((r) => !r.ok)
        .map((r) => `${r.which} agent voice/prompt was not updated: ${r.error?.message || r.error}`);
      if (agentSync.warnings.length) {
        console.warn('call-credentials: agent voice/prompt sync warnings:', agentSync.warnings.join(' | '));
      }
    }
  }

  const savedFollowupAgentId = hasFollowupAgentSelection
    ? selectedFollowupAgentId
    : text(savedRow?.call_agent_followup);
  const savedReminderAgentId = hasReminderAgentSelection
    ? selectedReminderAgentId
    : text(savedRow?.call_agent_reminder);

  const finalFollowupAgentId = text(savedRow?.call_agent_followup) || savedFollowupAgentId;
  const finalReminderAgentId = text(savedRow?.call_agent_reminder) || savedReminderAgentId;

  return {
    success: true,
    configured: true,
    keyHint: maskAiKey(plainKey),
    phoneNumber: selectedNumber,
    voice: selectedFollowupVoice || selectedReminderVoice,
    followupVoice: selectedFollowupVoice,
    reminderVoice: selectedReminderVoice,
    voices: { followup: selectedFollowupVoice, reminder: selectedReminderVoice },
    agentId: finalFollowupAgentId || finalReminderAgentId || '',
    followupAgentId: finalFollowupAgentId,
    reminderAgentId: finalReminderAgentId,
    reminderPrompt: identifiedReminderPrompt,
    followupPrompt: identifiedFollowupPrompt,
    followupAgentName: resolvedFollowupAgentName,
    reminderAgentName: resolvedReminderAgentName,
    agentNames: resolvedAgentNames,
    webhookSent: Boolean(webhook.sent),
    webhookSkipped: Boolean(webhook.skipped ?? (!notifyWebhook && !provisioned)),
    webhookError: String(webhook.error || ''),
    agentCreated: Boolean(webhook.agentCreated),
    webhookMessage: String(webhook.message || ''),
    agentSyncUpdated: agentSync.updated,
    agentSyncWarnings: agentSync.warnings,
    provisioned: provisioned
      ? {
          followupAgentId: provisioned.followupAgentId || '',
          reminderAgentId: provisioned.reminderAgentId || '',
          warnings: provisioned.warnings || [],
        }
      : null,
  };
}

/**
 * Clear the account's DialNexa credentials (Call channel disconnect).
 * `keyOnly` removes just the API key and keeps the finalized voice, so the
 * same voice can be restored when a new key is added. The selected agent is
 * always cleared because it belongs to the removed key's workspace.
 */
export async function clearCallCredentials(env, { uid, email } = {}, { keyOnly = false } = {}) {
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) throw new Error('The cloud database is not configured on the server.');

  const row = await findCredentialRow(supabase, { uid, email });
  if (!row) return { success: true, cleared: false };

  const { error } = await supabase
    .from('Credentials')
    .update(
      keyOnly
        ? { call_key: null, call_agent_followup: null, call_agent_reminder: null }
        : { call_key: null, call_voice: null, call_agent_followup: null, call_agent_reminder: null }
    )
    .eq('id', row.id);

  if (error) throw new Error(schemaErrorMessage(error.message, 'Could not clear the call credentials.'));
  return { success: true, cleared: true, keyOnly };
}

