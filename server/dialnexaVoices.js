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
 * Cascaded agents. DialNexa's API-key `/v1/voices` rows omit `recording`, so
 * `resolveDialnexaVoicePreview` resolves a voice's real sample MP3 on demand:
 * first from voices embedded in existing agents, otherwise via a temporary
 * unpublished draft agent that is deleted immediately (never published, never
 * called). Sample URLs are cached in memory and played directly in the browser
 * (never browser speechSynthesis). Auditioning never persists credentials or
 * touches the user's real agents.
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
export async function resolveCompatibleDialnexaVoice(apiKey, voiceId, { env = process.env, voices: knownVoices } = {}) {
  const voices = Array.isArray(knownVoices) ? knownVoices : (await fetchDialnexaVoices(apiKey, { env })).voices;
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

export const DIALNEXA_AGENTS_PATH = '/v1/agents';

const PREVIEW_TEMP_AGENT_TITLE = '__scalepods_voice_preview_tmp__';
const PREVIEW_TEMP_AGENT_PROMPT = 'You are a voice preview agent. Introduce yourself briefly.';
const PREVIEW_DEFAULT_LANGUAGE_ID = 'lang_mfgsys4f62f0vb';
const PREVIEW_DEFAULT_LLM_ID = 'llm_meqtu4wm4xh2c6';
const PREVIEW_DEFAULT_TRANSCRIBER_ID = 'trs_tr0soniox001xx';
const PREVIEW_CACHE_MAX = 300;

const previewUrlCache = new Map();
const previewInflight = new Map();

/** Clear cached preview sample URLs (used by tests). */
export function clearDialnexaVoicePreviewCache() {
  previewUrlCache.clear();
  previewInflight.clear();
}

function bareVoiceId(value) {
  const raw = text(value);
  return raw.startsWith('voice_') ? raw.slice(6) : raw;
}

function readPayloadMessage(payload) {
  if (!payload || typeof payload !== 'object') return '';
  if (typeof payload.message === 'string' && payload.message.trim()) return payload.message.trim();
  if (typeof payload.detail === 'string' && payload.detail.trim()) return payload.detail.trim();
  if (typeof payload.error === 'string' && payload.error.trim()) return payload.error.trim();
  if (payload.error && typeof payload.error === 'object' && typeof payload.error.message === 'string') {
    return payload.error.message.trim();
  }
  return '';
}

async function requestDialnexaPreviewJson(
  base,
  path,
  key,
  { method = 'GET', body, fetchImpl, timeoutMs = 20_000, action = 'load the voice preview' } = {}
) {
  const runFetch = fetchImpl || ((url, init) => fetch(url, init));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await runFetch(`${base}${path}`, {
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
      throw fail(`DialNexa took too long to ${action}. Try again.`, 504);
    }
    throw fail(`Could not reach DialNexa to ${action}.`, 502);
  } finally {
    clearTimeout(timer);
  }

  let payload = null;
  try {
    if (typeof response.text === 'function') {
      const raw = await response.text();
      payload = raw ? JSON.parse(raw) : null;
    } else if (typeof response.json === 'function') {
      payload = await response.json();
    }
  } catch {
    payload = null;
  }

  const ok = response.ok ?? (response.status >= 200 && response.status < 300);
  if (response.status === 401 || response.status === 403) {
    throw fail('DialNexa rejected that API key. Check the key and try again.', 401);
  }
  if (!ok) {
    const status = response.status >= 500 ? 502 : response.status || 502;
    throw fail(
      readPayloadMessage(payload) || `DialNexa returned ${response.status} while trying to ${action}.`,
      status
    );
  }

  return payload;
}

/**
 * Find the public sample recording URL for `targetVoiceId` inside a DialNexa
 * agent payload. Agent versions reference `voice_id: "voice_<id>"` and embed a
 * `voice` object whose `id` is unprefixed (`<id>`) and carries `recording`.
 */
function findVoiceRecording(payload, targetVoiceId) {
  const bare = bareVoiceId(targetVoiceId);
  if (!bare) return '';
  const seen = new Set();

  function visit(node, inheritedVoiceId = '') {
    if (!node || typeof node !== 'object' || seen.has(node)) return '';
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = visit(item, inheritedVoiceId);
        if (found) return found;
      }
      return '';
    }

    const ownVoiceId = text(node.voice_id, inheritedVoiceId);
    if (node.voice && typeof node.voice === 'object' && !Array.isArray(node.voice)) {
      const candidateId = text(node.voice.id, node.voice.voice_id, ownVoiceId);
      if (bareVoiceId(candidateId) === bare) {
        const url = sampleUrl(node.voice.recording, node.voice.preview_url, node.voice.previewUrl);
        if (url) return url;
      }
    }

    const directUrl = sampleUrl(
      node.recording,
      node.preview_url,
      node.previewUrl,
      node.recordingUrl,
      node.recording_url
    );
    if (directUrl) {
      const matches = [node.id, node.voice_id, ownVoiceId].some(
        (candidate) => bareVoiceId(candidate) === bare
      );
      if (matches) return directUrl;
    }

    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') {
        const found = visit(value, ownVoiceId);
        if (found) return found;
      }
    }
    return '';
  }

  return visit(payload);
}

/** On a temporary agent we just created with `voice_id`, its version's voice is the target voice. */
function findCreatedAgentVoiceRecording(payload) {
  const records = [payload?.data?.current_version, payload?.current_version, payload?.data, payload];
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    const voice = record.voice;
    if (voice && typeof voice === 'object') {
      const url = sampleUrl(voice.recording, voice.preview_url, voice.previewUrl);
      if (url) return url;
    }
  }
  return '';
}

function extractVersionDefaults(payload) {
  const seen = new Set();
  const stack = [payload];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    const languageId = text(node.language_id, node.languageId);
    const llmId = text(node.llm_id, node.llmId);
    if (languageId && llmId) {
      return {
        language_id: languageId,
        llm_id: llmId,
        transcriber_id: text(node.transcriber_id, node.transcriberId) || PREVIEW_DEFAULT_TRANSCRIBER_ID,
      };
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return {};
}

function extractCreatedAgentId(payload) {
  const candidates = [payload?.data?.agent, payload?.data, payload?.agent, payload];
  for (const record of candidates) {
    if (!record || typeof record !== 'object') continue;
    const id = text(record.id, record.agent_id);
    if (id) return id;
  }
  return '';
}

function rememberPreviewUrl(bareId, previewUrl) {
  if (previewUrlCache.size >= PREVIEW_CACHE_MAX) {
    const oldestKey = previewUrlCache.keys().next().value;
    if (oldestKey !== undefined) previewUrlCache.delete(oldestKey);
  }
  previewUrlCache.set(bareId, previewUrl);
}

async function createPreviewSample(apiKey, voiceId, { base, fetchImpl, agentsPayload }) {
  const defaults = extractVersionDefaults(agentsPayload);
  const agentVoiceId = voiceId.startsWith('voice_') ? voiceId : `voice_${bareVoiceId(voiceId)}`;
  const createBody = {
    title: PREVIEW_TEMP_AGENT_TITLE,
    agent_type: 'Single_Prompt_Agent',
    pipeline_type: 'Cascaded',
    language_id: defaults.language_id || PREVIEW_DEFAULT_LANGUAGE_ID,
    voice_id: agentVoiceId,
    llm_id: defaults.llm_id || PREVIEW_DEFAULT_LLM_ID,
    transcriber_id: defaults.transcriber_id || PREVIEW_DEFAULT_TRANSCRIBER_ID,
    system_prompt_text: PREVIEW_TEMP_AGENT_PROMPT,
    prompt_text: PREVIEW_TEMP_AGENT_PROMPT,
    is_published: false,
  };

  const created = await requestDialnexaPreviewJson(base, DIALNEXA_AGENTS_PATH, apiKey, {
    method: 'POST',
    body: createBody,
    fetchImpl,
    action: 'prepare the voice sample',
  });
  const tempId = extractCreatedAgentId(created);

  try {
    let previewUrl = findVoiceRecording(created, voiceId) || findCreatedAgentVoiceRecording(created);
    if (!previewUrl && tempId) {
      try {
        const detail = await requestDialnexaPreviewJson(
          base,
          `${DIALNEXA_AGENTS_PATH}/${encodeURIComponent(tempId)}`,
          apiKey,
          { fetchImpl, action: 'read the voice sample' }
        );
        previewUrl = findVoiceRecording(detail, voiceId) || findCreatedAgentVoiceRecording(detail);
      } catch {
        // Fall through to the missing-sample error below; finally still deletes tempId.
      }
    }
    if (!previewUrl) {
      throw fail('DialNexa did not return a sample recording for this voice.', 502);
    }
    return previewUrl;
  } finally {
    if (tempId) {
      try {
        await requestDialnexaPreviewJson(
          base,
          `${DIALNEXA_AGENTS_PATH}/${encodeURIComponent(tempId)}`,
          apiKey,
          { method: 'DELETE', fetchImpl, action: 'clean up the temporary preview agent' }
        );
      } catch (cleanupError) {
        console.warn(
          'dialnexa voice preview: could not delete temporary preview agent',
          tempId,
          cleanupError?.message || cleanupError
        );
      }
    }
  }
}

/**
 * Resolve a real DialNexa sample MP3 URL for a standard catalogue voice.
 * Never uses S2S voices or browser speechSynthesis, never mutates existing
 * agents, and caches resolved URLs so repeat previews never re-create drafts.
 */
export async function resolveDialnexaVoicePreview(
  apiKey,
  voiceId,
  { env = process.env, fetchImpl } = {}
) {
  const key = text(apiKey);
  if (!key) throw fail('Enter the DialNexa API key before previewing voices.', 400);
  const wanted = text(voiceId);
  const bare = bareVoiceId(wanted);
  if (!bare) throw fail('Choose a voice to preview.', 400);

  const cached = previewUrlCache.get(bare);
  if (cached) return { voiceId: wanted, previewUrl: cached };

  const inflightKey = `${key}:${bare}`;
  if (previewInflight.has(inflightKey)) {
    const previewUrl = await previewInflight.get(inflightKey);
    return { voiceId: wanted, previewUrl };
  }

  const task = (async () => {
    const base = text(env?.DIALNEXA_API_BASE) || DIALNEXA_API_BASE;
    let agentsPayload = null;
    try {
      agentsPayload = await requestDialnexaPreviewJson(
        base,
        `${DIALNEXA_AGENTS_PATH}?limit=50`,
        key,
        { fetchImpl, action: 'load agents for voice preview' }
      );
    } catch (error) {
      if (error?.status === 401) throw error;
      agentsPayload = null;
    }

    const existingSample = agentsPayload ? findVoiceRecording(agentsPayload, wanted) : '';
    if (existingSample) {
      rememberPreviewUrl(bare, existingSample);
      return existingSample;
    }

    const createdSample = await createPreviewSample(key, wanted, {
      base,
      fetchImpl,
      agentsPayload,
    });
    rememberPreviewUrl(bare, createdSample);
    return createdSample;
  })();

  previewInflight.set(inflightKey, task);
  try {
    const previewUrl = await task;
    return { voiceId: wanted, previewUrl };
  } finally {
    previewInflight.delete(inflightKey);
  }
}

const PREVIEW_AUDIO_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Download the resolved DialNexa sample MP3 bytes on the server so they can be
 * served to the browser as `audio/mpeg` (some providers serve MP3s as
 * `text/plain` + `nosniff`, which browsers refuse to play in `<audio>`).
 * Only URLs returned by DialNexa's own API are fetched — never a client URL.
 */
export async function fetchDialnexaVoicePreviewAudio(
  apiKey,
  voiceId,
  { env = process.env, fetchImpl } = {}
) {
  const { previewUrl } = await resolveDialnexaVoicePreview(apiKey, voiceId, { env, fetchImpl });
  let parsed;
  try {
    parsed = new URL(previewUrl);
  } catch {
    throw fail('DialNexa returned an invalid voice sample URL.', 502);
  }
  if (parsed.protocol !== 'https:') {
    throw fail('DialNexa returned an insecure voice sample URL.', 502);
  }

  const runFetch = fetchImpl || ((url, init) => fetch(url, init));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);

  let response;
  try {
    response = await runFetch(previewUrl, {
      method: 'GET',
      headers: { Accept: 'audio/mpeg,audio/*;q=0.9,*/*;q=0.5' },
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw fail('DialNexa took too long to stream the voice sample. Try again.', 504);
    }
    throw fail('Could not download the DialNexa voice sample.', 502);
  } finally {
    clearTimeout(timer);
  }

  const ok = response.ok ?? (response.status >= 200 && response.status < 300);
  if (!ok) {
    throw fail(`DialNexa voice sample returned ${response.status}.`, 502);
  }

  const arrayBuffer = await response.arrayBuffer();
  const audio = Buffer.from(arrayBuffer);
  if (!audio.length) {
    throw fail('DialNexa returned an empty voice sample.', 502);
  }
  if (audio.length > PREVIEW_AUDIO_MAX_BYTES) {
    throw fail('The DialNexa voice sample is too large to preview.', 502);
  }

  return { audio, previewUrl };
}
