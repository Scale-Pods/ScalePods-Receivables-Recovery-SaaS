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
 * PATCH /api/dialnexa-agents { uid, email, apiKey?, id, version_number, voice_id?, language_id? }
 *      Updates an agent draft (for example its voice) through
 *      PATCH https://api.dialnexa.com/v1/agents/{id}.
 *
 * Nothing is saved by this endpoint. Finalizing the key happens through
 * POST /api/call-credentials.
 */

import {
  fetchDialnexaAgent,
  fetchDialnexaAgents,
  fetchSavedDialnexaAgent,
  fetchSavedDialnexaAgents,
  resolveDialnexaAgentKey,
  updateDialnexaAgent,
} from '../server/dialnexaAgents.js';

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

    try {
      const key = await resolveDialnexaAgentKey(env, { uid, email }, apiKey);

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
    const versionNumber = payload.version_number ?? payload.versionNumber;
    const voiceId = payload.voice_id ?? payload.voiceId;
    const languageId = payload.language_id ?? payload.languageId;

    try {
      const key = await resolveDialnexaAgentKey(env, { uid, email }, apiKey);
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
