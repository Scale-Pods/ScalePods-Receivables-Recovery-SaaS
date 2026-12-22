/**
 * Place a DialNexa test call (used by the Voice Calls setup UI).
 *
 * POST /api/dialnexa-test-call
 *   {
 *     uid, email,                 // account identity (to resolve saved API key)
 *     apiKey?,                    // optional explicit key (not persisted)
 *     agentId,                    // DialNexa agent id
 *     agentVersionNumber?,        // defaults to 1
 *     phoneNumber,                // destination (normalized to E.164)
 *     phoneNumberId?,             // DialNexa outbound phone_number_id
 *     dynamicVariables?,          // custom agent variables
 *     metadata?                   // correlation metadata (is_test_call added)
 *   }
 *
 * Proxies to: POST https://api.dialnexa.com/v1/calls
 */

import { placeDialnexaTestCall } from '../server/dialnexaCalls.js';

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

function identity(input) {
  const uid = String(input.uid ?? input.customer_uid ?? input.customerUid ?? input.userId ?? '').trim();
  const email = String(input.email ?? input.userEmail ?? '').trim();
  return { uid, email };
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

  const { uid, email } = identity(payload);
  const apiKey = String(payload.apiKey ?? payload.api_key ?? '').trim();
  const agentId = String(payload.agentId ?? payload.agent_id ?? '').trim();
  const phoneNumber = String(payload.phoneNumber ?? payload.phone_number ?? '').trim();
  const agentVersionNumber = payload.agentVersionNumber ?? payload.agent_version_number ?? 1;
  const phoneNumberId = String(
    payload.phoneNumberId ?? payload.phone_number_id ?? ''
  ).trim();
  const dynamicVariables = payload.dynamicVariables ?? payload.dynamic_variables;
  const metadata = payload.metadata && typeof payload.metadata === 'object' && !Array.isArray(payload.metadata)
    ? payload.metadata
    : {};
  const countryISO = String(payload.countryISO ?? payload.country_iso ?? '').trim();
  const isTestCall = payload.isTestCall ?? payload.is_test_call ?? true;

  if (!uid && !email && !apiKey) {
    sendJson(res, 400, { success: false, error: 'uid/email or an apiKey is required.' });
    return;
  }

  try {
    const result = await placeDialnexaTestCall(env, {
      uid,
      email,
      apiKey,
      agentId,
      phoneNumber,
      agentVersionNumber,
      phoneNumberId,
      dynamicVariables,
      metadata,
      countryISO,
      isTestCall,
    });
    sendJson(res, 200, result);
  } catch (error) {
    const message = error?.message || 'Could not place the test call.';
    const status = /No DialNexa API key|not configured/i.test(message) ? 400 : 500;
    console.error('dialnexa-test-call:', message);
    sendJson(res, status, { success: false, error: message });
  }
}
