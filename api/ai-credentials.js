/**
 * Per-account AI model + encrypted API key.
 *
 * GET    /api/ai-credentials?uid=...&email=...
 *        Returns provider/model plus a masked key hint. Never returns the key.
 * POST   /api/ai-credentials  { uid, email, provider, model, apiKey }
 *        Encrypts apiKey and stores ai_model / ai_key on Credentials.
 * DELETE /api/ai-credentials  { uid, email }
 *        Clears ai_model / ai_key.
 */

import {
  clearAiCredentials,
  describeAiCredentials,
  saveAiCredentials,
} from '../server/aiCredentials.js';
import { normalizeProvider } from '../server/aiProvider.js';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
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
  const message = error?.message || 'AI credential request failed.';
  const status = /not configured/i.test(message) ? 503 : /No account record/i.test(message) ? 404 : 400;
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
    try {
      const result = await describeAiCredentials(env, identity({ uid: query.get('uid'), email: query.get('email') }));
      sendJson(res, 200, result);
    } catch (error) {
      errorResponse(res, error);
    }
    return;
  }

  if (req.method === 'POST') {
    let payload;
    try {
      payload = JSON.parse((await readBody(req)) || '{}');
    } catch {
      sendJson(res, 400, { success: false, error: 'Invalid JSON body.' });
      return;
    }

    const { uid, email } = identity(payload);
    const model = String(payload.model || '').trim();
    const apiKey = String(payload.apiKey ?? payload.api_key ?? '').trim();
    const provider = normalizeProvider(payload.provider, model);

    if (!uid && !email) {
      sendJson(res, 400, { success: false, error: 'uid or email is required.' });
      return;
    }
    if (!model) {
      sendJson(res, 400, { success: false, error: 'Select an AI model before saving.' });
      return;
    }

    try {
      const result = await saveAiCredentials(env, { uid, email, provider, model, apiKey });
      sendJson(res, 200, result);
    } catch (error) {
      errorResponse(res, error);
    }
    return;
  }

  if (req.method === 'DELETE') {
    let payload = {};
    try {
      const raw = await readBody(req);
      payload = raw ? JSON.parse(raw) : {};
    } catch {
      sendJson(res, 400, { success: false, error: 'Invalid JSON body.' });
      return;
    }

    const { uid, email } = identity({ ...payload, ...Object.fromEntries(readQuery(req)) });
    if (!uid && !email) {
      sendJson(res, 400, { success: false, error: 'uid or email is required.' });
      return;
    }

    try {
      const result = await clearAiCredentials(env, { uid, email });
      sendJson(res, 200, result);
    } catch (error) {
      errorResponse(res, error);
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, DELETE, OPTIONS');
  sendJson(res, 405, { success: false, error: 'Method not allowed.' });
}
