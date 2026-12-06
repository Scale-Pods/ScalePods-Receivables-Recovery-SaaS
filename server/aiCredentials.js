/**
 * Per-account AI credentials.
 *
 * `public."Credentials"` stores the connected model in `ai_model` and the API
 * key in `ai_key`. Keys are encrypted with AES-256-GCM before they reach
 * Supabase and are never returned to the browser — the API only exposes the
 * last four characters as a hint.
 *
 * AI features use only the logged-in account's saved key + model. The dashboard
 * locks invoice uploads until they are connected, so one client's usage never
 * falls back to another client's or the server's key.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import {
  DEFAULT_MODELS,
  inferProviderFromModel,
  normalizeProvider,
} from './aiProvider.js';

const ENC_PREFIX = 'enc:v1:';
const IV_BYTES = 12;

function envValue(env, key) {
  return env?.[key] || process.env[key] || '';
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function getEncryptionSecret(env) {
  return (
    envValue(env, 'AI_CREDENTIALS_SECRET') ||
    envValue(env, 'AI_KEY_ENCRYPTION_SECRET') ||
    envValue(env, 'PASSWORD_RESET_SECRET') ||
    envValue(env, 'DRAFT_SIGNING_SECRET') ||
    envValue(env, 'SUPABASE_SERVICE_ROLE_KEY')
  );
}

function getEncryptionKey(env) {
  const secret = getEncryptionSecret(env);
  if (!secret) {
    throw new Error(
      'AI credential encryption is not configured. Set AI_CREDENTIALS_SECRET on the server.'
    );
  }
  // Accept any secret length; SHA-256 always yields a 32-byte AES key.
  return createHash('sha256').update(secret).digest();
}

export function isEncryptedAiKey(value) {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX);
}

/** Encrypt a plaintext provider key for storage in Credentials.ai_key. */
export function encryptAiKey(value, env = process.env) {
  const plain = String(value || '').trim();
  if (!plain) return '';

  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', getEncryptionKey(env), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/** Decrypt a stored key. Legacy plaintext values are returned unchanged. */
export function decryptAiKey(value, env = process.env) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (!isEncryptedAiKey(text)) return text;

  const [ivB64, tagB64, dataB64] = text.slice(ENC_PREFIX.length).split(':');
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Stored AI key is malformed. Reconnect the AI channel.');
  }

  try {
    const decipher = createDecipheriv('aes-256-gcm', getEncryptionKey(env), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    throw new Error(
      'Stored AI key could not be decrypted. Reconnect the AI channel with the same AI_CREDENTIALS_SECRET.'
    );
  }
}

export function maskAiKey(value) {
  const text = String(value || '');
  return text.length >= 4 ? `••••${text.slice(-4)}` : '';
}

export function inferProviderFromKey(key) {
  const text = String(key || '').trim();
  if (text.startsWith('sk-ant-')) return 'anthropic';
  if (text.startsWith('sk-proj-') || text.startsWith('sk-')) return 'openai';
  if (text.startsWith('AIza')) return 'google';
  return '';
}

export function getCredentialsSupabaseClient(env) {
  const url = envValue(env, 'SUPABASE_URL') || envValue(env, 'VITE_SUPABASE_URL');
  const key =
    envValue(env, 'SUPABASE_SERVICE_ROLE_KEY') ||
    envValue(env, 'SUPABASE_ANON_KEY') ||
    envValue(env, 'VITE_SUPABASE_ANON_KEY');

  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function findCredentialRow(supabase, { uid, email }) {
  const attempts = [];
  const cleanUid = String(uid || '').trim();
  const cleanEmail = normalizeEmail(email);

  if (cleanUid) {
    attempts.push(['uid', cleanUid, 'eq']);
    if (/^\d+$/.test(cleanUid)) attempts.push(['id', Number(cleanUid), 'eq']);
    attempts.push(['customer_uid', cleanUid, 'eq']);
  }
  if (cleanEmail) {
    // Emails are compared case-insensitively: older Credentials rows can have
    // mixed-case addresses while the login state is normalised to lowercase.
    attempts.push(['Email', cleanEmail, 'ilike']);
    attempts.push(['email', cleanEmail, 'ilike']);
  }

  for (const [column, value, operator] of attempts) {
    try {
      const query = supabase.from('Credentials').select('*');
      const filtered = operator === 'ilike' ? query.ilike(column, value) : query.eq(column, value);
      // limit(1) instead of maybeSingle(): duplicate rows or a missing legacy
      // column must not turn a valid lookup into a 400 response.
      const { data, error } = await filtered.limit(1);
      if (!error && Array.isArray(data) && data.length > 0) return data[0];
    } catch {
      // Column missing or transient failure: try the next identity strategy.
    }
  }

  return null;
}

/**
 * Read and decrypt the account's saved AI model/key.
 * Returns null when no row exists, Supabase is not configured, or lookup fails.
 */
export async function loadAiCredentials(env, { uid, email } = {}) {
  let supabase;
  try {
    supabase = getCredentialsSupabaseClient(env);
  } catch {
    return null;
  }
  if (!supabase) return null;

  try {
    const row = await findCredentialRow(supabase, { uid, email });
    if (!row) return null;

    const model = String(row.ai_model || '').trim();
    const storedKey = String(row.ai_key || '').trim();
    if (!model && !storedKey) return null;

    const apiKey = decryptAiKey(storedKey, env);
    const inferred = model ? inferProviderFromModel(model) : inferProviderFromKey(apiKey);
    const provider = normalizeProvider(inferred, model);

    return {
      id: row.id,
      uid: row.uid || uid || null,
      email: row.Email || email || null,
      provider,
      model: model || DEFAULT_MODELS[provider],
      apiKey,
      keyHint: maskAiKey(apiKey),
      source: 'client',
    };
  } catch (error) {
    console.warn('Could not read saved AI credentials:', error?.message || error);
    return null;
  }
}

/** Safe representation for the dashboard (never includes the key itself). */
export async function describeAiCredentials(env, { uid, email } = {}) {
  const credentials = await loadAiCredentials(env, { uid, email });
  if (credentials) {
    return {
      configured: Boolean(credentials.apiKey && credentials.model),
      provider: credentials.provider,
      model: credentials.model,
      keyHint: credentials.keyHint,
      hasKey: Boolean(credentials.apiKey),
      needsReconnect: false,
    };
  }

  // loadAiCredentials() returns null both when nothing is saved and when a
  // stored key cannot be decrypted (for example after AI_CREDENTIALS_SECRET is
  // rotated). Report the difference so the dashboard can ask the user to
  // reconnect instead of acting as if no key were saved at all.
  let row = null;
  try {
    const supabase = getCredentialsSupabaseClient(env);
    if (supabase) row = await findCredentialRow(supabase, { uid, email });
  } catch {
    row = null;
  }

  const model = String(row?.ai_model || '').trim();
  const hasStoredKey = Boolean(String(row?.ai_key || '').trim());
  if (!row || (!model && !hasStoredKey)) {
    return {
      configured: false,
      provider: '',
      model: '',
      keyHint: '',
      hasKey: false,
      needsReconnect: false,
    };
  }

  const provider = normalizeProvider(inferProviderFromModel(model), model);
  return {
    configured: false,
    provider,
    model: model || DEFAULT_MODELS[provider],
    keyHint: '',
    hasKey: hasStoredKey,
    needsReconnect: hasStoredKey,
  };
}

/**
 * Encrypt and persist the account's AI model/key.
 * An empty `apiKey` keeps the currently stored key.
 */
export async function saveAiCredentials(env, { uid, email, provider, model, apiKey } = {}) {
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) {
    throw new Error('Supabase is not configured on the server.');
  }

  const cleanModel = String(model || '').trim();
  if (!cleanModel) throw new Error('Select an AI model before saving.');

  const row = await findCredentialRow(supabase, { uid, email });
  if (!row) {
    throw new Error(
      'No account record was found for this login. Sign in again and retry, or create the Credentials row first.'
    );
  }

  const payload = { ai_model: cleanModel };
  const plainKey = String(apiKey || '').trim();
  const existingKey = String(row.ai_key || '');

  // A saved key that this server cannot decrypt would leave the account marked
  // connected while every extraction still fails. Force a fresh key instead.
  if (!plainKey && existingKey) {
    try {
      decryptAiKey(existingKey, env);
    } catch {
      throw new Error(
        'Your saved AI key cannot be read by this server. Re-enter your API key to reconnect the AI channel.'
      );
    }
  }

  if (plainKey) payload.ai_key = encryptAiKey(plainKey, env);

  const { data, error } = await supabase
    .from('Credentials')
    .update(payload)
    .eq('id', row.id)
    .select('id,ai_model,ai_key')
    .maybeSingle();

  if (error) throw new Error(error.message || 'Could not save AI credentials.');

  const storedKey = String(data?.ai_key || payload.ai_key || row.ai_key || '');
  let keyHint = '';
  let keyUsable = false;
  try {
    keyHint = maskAiKey(decryptAiKey(storedKey, env));
    keyUsable = true;
  } catch {
    keyHint = '';
    keyUsable = false;
  }

  const resolvedProvider = normalizeProvider(provider, cleanModel);
  return {
    success: true,
    provider: resolvedProvider,
    model: String(data?.ai_model || cleanModel),
    keyHint,
    hasKey: keyUsable,
  };
}

/** Clear the account's AI key/model (AI channel disconnect). */
export async function clearAiCredentials(env, { uid, email } = {}) {
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) throw new Error('Supabase is not configured on the server.');

  const row = await findCredentialRow(supabase, { uid, email });
  if (!row) return { success: true, cleared: false };

  const { error } = await supabase
    .from('Credentials')
    .update({ ai_model: null, ai_key: null })
    .eq('id', row.id);

  if (error) throw new Error(error.message || 'Could not clear AI credentials.');
  return { success: true, cleared: true };
}
