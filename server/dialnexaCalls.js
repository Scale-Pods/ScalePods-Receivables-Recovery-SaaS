/**
 * DialNexa outbound call helper (used for "Test call" from the dashboard).
 *
 * Places a call via POST https://api.dialnexa.com/v1/calls using the saved
 * (or provided) DialNexa API key. The API key is never returned to the client.
 */

import { decryptAiKey, findCredentialRow, getCredentialsSupabaseClient } from './aiCredentials.js';

const DIALNEXA_API_BASE = 'https://api.dialnexa.com';
const DIALNEXA_CALLS_PATH = '/v1/calls';

function normalizeKey(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  return /^Bearer\s+/i.test(raw) ? raw.slice(7).trim() : raw;
}

async function resolveCallKey(env, { uid, email, apiKey } = {}) {
  const explicit = normalizeKey(apiKey);
  if (explicit) return explicit;

  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) throw new Error('The cloud database is not configured on the server.');

  const row = await findCredentialRow(supabase, { uid, email });
  const storedKey = String(row?.call_key || '').trim();
  if (!storedKey) {
    throw new Error('No DialNexa API key is saved for this account. Add one in Voice Calls setup first.');
  }

  try {
    return decryptAiKey(storedKey, env);
  } catch {
    throw new Error('The saved DialNexa key could not be decrypted. Re-enter the key to continue.');
  }
}

function readErrorMessage(payload, fallback) {
  if (!payload) return fallback;
  if (typeof payload === 'string') return payload.trim() || fallback;
  if (typeof payload !== 'object') return fallback;
  const candidates = [
    payload.message,
    payload.error,
    payload.detail,
    payload.msg,
    payload?.data?.message,
    payload?.data?.error,
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return fallback;
}

function normalizeMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [key, raw] of Object.entries(value)) {
    const k = String(key || '').trim();
    if (!k) continue;
    out[k] = raw == null ? '' : String(raw);
  }
  return out;
}

export async function placeDialnexaTestCall(env, { uid, email, apiKey, agentId, phoneNumber, agentVersionNumber, metadata } = {}) {
  const key = await resolveCallKey(env, { uid, email, apiKey });
  const agent_id = String(agentId || '').trim();
  const phone_number = String(phoneNumber || '').trim();
  const versionRaw = agentVersionNumber ?? 1;
  const agent_version_number = Number.isFinite(Number(versionRaw)) ? Math.trunc(Number(versionRaw)) : 1;

  if (!agent_id) throw new Error('Select an agent before placing a test call.');
  if (!phone_number) throw new Error('Enter a phone number to call.');
  if (!/^\+[1-9]\d{6,14}$/.test(phone_number)) {
    throw new Error('Enter a valid phone number in E.164 format (for example +919876543210).');
  }
  if (agent_version_number < 1) throw new Error('Agent version number must be at least 1.');

  const body = {
    agent_id,
    phone_number,
    agent_version_number,
    metadata: normalizeMetadata(metadata),
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);

  try {
    const response = await fetch(`${DIALNEXA_API_BASE}${DIALNEXA_CALLS_PATH}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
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
      const fallback = `DialNexa call request failed (HTTP ${response.status}).`;
      const message = readErrorMessage(parsed, readErrorMessage(raw, fallback));
      if (response.status === 401 || response.status === 403) {
        throw new Error(`DialNexa rejected the API key or permission for calls: ${message}`);
      }
      throw new Error(message || fallback);
    }

    const callId =
      (parsed && typeof parsed === 'object' && (parsed.id || parsed.call_id || parsed?.data?.id || parsed?.data?.call_id)) || '';
    return {
      success: true,
      callId: String(callId || ''),
      phoneNumber: phone_number,
      agentId: agent_id,
      agentVersionNumber: agent_version_number,
      message: readErrorMessage(parsed, 'Test call placed successfully.'),
      raw: parsed && typeof parsed === 'object' ? parsed : undefined,
    };
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error('The DialNexa call request timed out. Please try again.');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
