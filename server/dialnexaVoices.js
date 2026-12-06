/**
 * DialNexa voice catalogue access for the Voice Calls channel.
 *
 * Voices are fetched with the account's DialNexa API key. Fetching and
 * auditioning never persists anything: the key and the chosen voice are only
 * written at finalize time (see callCredentials.js).
 *
 * Demo voices come from the speech-to-speech catalogue at `/v1/voices/s2s`.
 * If that endpoint is unavailable or empty for a workspace, the text-to-speech
 * `/v1/voices` catalogue is tried as a fallback. Some responses include a
 * `recording` sample URL, so it is passed through as `previewUrl` when present.
 * When no sample exists the UI falls back to an approximate browser speech
 * preview.
 */

import {
  decryptAiKey,
  findCredentialRow,
  getCredentialsSupabaseClient,
} from './aiCredentials.js';

export const DIALNEXA_API_BASE = 'https://api.dialnexa.com';
export const DIALNEXA_VOICES_PATH = '/v1/voices/s2s';
export const DIALNEXA_VOICES_FALLBACK_PATH = '/v1/voices?page=1&limit=50';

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

/**
 * Reduce a raw DialNexa voice to the fields the dashboard and webhook use.
 * Returns null when the row has no usable id/name.
 */
export function normalizeDialnexaVoice(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const id = text(raw.id, raw.voice_id, raw.voiceId, raw.uuid, raw.slug);
  const name = text(
    raw.name,
    raw.voice_name,
    raw.voiceName,
    raw.displayName,
    raw.display_name,
    raw.label,
    raw.title
  );
  if (!id || !name) return null;

  return {
    id,
    name,
    gender: text(raw.gender, raw.voice_gender, raw.voiceGender, raw.sex),
    provider: text(
      raw.provider,
      raw.voice_provider,
      raw.voiceProvider,
      raw.provider_name,
      raw.providerName,
      raw.vendor,
      raw.model_provider
    ),
    accent: text(
      raw.accent,
      raw.voice_accent,
      raw.voiceAccent,
      raw.locale,
      raw.language,
      raw.region
    ),
    previewUrl: text(
      raw.recording,
      raw.preview_url,
      raw.previewUrl,
      raw.sample_url,
      raw.sampleUrl,
      raw.audio_url,
      raw.audioUrl,
      raw.demo_url,
      raw.demoUrl,
      raw.sample,
      raw.preview
    ),
  };
}

/**
 * Normalize either a bare array or a paginated envelope (`data`, `voices`,
 * `items`, `results`) into a clean voice list.
 */
export function normalizeDialnexaVoiceList(payload) {
  let rows = payload;

  if (rows && !Array.isArray(rows) && typeof rows === 'object') {
    rows =
      rows.data ??
      rows.voices ??
      rows.items ??
      rows.results ??
      rows.s2s ??
      rows.list ??
      rows.records ??
      rows.catalog;
  }

  if (!Array.isArray(rows)) return [];

  return rows.map(normalizeDialnexaVoice).filter(Boolean);
}

async function requestDialnexaVoices(base, path, key) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  let response;
  try {
    response = await fetch(`${base}${path}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw fail('DialNexa took too long to return voices. Try again.', 504);
    }
    throw fail('Could not reach DialNexa to load voices.', 502);
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 401 || response.status === 403) {
    throw fail('DialNexa rejected that API key. Check the key and try again.', 401);
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // Fall through to the status-based error below.
  }

  if (!response.ok) {
    const message = text(payload?.message, payload?.error);
    throw fail(
      message || `DialNexa returned ${response.status} while loading voices.`,
      response.status >= 500 ? 502 : 400
    );
  }

  return payload;
}

/** Fetch the workspace's speech-to-speech demo voices, with a TTS fallback. */
export async function fetchDialnexaVoices(apiKey, { env = process.env } = {}) {
  const key = text(apiKey);
  if (!key) {
    throw fail('Enter the DialNexa API key before loading voices.', 400);
  }

  const base = text(env?.DIALNEXA_API_BASE) || DIALNEXA_API_BASE;
  let firstError = null;

  for (const path of [DIALNEXA_VOICES_PATH, DIALNEXA_VOICES_FALLBACK_PATH]) {
    try {
      const payload = await requestDialnexaVoices(base, path, key);
      const voices = normalizeDialnexaVoiceList(payload);
      const isFallback = path === DIALNEXA_VOICES_FALLBACK_PATH;

      // Prefer the s2s catalogue, but keep looking when it is empty so older
      // workspaces still get their text-to-speech voices.
      if (voices.length || isFallback) {
        return {
          voices,
          count: voices.length,
          page: 1,
          limit: 50,
          source: isFallback ? 'tts' : 's2s',
        };
      }
    } catch (error) {
      // An invalid key is not fixed by the fallback endpoint.
      if (error?.status === 401 || error?.status === 403) throw error;
      firstError = firstError || error;
    }
  }

  throw firstError || fail('DialNexa did not return any voices.', 502);
}

/** Decrypt and return the account's saved DialNexa API key, or '' if none. */
export async function resolveSavedCallKey(env, { uid, email } = {}) {
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) throw fail('Supabase is not configured on the server.', 503);

  const row = await findCredentialRow(supabase, { uid, email });
  const storedKey = text(row?.call_key);
  if (!row || !storedKey) return '';

  try {
    return decryptAiKey(storedKey, env);
  } catch {
    throw fail(
      'The saved DialNexa key could not be decrypted. Re-enter the key to reconnect Voice Calls.',
      400
    );
  }
}

/** Fetch voices using the key already stored on the account. */
export async function fetchSavedDialnexaVoices(env, identity = {}) {
  const key = await resolveSavedCallKey(env, identity);
  if (!key) {
    throw fail('No DialNexa API key is saved for this account. Add one first.', 400);
  }
  return fetchDialnexaVoices(key, { env });
}
