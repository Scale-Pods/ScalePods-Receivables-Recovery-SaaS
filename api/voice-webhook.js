/**
 * DialNexa webhook endpoint.
 *
 * POST /api/voice/webhook  — signed webhook receiver (verification challenge,
 *                            test-call guard, idempotency, metering, saving)
 * GET  /api/voice/webhook?call_id=... — optional authenticated status lookup
 */

import { lookupVoiceWebhookEvent, processVoiceWebhook } from '../server/voiceWebhook.js';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type, x-nexa-signature, x-dialnexa-signature, x-webhook-secret, Authorization');
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function readRawBody(req) {
  if (typeof req.body === 'string') return Promise.resolve(req.body);
  if (Buffer.isBuffer(req.body)) return Promise.resolve(req.body.toString('utf8'));
  if (req.body && typeof req.body === 'object') return Promise.resolve(JSON.stringify(req.body));
  if (req.readableEnded) return Promise.resolve('');

  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error('Request body too large.'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

export default async function handler(req, res, env = process.env) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method === 'POST') {
    let raw;
    try {
      raw = await readRawBody(req);
    } catch (error) {
      sendJson(res, 413, { success: false, error: error?.message || 'Request body too large.' });
      return;
    }

    try {
      const result = await processVoiceWebhook(raw, req.headers || {}, env);
      sendJson(res, result.status, result.body);
    } catch (error) {
      console.error('voice-webhook:', error?.message || error);
      sendJson(res, 500, { success: false, error: 'Could not process the DialNexa webhook.' });
    }
    return;
  }

  if (req.method === 'GET') {
    const { verifyWebhookSignature } = await import('../server/voiceWebhook.js');
    const auth = verifyWebhookSignature('', req.headers || {}, env);
    if (!auth.ok) {
      sendJson(res, auth.status, { success: false, error: auth.reason });
      return;
    }
    const url = new URL(req.url || '/', 'http://localhost');
    const callId = String(url.searchParams.get('call_id') || '').trim();
    const event = await lookupVoiceWebhookEvent(env, callId);
    sendJson(res, 200, { success: true, event });
    return;
  }

  res.setHeader('Allow', 'GET, POST, OPTIONS');
  sendJson(res, 405, { success: false, error: 'Method not allowed.' });
}
