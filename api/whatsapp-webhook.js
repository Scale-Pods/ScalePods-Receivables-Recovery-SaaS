/**
 * Meta WhatsApp webhook endpoint.
 * GET  - verification challenge (hub.challenge)
 * POST - status updates, inbound messages, template status updates
 */
import {
  verifyWhatsAppWebhookChallenge,
  verifyWhatsAppWebhookSignature,
  handleWhatsAppWebhookPayload,
  recordWhatsAppWebhookEvent,
} from '../server/whatsappIntegration.js';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type, X-Hub-Signature-256');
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
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) { reject(new Error('Request body too large.')); req.destroy(); }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function readQuery(req) {
  try { return Object.fromEntries(new URL(req.url || '/', 'http://localhost').searchParams.entries()); }
  catch { return {}; }
}

export default async function handler(req, res, env = process.env) {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }

  if (req.method === 'GET') {
    const query = readQuery(req);
    const result = verifyWhatsAppWebhookChallenge(query, env);
    res.statusCode = result.status;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(result.body);
    return;
  }

  if (req.method === 'POST') {
    let raw;
    try { raw = await readRawBody(req); }
    catch (error) {
      // Return 200 to avoid Meta disabling webhook on transient oversized payloads.
      sendJson(res, 200, { success: false, error: error?.message || 'Invalid body.' });
      return;
    }

    const sig = verifyWhatsAppWebhookSignature(raw, req.headers || {}, env);
    if (!sig.ok) {
      sendJson(res, sig.status, { success: false, error: sig.reason });
      return;
    }

    let body;
    try { body = JSON.parse(raw || '{}'); }
    catch {
      sendJson(res, 200, { success: false, error: 'Invalid JSON.' });
      return;
    }

    try {
      // Best-effort idempotency key.
      const eventId = req.headers?.['x-hub-signature-256']
        ? `${req.headers['x-hub-signature-256']}:${Buffer.byteLength(raw, 'utf8')}`
        : `${Date.now()}:${Math.random()}`;
      await recordWhatsAppWebhookEvent(env, eventId, { payload: body, object: body?.object });
      const summary = await handleWhatsAppWebhookPayload(env, body);
      sendJson(res, 200, { success: true, ...summary });
    } catch (error) {
      console.error('whatsapp-webhook:', error?.message || error);
      // Always 200 so Meta doesn't retry-disable the endpoint for app-side issues.
      sendJson(res, 200, { success: false, error: 'Webhook processing error.' });
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, OPTIONS');
  sendJson(res, 405, { success: false, error: 'Method not allowed.' });
}

