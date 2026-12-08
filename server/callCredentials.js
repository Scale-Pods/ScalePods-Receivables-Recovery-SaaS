/**
 * Per-account DialNexa call credentials.
 *
 * The call channel needs the DialNexa API key, the outbound number and the
 * voice selected during setup. The key is encrypted with the same AES-256-GCM
 * helper as AI keys and stored in `Credentials.call_key`; the chosen voice is
 * stored as JSON in `Credentials.call_voice`. The selected number is persisted
 * with the browser-local channel setup and forwarded to the webhook.
 *
 * Nothing is forwarded to n8n while the user is fetching or auditioning
 * voices. Only a finalize (key + number + selected voice) writes the
 * credentials and sends the one-time webhook so the calling workflow can be
 * provisioned.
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

export const DEFAULT_CALL_WEBHOOK_URL =
  'https://n8n.srv1711190.hstgr.cloud/webhook/3a576a52-34b9-424a-b768-42dac0b14b2a';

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
    return 'The Credentials.call_voice column is missing. Run the supabase_schema.sql migration, then retry.';
  }
  if (
    /Call_PhNo/i.test(raw) &&
    /(does not exist|schema cache|Could not find|column)/i.test(raw)
  ) {
    return 'The Credentials."Call_PhNo" column is missing. Run the supabase_schema.sql migration, then retry.';
  }
  return raw;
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

export function buildCallWebhookPayload(row, { uid, email }, apiKey, voice, phoneNumber) {
  const selectedVoice = voice ? normalizeDialnexaVoice(voice) : null;
  const savedNumbers = parseCallPhoneNumbers(row?.['Call_PhNo']);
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
    voiceId: selectedVoice?.id || '',
    voiceName: selectedVoice?.name || '',
    voiceProvider: selectedVoice?.provider || '',
    voiceGender: selectedVoice?.gender || '',
    voiceAccent: selectedVoice?.accent || '',
    voice: selectedVoice,
    savedAt: new Date().toISOString(),
  };
}

async function sendCallWebhook(env, payload) {
  const url = envValue(env, 'N8N_CALL_WEBHOOK_URL') || DEFAULT_CALL_WEBHOOK_URL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      return { sent: false, error: `Webhook responded with ${response.status}.` };
    }
    return { sent: true, error: '' };
  } catch (error) {
    return { sent: false, error: error?.message || 'Could not reach the call webhook.' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Safe representation for the dashboard (never returns the key itself).
 * `configured` requires both the key and a finalized voice.
 */
export async function describeCallCredentials(env, { uid, email } = {}) {
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) {
    return {
      configured: false,
      keyHint: '',
      hasKey: false,
      voice: null,
      phoneNumber: '',
      phoneNumbers: [],
    };
  }

  try {
    const row = await findCredentialRow(supabase, { uid, email });
    const phoneNumbers = parseCallPhoneNumbers(row?.['Call_PhNo']);
    const phoneNumber = phoneNumbers[0] || '';
    const storedKey = String(row?.call_key || '').trim();
    if (!row || !storedKey) {
      return {
        configured: false,
        keyHint: '',
        hasKey: false,
        voice: null,
        phoneNumber,
        phoneNumbers,
      };
    }

    let keyHint = '';
    try {
      keyHint = maskAiKey(decryptAiKey(storedKey, env));
    } catch {
      // The stored key cannot be read (for example the encryption secret
      // changed), so treat the channel as disconnected and ask for it again.
      return {
        configured: false,
        keyHint: '',
        hasKey: false,
        voice: null,
        phoneNumber,
        phoneNumbers,
      };
    }

    const voice = parseStoredCallVoice(row.call_voice);
    return {
      configured: Boolean(voice),
      keyHint,
      hasKey: true,
      voice,
      phoneNumber,
      phoneNumbers,
    };
  } catch {
    return {
      configured: false,
      keyHint: '',
      hasKey: false,
      voice: null,
      phoneNumber: '',
      phoneNumbers: [],
    };
  }
}

/**
 * Encrypt and persist the DialNexa API key + selected voice + calling number,
 * then forward the user details, plaintext key, number, and voice to the n8n
 * webhook once.
 *
 * A blank `apiKey` keeps the currently stored key, so an account that already
 * has a key can finalize a voice without re-entering it. A webhook failure
 * does not roll back the saved credentials; the response reports it so the UI
 * can surface a warning.
 */
export async function saveCallCredentials(
  env,
  { uid, email, apiKey, voice, phoneNumber } = {}
) {
  const selectedVoice = normalizeCallVoice(voice);
  const submittedKey = String(apiKey || '').trim();
  const selectedNumber = String(phoneNumber || '').trim();

  if (!selectedNumber) {
    throw new Error('Choose a calling number before finalizing Voice Calls.');
  }

  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) throw new Error('Supabase is not configured on the server.');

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

  const encryptedKey = submittedKey ? encryptAiKey(submittedKey, env) : storedKey;
  // Keep the chosen outbound number first in `Call_PhNo` so the selection
  // survives reloads and is available to the webhook on future finalizes.
  const preferredNumbers = preferCallPhoneNumber(row['Call_PhNo'], selectedNumber);

  const { data, error } = await supabase
    .from('Credentials')
    .update({
      call_key: encryptedKey,
      call_voice: selectedVoice,
      ...(preferredNumbers ? { 'Call_PhNo': preferredNumbers } : {}),
    })
    .eq('id', row.id)
    .select('*')
    .maybeSingle();

  if (error) throw new Error(schemaErrorMessage(error.message, 'Could not save the call credentials.'));

  const savedRow = data || {
    ...row,
    call_key: encryptedKey,
    call_voice: selectedVoice,
    'Call_PhNo': preferredNumbers,
  };
  const webhook = await sendCallWebhook(
    env,
    buildCallWebhookPayload(savedRow, { uid, email }, plainKey, selectedVoice, selectedNumber)
  );
  if (!webhook.sent) {
    console.warn('Call webhook was not notified:', webhook.error);
  }

  return {
    success: true,
    configured: true,
    keyHint: maskAiKey(plainKey),
    phoneNumber: selectedNumber,
    voice: selectedVoice,
    webhookSent: webhook.sent,
    webhookError: webhook.error,
  };
}

/**
 * Clear the account's DialNexa credentials (Call channel disconnect).
 * `keyOnly` removes just the API key and keeps the finalized voice, so the
 * same voice can be restored when a new key is added.
 */
export async function clearCallCredentials(env, { uid, email } = {}, { keyOnly = false } = {}) {
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) throw new Error('Supabase is not configured on the server.');

  const row = await findCredentialRow(supabase, { uid, email });
  if (!row) return { success: true, cleared: false };

  const { error } = await supabase
    .from('Credentials')
    .update(keyOnly ? { call_key: null } : { call_key: null, call_voice: null })
    .eq('id', row.id);

  if (error) throw new Error(schemaErrorMessage(error.message, 'Could not clear the call credentials.'));
  return { success: true, cleared: true, keyOnly };
}
