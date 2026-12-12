/**
 * DialNexa agent catalogue for the Voice Calls channel.
 *
 * Agents are listed with GET /v1/agents and a single agent is loaded with
 * GET /v1/agents/{id}. Both calls use the account's DialNexa API key (the one
 * just entered, or the encrypted `call_key` already stored on the account).
 *
 * Listing and viewing details never persists anything: the key and the chosen
 * agent are only written when Voice Calls is finalized (see callCredentials.js).
 */

import {
  DIALNEXA_API_BASE,
  resolveSavedCallKey,
} from './dialnexaVoices.js';

export const DIALNEXA_AGENTS_PATH = '/v1/agents';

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

function nestedObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/**
 * A detail response may be the agent itself or an envelope (`agent`, `data`,
 * `result`, `item`). Unwrap it so callers always see the agent record.
 */
function unwrapAgent(payload) {
  if (!nestedObject(payload)) return null;

  for (const key of ['agent', 'data', 'result', 'item']) {
    const candidate = nestedObject(payload[key]);
    if (candidate) return candidate;
  }

  return payload;
}

/**
 * Pick the version that the agent currently uses. DialNexa returns a
 * `current_version` object plus a `versions` history; older workspaces may only
 * return one of the two, so try each source before falling back to the newest
 * version number.
 */
function currentAgentVersion(record) {
  const versions = Array.isArray(record.versions)
    ? record.versions.filter((version) => nestedObject(version))
    : [];

  const currentNumber = text(record.current_version_number);
  if (currentNumber) {
    const match = versions.find((version) => text(version.version_number) === currentNumber);
    if (match) return match;
  }

  const current = nestedObject(record.current_version);
  if (current) return current;

  if (versions.length) {
    return versions.reduce((best, version) => {
      const value = Number(text(version.version_number)) || 0;
      const bestValue = Number(text(best.version_number)) || 0;
      return value > bestValue ? version : best;
    }, versions[0]);
  }

  return null;
}

/**
 * Reduce a raw DialNexa agent to the fields the dashboard shows, while keeping
 * the full record in `raw` for anyone who needs the provider-specific data.
 *
 * The public agent object itself only carries ids and timestamps. The display
 * name, voice, language, model and prompts live on the current version, so
 * those are lifted to the top level here.
 */
export function normalizeDialnexaAgent(raw) {
  const record = unwrapAgent(raw);
  if (!record) return null;

  const id = text(record.id, record.agent_id, record.agentId, record.uuid, record.slug);
  if (!id) return null;

  const version = currentAgentVersion(record);
  const versionList = Array.isArray(record.versions)
    ? record.versions.filter((entry) => nestedObject(entry))
    : [];
  const voice =
    nestedObject(version?.voice) ||
    nestedObject(record.voice) ||
    nestedObject(record.voiceConfig) ||
    nestedObject(record.voice_config) ||
    nestedObject(record.voice_settings);
  const language = nestedObject(version?.language) || nestedObject(record.language);
  const llm = nestedObject(version?.llm) || nestedObject(record.llm);

  const name =
    text(
      version?.title,
      version?.name,
      record.name,
      record.agent_name,
      record.agentName,
      record.displayName,
      record.display_name,
      record.title,
      record.label
    ) || id;

  // DialNexa keeps the live version published while the current version holds
  // unpublished edits (is_published: false). An agent is live if any version is
  // published, so check the history instead of only the current version.
  const anyPublishedVersion = versionList.some((entry) => entry.is_published === true);
  const published =
    typeof version?.is_published === 'boolean'
      ? version.is_published || anyPublishedVersion
      : anyPublishedVersion
        ? true
        : undefined;

  const status =
    text(record.status, record.state) ||
    (record.is_deleted === true
      ? 'deleted'
      : published === true
        ? 'published'
        : published === false
          ? 'draft'
          : '');

  return {
    id,
    name,
    description: text(
      version?.description,
      record.description,
      record.summary,
      record.role,
      record.tagline
    ),
    status,
    published,
    pipeline: text(
      record.pipeline_type,
      record.pipelineType,
      record.pipeline,
      record.mode
    ),
    agentType: text(record.agent_type, record.agentType, record.type),
    versionNumber: text(record.current_version_number, version?.version_number),
    voice: text(voice?.name, record.voice_name, record.voiceName, record.voice_id, record.voiceId),
    voiceId: text(voice?.id, record.voice_id, record.voiceId),
    voiceProvider: text(voice?.provider, voice?.provider_id),
    voiceGender: text(voice?.gender),
    voiceAccent: text(
      voice?.accent,
      version?.speech_to_speech_english_accent,
      record.accent
    ),
    voicePreviewUrl: text(
      voice?.recording,
      record.voice_preview_url,
      record.voicePreviewUrl
    ),
    language: text(language?.name, record.language_name, record.voice_language, record.language),
    languageCode: text(language?.code),
    llm: text(llm?.name, record.llm_name, record.llmName),
    llmProvider: text(llm?.provider),
    systemPrompt: text(version?.system_prompt_text, version?.prompt_text),
    welcomeMessage: text(version?.welcome_message),
    updatedAt: text(
      record.updatedAt,
      record.updated_at,
      record.modified_at,
      record.modifiedAt,
      version?.updatedAt
    ),
    raw: record,
  };
}

/**
 * Collect agent arrays from the common paginated envelopes. The list endpoint
 * is documented as an array, but some workspaces wrap it in `data`, `agents`,
 * `items`, etc.
 */
export function normalizeDialnexaAgentList(payload) {
  let rows = payload;

  if (nestedObject(rows)) {
    const record = rows;
    for (const key of ['agents', 'data', 'items', 'results', 'records', 'list', 'objects']) {
      const value = record[key];
      if (Array.isArray(value)) {
        rows = value;
        break;
      }
      if (nestedObject(value)) {
        const nested = normalizeDialnexaAgentList(value);
        if (nested.length) return nested;
      }
    }
  }

  if (!Array.isArray(rows)) return [];

  const seen = new Set();
  const agents = [];
  for (const row of rows) {
    const agent = normalizeDialnexaAgent(row);
    if (!agent || seen.has(agent.id)) continue;
    seen.add(agent.id);
    agents.push(agent);
  }
  return agents;
}

async function requestDialnexaAgent(
  path,
  apiKey,
  { env = process.env, action = 'load agents', method = 'GET', body } = {}
) {
  const key = text(apiKey);
  if (!key) {
    throw fail(`Enter the DialNexa API key before ${action}.`, 400);
  }

  const base = text(env?.DIALNEXA_API_BASE) || DIALNEXA_API_BASE;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  let response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw fail('DialNexa took too long to respond. Try again.', 504);
    }
    throw fail(`Could not reach DialNexa to ${action}.`, 502);
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 401) {
    throw fail('DialNexa rejected that API key. Check the key and try again.', 401);
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // Some errors return an empty/non-JSON body; fall back to the status.
  }

  if (!response.ok) {
    const message = text(
      payload?.message,
      payload?.error?.message,
      payload?.error,
      payload?.detail
    );
    throw fail(
      message || `DialNexa returned ${response.status} while trying to ${action}.`,
      response.status === 404 ? 404 : response.status >= 500 ? 502 : 400
    );
  }

  return payload;
}

/** List every agent in the API key's DialNexa workspace. */
export async function fetchDialnexaAgents(apiKey, { env = process.env } = {}) {
  const payload = await requestDialnexaAgent(DIALNEXA_AGENTS_PATH, apiKey, {
    env,
    action: 'load agents',
  });
  const agents = normalizeDialnexaAgentList(payload);
  return { agents, count: agents.length };
}

/** Load one agent's full configuration by id. */
export async function fetchDialnexaAgent(apiKey, id, { env = process.env } = {}) {
  const agentId = text(id);
  if (!agentId) {
    throw fail('Choose an agent before loading its details.', 400);
  }

  const payload = await requestDialnexaAgent(
    `${DIALNEXA_AGENTS_PATH}/${encodeURIComponent(agentId)}`,
    apiKey,
    { env, action: 'load agent details' }
  );

  const agent = normalizeDialnexaAgent(payload);
  if (!agent) {
    throw fail('DialNexa did not return any details for that agent.', 502);
  }
  return { agent };
}

/**
 * Update an agent draft through PATCH /v1/agents/{id}.
 *
 * DialNexa wants `version_number` as a whole JSON number even though the API
 * returns it as a string. Only the fields passed in are sent, so a voice change
 * keeps every other agent setting intact.
 */
export async function updateDialnexaAgent(apiKey, id, updates = {}, { env = process.env } = {}) {
  const agentId = text(id);
  if (!agentId) {
    throw fail('Choose an agent before updating it.', 400);
  }

  const versionNumber = Number(updates.version_number ?? updates.versionNumber);
  if (!Number.isInteger(versionNumber) || versionNumber < 0) {
    throw fail('The agent version number is missing or invalid.', 400);
  }

  const voiceId = text(updates.voice_id, updates.voiceId);
  const languageId = text(updates.language_id, updates.languageId);
  const body = {
    version_number: versionNumber,
    ...(voiceId ? { voice_id: voiceId } : {}),
    ...(languageId ? { language_id: languageId } : {}),
  };

  if (!voiceId && !languageId) {
    throw fail('Nothing to update on that agent.', 400);
  }

  const payload = await requestDialnexaAgent(
    `${DIALNEXA_AGENTS_PATH}/${encodeURIComponent(agentId)}`,
    apiKey,
    { env, action: 'update the agent', method: 'PATCH', body }
  );

  const agent = normalizeDialnexaAgent(payload) || null;
  return { agent, raw: payload };
}

/** List agents using the key already stored on the account. */
export async function fetchSavedDialnexaAgents(env, identity = {}) {
  const key = await resolveSavedCallKey(env, identity);
  if (!key) {
    throw fail('No DialNexa API key is saved for this account. Add one first.', 400);
  }
  return fetchDialnexaAgents(key, { env });
}

/** Load one agent using the key already stored on the account. */
export async function fetchSavedDialnexaAgent(env, identity = {}, id) {
  const key = await resolveSavedCallKey(env, identity);
  if (!key) {
    throw fail('No DialNexa API key is saved for this account. Add one first.', 400);
  }
  return fetchDialnexaAgent(key, id, { env });
}

/** Update one agent using the key already stored on the account. */
export async function updateSavedDialnexaAgent(env, identity = {}, id, updates = {}) {
  const key = await resolveSavedCallKey(env, identity);
  if (!key) {
    throw fail('No DialNexa API key is saved for this account. Add one first.', 400);
  }
  return updateDialnexaAgent(key, id, updates, { env });
}

/** Use the submitted key for this request, otherwise fall back to the saved key. */
export async function resolveDialnexaAgentKey(env, identity, apiKey) {
  const submitted = text(apiKey);
  if (submitted) return submitted;
  return resolveSavedCallKey(env, identity);
}
