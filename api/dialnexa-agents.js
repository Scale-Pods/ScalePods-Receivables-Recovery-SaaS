/**
 * DialNexa agents for the Voice Calls channel.
 *
 * GET  /api/dialnexa-agents?uid=...&email=...
 *      Lists the agents in the account's DialNexa workspace using the saved key.
 * GET  /api/dialnexa-agents?uid=...&email=...&id=...
 *      Loads one agent's details using the saved key.
 * POST /api/dialnexa-agents  { uid, email, apiKey?, id? }
 *      Same as above but prefers a key the user just entered. The key is used
 *      only for this request and is never persisted.
 * POST /api/dialnexa-agents { uid, email, apiKey?, action: 'create'|'sync', config?, id? }
 *      Creates a dedicated `agent_defined` agent, or GETs then PATCHes an agent
 *      with `is_published: true` and all DialNexa guardrails enforced.
 * PATCH /api/dialnexa-agents { uid, email, apiKey?, id, version_number, voice_id?, language_id? }
 *      Updates an agent draft (for example its voice) through
 *      PATCH https://api.dialnexa.com/v1/agents/{id}. When `action: 'publish'`
 *      or full agent config fields are supplied, resolves the draft version via
 *      GET first and publishes with `is_published: true`.
 *
 * Credentials are saved only through POST /api/call-credentials (existing flow).
 */

import {
  fetchDialnexaAgent,
  fetchDialnexaAgents,
  fetchSavedDialnexaAgent,
  fetchSavedDialnexaAgents,
  resolveDialnexaAgentKey,
  updateDialnexaAgent,
} from '../server/dialnexaAgents.js';
import {
  assignDialnexaAgentPhoneNumber,
  createDialnexaAgent,
  enableDialnexaSharedOutbound,
  provisionDialnexaReceivablesAgents,
  syncAndPublishDialnexaAgent,
} from '../server/dialnexaClient.js';
import {
  findCredentialRow,
  getCredentialsSupabaseClient,
} from '../server/aiCredentials.js';
import {
  parseStoredCallAgentNames,
  parseStoredCallVoices,
  serializeCallVoices,
} from '../server/callCredentials.js';

const FULL_CONFIG_KEYS = [
  'config',
  'action',
  'welcome_message',
  'welcomeMessage',
  'greeting',
  'boosted_keywords',
  'boostedKeywords',
  'system_prompt_text',
  'systemPrompt',
  'prompt_text',
  'is_published',
  'isPublished',
  'publish',
  'end_call_on_silence_sec',
  'endCallOnSilenceSec',
  'ring_duration_sec',
  'ringDurationSec',
  'max_call_duration_sec',
  'maxCallDurationSec',
  'reminder_message_interval',
  'reminderMessageInterval',
  'outbound_phone_numbers',
  'outboundPhoneNumbers',
  'post_call_analysis',
  'postcallanalysis',
  'dynamic_variables',
  'dynamicVariables',
  'functions',
  'title',
  'name',
  'description',
  'phone_number_id',
  'phoneNumberId',
];

function hasFullConfig(payload) {
  return FULL_CONFIG_KEYS.some((key) => payload[key] !== undefined);
}

async function maybeAssignPhoneNumber(key, agentId, payload, env) {
  const phoneNumberId = String(payload.phone_number_id ?? payload.phoneNumberId ?? '').trim();
  if (!agentId || !phoneNumberId) return null;

  // Enable shared outbound so multiple agents (e.g. reminder + followup) can use the same number.
  try {
    await enableDialnexaSharedOutbound(key, phoneNumberId, { env });
  } catch (error) {
    console.warn('dialnexa-agents: could not enable shared outbound:', error?.message || error);
  }

  await assignDialnexaAgentPhoneNumber(
    key,
    agentId,
    { phoneNumberId, direction: 'outbound', move: true },
    { env }
  );
  return { phoneNumberId, direction: 'outbound' };
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 100_000) {
        reject(new Error('Request body too large.'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);
  if (req.readableEnded) return '';
  return readBody(req);
}

function readQuery(req) {
  try {
    return new URL(req.url || '/', 'http://localhost').searchParams;
  } catch {
    return new URLSearchParams();
  }
}

function identity(input) {
  const uid = String(input.uid ?? input.customer_uid ?? input.customerUid ?? input.userId ?? '').trim();
  const email = String(input.email ?? input.userEmail ?? '').trim();
  return { uid, email };
}

function errorResponse(res, error) {
  const message = error?.message || 'Could not load DialNexa agents.';
  const status = Number.isInteger(error?.status) ? error.status : /not configured/i.test(message) ? 503 : 400;
  console.error('dialnexa-agents:', message);
  sendJson(res, status, { success: false, error: message });
}

export default async function handler(req, res, env = process.env) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method === 'GET') {
    const query = readQuery(req);
    const agentId = String(query.get('id') ?? '').trim();

    try {
      if (agentId) {
        const result = await fetchSavedDialnexaAgent(
          env,
          identity({ uid: query.get('uid'), email: query.get('email') }),
          agentId
        );
        sendJson(res, 200, { success: true, ...result });
      } else {
        const result = await fetchSavedDialnexaAgents(
          env,
          identity({ uid: query.get('uid'), email: query.get('email') })
        );
        sendJson(res, 200, { success: true, ...result });
      }
    } catch (error) {
      errorResponse(res, error);
    }
    return;
  }

  if (req.method === 'POST') {
    let payload;
    try {
      payload = JSON.parse((await readJsonBody(req)) || '{}');
    } catch {
      sendJson(res, 400, { success: false, error: 'Invalid JSON body.' });
      return;
    }

    const { uid, email } = identity(payload);
    const agentId = String(payload.id ?? payload.agentId ?? payload.agent_id ?? '').trim();
    const apiKey = String(payload.apiKey ?? payload.api_key ?? payload.callKey ?? '').trim();
    const action = String(payload.action ?? '').trim().toLowerCase();

    try {
      const key = await resolveDialnexaAgentKey(env, { uid, email }, apiKey);

      if (action === 'create') {
        const config = payload.config && typeof payload.config === 'object' ? payload.config : payload;
        const result = await createDialnexaAgent(key, config, { env });
        const assignment = await maybeAssignPhoneNumber(key, result.agent?.id, payload, env).catch((error) => {
          console.warn('dialnexa-agents: phone assignment failed:', error?.message || error);
          return null;
        });
        sendJson(res, 200, { success: true, ...result, ...(assignment ? { phoneAssignment: assignment } : {}) });
        return;
      }

      if (action === 'provision') {
        const followupVoiceInput =
          payload.followupVoice ?? payload.followup_voice ?? payload.voices?.followup;
        const reminderVoiceInput =
          payload.reminderVoice ?? payload.reminder_voice ?? payload.voices?.reminder;
        const result = await provisionDialnexaReceivablesAgents(
          key,
          {
            ...payload,
            voiceId: payload.voiceId ?? payload.voice_id ?? payload.voice?.id,
            followupVoiceId:
              payload.followupVoiceId ??
              payload.followup_voice_id ??
              followupVoiceInput?.id ??
              payload.voiceId ??
              payload.voice_id ??
              payload.voice?.id,
            reminderVoiceId:
              payload.reminderVoiceId ??
              payload.reminder_voice_id ??
              reminderVoiceInput?.id ??
              payload.voiceId ??
              payload.voice_id ??
              payload.voice?.id,
            followupVoiceName: payload.followupVoiceName ?? followupVoiceInput?.name,
            reminderVoiceName: payload.reminderVoiceName ?? reminderVoiceInput?.name,
            followupAgentName:
              payload.followupAgentName ??
              payload.followup_agent_name ??
              payload.agentNames?.followup,
            reminderAgentName:
              payload.reminderAgentName ??
              payload.reminder_agent_name ??
              payload.agentNames?.reminder,
            callingNumber: payload.callingNumber ?? payload.phoneNumber ?? payload.phone_number,
            phoneNumberId: payload.phoneNumberId ?? payload.phone_number_id,
            followupPrompt: payload.followupPrompt ?? payload.call_followupprompt ?? payload.callFollowupPrompt,
            reminderPrompt: payload.reminderPrompt ?? payload.call_reminderprompt ?? payload.callReminderPrompt,
            welcomeMessage: payload.welcomeMessage ?? payload.welcome_message,
            systemPromptText: payload.systemPromptText ?? payload.system_prompt_text,
            webhookUrl: payload.webhookUrl ?? payload.webhook_url,
            webhookSecret: payload.webhookSecret ?? payload.webhook_secret,
          },
          { env }
        );

        // Persist agent IDs like the n8n flow (but never store plaintext key).
        try {
          const supabase = getCredentialsSupabaseClient(env);
          if (supabase) {
            const row = await findCredentialRow(supabase, { uid, email });
            if (row?.id) {
              const storedVoices = parseStoredCallVoices(row.call_voice);
              const fallbackName = (id) => String(id || '').trim();
              const nextFollowupVoice =
                result.resolvedFollowupVoice ||
                followupVoiceInput ||
                storedVoices.followup ||
                (result.followupVoiceId
                  ? { id: result.followupVoiceId, name: fallbackName(result.followupVoiceId) }
                  : null);
              const nextReminderVoice =
                result.resolvedReminderVoice ||
                reminderVoiceInput ||
                storedVoices.reminder ||
                (result.reminderVoiceId
                  ? { id: result.reminderVoiceId, name: fallbackName(result.reminderVoiceId) }
                  : null);
              const storedNames = parseStoredCallAgentNames(row.call_voice);
              const nextAgentNames = {
                followup: result.agentNames?.followup || storedNames.followup,
                reminder: result.agentNames?.reminder || storedNames.reminder,
              };
              const serializedVoices = serializeCallVoices({
                followup: nextFollowupVoice,
                reminder: nextReminderVoice,
                agentNames: nextAgentNames,
              });
              const update = {
                ...(result.followupAgentId ? { call_agent_followup: result.followupAgentId } : {}),
                ...(result.reminderAgentId ? { call_agent_reminder: result.reminderAgentId } : {}),
                ...(serializedVoices ? { call_voice: serializedVoices } : {}),
              };
              if (Object.keys(update).length) {
                const { error } = await supabase.from('Credentials').update(update).eq('id', row.id);
                if (error) {
                  // Columns may not exist in older schemas; non-fatal.
                  console.warn('dialnexa-agents: could not persist provisioned agent IDs:', error.message);
                }
              }
            }
          }
        } catch (persistError) {
          console.warn('dialnexa-agents: could not persist provisioned agent IDs:', persistError?.message || persistError);
        }

        sendJson(res, 200, { success: true, ...result });
        return;
      }

      if (action === 'sync' || action === 'publish') {
        if (!agentId) {
          sendJson(res, 400, { success: false, error: 'Choose an agent to sync or publish.' });
          return;
        }
        const config = payload.config && typeof payload.config === 'object' ? payload.config : payload;
        const result = await syncAndPublishDialnexaAgent(key, agentId, config, { env });
        const assignment = await maybeAssignPhoneNumber(key, agentId, payload, env).catch((error) => {
          console.warn('dialnexa-agents: phone assignment failed:', error?.message || error);
          return null;
        });
        sendJson(res, 200, { success: true, ...result, ...(assignment ? { phoneAssignment: assignment } : {}) });
        return;
      }

      if (agentId) {
        const result = await fetchDialnexaAgent(key, agentId, { env });
        sendJson(res, 200, { success: true, ...result });
      } else {
        const result = await fetchDialnexaAgents(key, { env });
        sendJson(res, 200, { success: true, ...result });
      }
    } catch (error) {
      errorResponse(res, error);
    }
    return;
  }

  if (req.method === 'PATCH') {
    let payload;
    try {
      payload = JSON.parse((await readJsonBody(req)) || '{}');
    } catch {
      sendJson(res, 400, { success: false, error: 'Invalid JSON body.' });
      return;
    }

    const { uid, email } = identity(payload);
    const agentId = String(payload.id ?? payload.agentId ?? payload.agent_id ?? '').trim();
    const apiKey = String(payload.apiKey ?? payload.api_key ?? payload.callKey ?? '').trim();
    const action = String(payload.action ?? '').trim().toLowerCase();
    const versionNumber = payload.version_number ?? payload.versionNumber;
    const voiceId = payload.voice_id ?? payload.voiceId;
    const languageId = payload.language_id ?? payload.languageId;

    try {
      const key = await resolveDialnexaAgentKey(env, { uid, email }, apiKey);

      if (action === 'publish' || action === 'sync' || hasFullConfig(payload)) {
        const config = payload.config && typeof payload.config === 'object' ? payload.config : payload;
        const result = await syncAndPublishDialnexaAgent(key, agentId, config, { env });
        const assignment = await maybeAssignPhoneNumber(key, agentId, payload, env).catch((error) => {
          console.warn('dialnexa-agents: phone assignment failed:', error?.message || error);
          return null;
        });
        sendJson(res, 200, { success: true, ...result, ...(assignment ? { phoneAssignment: assignment } : {}) });
        return;
      }

      const result = await updateDialnexaAgent(
        key,
        agentId,
        { version_number: versionNumber, voice_id: voiceId, language_id: languageId },
        { env }
      );
      sendJson(res, 200, { success: true, ...result });
    } catch (error) {
      errorResponse(res, error);
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, PATCH, OPTIONS');
  sendJson(res, 405, { success: false, error: 'Method not allowed.' });
}
