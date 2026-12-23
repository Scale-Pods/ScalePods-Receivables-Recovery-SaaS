/**
 * DialNexa voice catalogue access for the Voice Calls channel.
 *
 * Voices are fetched with the account's DialNexa API key. Fetching and
 * auditioning never persists anything: the key and the chosen voice are only
 * written at finalize time (see callCredentials.js).
 *
 * Voices are loaded from `/v1/voices` (standard TTS voices compatible with the
 * Cascaded agents this app provisions). Speech-to-speech voices from
 * `/v1/voices/s2s` are deliberately excluded because DialNexa rejects them on
 * Cascaded agents. When a voice includes a sample/recording URL it is passed
 * through as `previewUrl` and played directly; otherwise the UI says so instead
 * of playing a generic browser voice.
 */

import {
  decryptAiKey,
  findCredentialRow,
  getCredentialsSupabaseClient,
} from './aiCredentials.js';

export const DIALNEXA_API_BASE = 'https://api.dialnexa.com';
export const DIALNEXA_VOICES_PATH = '/v1/voices';
export const DIALNEXA_VOICES_PAGE_LIMIT = 50;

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

/** Resolve a preview/sample audio URL from a flat string or nested audio object. */
function sampleUrl(...values) {
  for (const value of values) {
    const direct = text(value);
    if (direct) return direct;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nested = text(
        value.url,
        value.audio,
        value.recording,
        value.sample,
        value.preview,
        value.link,
        value.src
      );
      if (nested) return nested;
    }
  }
  return '';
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
    previewUrl: sampleUrl(
      raw.recording,
      raw.recordingUrl,
      raw.recording_url,
      raw.preview_url,
      raw.previewUrl,
      raw.previewAudio,
      raw.preview_audio,
      raw.sample_url,
      raw.sampleUrl,
      raw.sample_audio,
      raw.sampleAudio,
      raw.audio_url,
      raw.audioUrl,
      raw.demo_url,
      raw.demoUrl,
      raw.audio,
      raw.audioFile,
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

/** Fetch standard (Cascaded-compatible) voices from DialNexa for preview and selection. */
export async function fetchDialnexaVoices(apiKey, { env = process.env } = {}) {
  const key = text(apiKey);
  if (!key) {
    throw fail('Enter the DialNexa API key before loading voices.', 400);
  }

  const base = text(env?.DIALNEXA_API_BASE) || DIALNEXA_API_BASE;
  const voices = [];
  const seen = new Set();

  for (let page = 1; page <= 10; page += 1) {
    const path = `${DIALNEXA_VOICES_PATH}?page=${page}&limit=${DIALNEXA_VOICES_PAGE_LIMIT}`;
    const payload = await requestDialnexaVoices(base, path, key);
    const batch = normalizeDialnexaVoiceList(payload);
    for (const voice of batch) {
      if (seen.has(voice.id)) continue;
      seen.add(voice.id);
      voices.push(voice);
    }
    if (batch.length < DIALNEXA_VOICES_PAGE_LIMIT) break;
  }

  return {
    voices,
    count: voices.length,
    source: 'standard',
  };
}

/**
 * Resolve a voice ID against the standard (Cascaded-compatible) catalogue.
 * If the saved/selected voice is from `/v1/voices/s2s`, fall back to a standard
 * voice (preferring ElevenLabs or Cartesia) so agent provisioning succeeds.
 */
export async function resolveCompatibleDialnexaVoice(apiKey, voiceId, { env = process.env } = {}) {
  const { voices } = await fetchDialnexaVoices(apiKey, { env });
  const wanted = text(voiceId);
  const exact = voices.find((voice) => voice.id === wanted);
  if (exact) return { voice: exact, replaced: false, voices };
  const preferred = voices.find((voice) =>
    ['elevenlabs', 'cartesia'].includes(String(voice.provider || '').toLowerCase())
  );
  const fallback = preferred || voices[0] || null;
  return { voice: fallback, replaced: Boolean(fallback), voices };
}

/** Decrypt and return the account's saved DialNexa API key, or '' if none. */
export async function resolveSavedCallKey(env, { uid, email } = {}) {
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) throw fail('The cloud database is not configured on the server.', 503);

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
