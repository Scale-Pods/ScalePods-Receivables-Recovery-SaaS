/**
 * DialNexa entity outbound call dispatch.
 *
 * POST /api/dialnexa-call
 *   {
 *     uid, email, apiKey?,
 *     entityId?,                 // recovery_outreach row id (for correlation)
 *     agentId?,                  // create an agent_defined agent when missing
 *     agentConfig?,              // sanitized against DialNexa guardrails
 *     phoneNumber,               // recipient (normalized to E.164)
 *     countryISO?,
 *     phoneNumberId?,            // DialNexa outbound phone_number_id
 *     dynamicVariables?,
 *     metadata?,
 *     isTestCall?                // true marks metadata.is_test_call
 *   }
 *
 * Agent lifecycle uses POST /v1/agents or GET + PATCH (is_published: true)
 * before POST /v1/calls, so the latest voice/prompt/greeting is live.
 * Credentials remain in Credentials.call_key; entity call results are saved by
 * /api/voice/webhook into the existing recovery_outreach.call_N_* columns.
 */

import {
  createDialnexaAgent,
  formatE164PhoneNumber,
  placeDialnexaCall,
  resolveDialnexaCredential,
  syncAndPublishDialnexaAgent,
} from '../server/dialnexaClient.js';
import { firstCallPhoneNumber } from '../src/lib/callPhoneNumber.mjs';
import { findCredentialRow, getCredentialsSupabaseClient } from '../server/aiCredentials.js';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);
  if (req.readableEnded) return '';
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 200_000) {
        reject(new Error('Request body too large.'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function identity(input) {
  const uid = String(input.uid ?? input.customer_uid ?? input.customerUid ?? input.userId ?? '').trim();
  const email = String(input.email ?? input.userEmail ?? '').trim();
  return { uid, email };
}

function objectValue(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/** Resolve the outbound phone_number_id from the request or saved calling number. */
async function resolvePhoneNumberId(env, identityData, { phoneNumberId, apiKey } = {}) {
  const explicit = String(phoneNumberId ?? '').trim();
  if (explicit) return explicit;
  if (apiKey) return '';

  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) return '';
  const row = await findCredentialRow(supabase, identityData);
  const saved = firstCallPhoneNumber(row?.['Call_PhNo']);
  return formatE164PhoneNumber(saved) || '';
}

async function persistEntityAgentMapping(env, entityId, { agentId, versionNumber, phoneNumberId, config }) {
  if (!entityId || !/^\d+$/.test(String(entityId))) return;
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) return;

  const mapping = {
    ...(agentId ? { dialnexa_agent_id: String(agentId) } : {}),
    ...(versionNumber !== undefined ? { dialnexa_agent_version: Number(versionNumber) } : {}),
    ...(phoneNumberId ? { phone_number_id: phoneNumberId } : {}),
    ...(config ? { voice_call_config: config } : {}),
  };
  if (!Object.keys(mapping).length) return;

  const { error } = await supabase
    .from('recovery_outreach')
    .update(mapping)
    .eq('id', entityId);
  if (error) console.warn('dialnexa-call: entity mapping columns unavailable:', error.message);
}

export default async function handler(req, res, env = process.env) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    sendJson(res, 405, { success: false, error: 'Method not allowed.' });
    return;
  }

  let payload;
  try {
    payload = JSON.parse((await readJsonBody(req)) || '{}');
  } catch {
    sendJson(res, 400, { success: false, error: 'Invalid JSON body.' });
    return;
  }

  const identityData = identity(payload);
  const apiKey = String(payload.apiKey ?? payload.api_key ?? '').trim();
  const entityId = String(payload.entityId ?? payload.entity_id ?? payload.rowId ?? '').trim();
  const requestedAgentId = String(payload.agentId ?? payload.agent_id ?? '').trim();
  const agentConfig = objectValue(payload.agentConfig ?? payload.agent_config ?? payload.config) || {};
  const phoneNumber = payload.phoneNumber ?? payload.phone_number;
  const countryISO = String(payload.countryISO ?? payload.country_iso ?? '').trim();
  const dynamicVariables = payload.dynamicVariables ?? payload.dynamic_variables;
  const metadata = { ...(objectValue(payload.metadata) || {}) };
  const isTestCall = payload.isTestCall ?? payload.is_test_call ?? false;

  if (!identityData.uid && !identityData.email && !apiKey) {
    sendJson(res, 400, { success: false, error: 'uid/email or an apiKey is required.' });
    return;
  }
  if (!formatE164PhoneNumber(phoneNumber, countryISO)) {
    sendJson(res, 400, {
      success: false,
      error: 'Enter a valid recipient phone number in E.164 format (for example +919876543210).',
    });
    return;
  }

  try {
    const credential = await resolveDialnexaCredential(env, identityData, { apiKey });
    if (!credential.apiKey) {
      throw Object.assign(
        new Error('No DialNexa API key is saved for this account. Add one in Voice Calls setup first.'),
        { status: 400 }
      );
    }

    const phoneNumberId =
      String(payload.phoneNumberId ?? payload.phone_number_id ?? '').trim() ||
      (await resolvePhoneNumberId(env, identityData, { apiKey }));

    // Create a dedicated agent when none is linked, otherwise GET + PATCH with
    // is_published: true so outbound calls use the latest configuration.
    let agentId = requestedAgentId;
    let agentVersionNumber = payload.agentVersionNumber ?? payload.agent_version_number;
    let agentResult = null;
    if (Object.keys(agentConfig).length || !agentId) {
      agentResult = agentId
        ? await syncAndPublishDialnexaAgent(credential.apiKey, agentId, agentConfig, { env })
        : await createDialnexaAgent(credential.apiKey, agentConfig, { env });
      agentId = agentResult.agent?.id || agentId;
      agentVersionNumber = agentResult.versionNumber ?? agentVersionNumber;
      if (!agentId) {
        throw Object.assign(new Error('DialNexa did not return an agent id.'), { status: 502 });
      }
    }

    if (entityId || agentId) {
      metadata.entity_id = metadata.entity_id || entityId || undefined;
      metadata.agent_id = metadata.agent_id || agentId || undefined;
      if (phoneNumberId) metadata.phone_number_id = metadata.phone_number_id || phoneNumberId;
      if (identityData.uid) metadata.customer_uid = metadata.customer_uid || identityData.uid;
      if (identityData.email) metadata.customer_email = metadata.customer_email || identityData.email;
      if (isTestCall) metadata.is_test_call = true;
      else if (metadata.is_test_call) delete metadata.is_test_call;
    }

    const call = await placeDialnexaCall(
      credential.apiKey,
      {
        agent_id: agentId,
        phone_number: phoneNumber,
        countryISO,
        phone_number_id: phoneNumberId,
        agent_version_number: agentVersionNumber,
        dynamic_variables: dynamicVariables,
        metadata,
      },
      { env }
    );

    if (!isTestCall && entityId) {
      await persistEntityAgentMapping(env, entityId, {
        agentId,
        versionNumber: agentVersionNumber,
        phoneNumberId,
        config: Object.keys(agentConfig).length ? agentConfig : undefined,
      });
    }

    sendJson(res, 200, {
      success: true,
      ...call,
      agentId,
      agentCreated: agentResult ? !requestedAgentId : false,
      agentPublished: agentResult ? true : undefined,
      phoneNumberId,
      keyHint: credential.keyHint,
      isTestCall: Boolean(isTestCall),
    });
  } catch (error) {
    const message = error?.message || 'Could not place the DialNexa call.';
    const status = Number.isInteger(error?.status) ? error.status : /could not be decrypted/i.test(message) ? 400 : 500;
    console.error('dialnexa-call:', message);
    sendJson(res, status, { success: false, error: message });
  }
}
