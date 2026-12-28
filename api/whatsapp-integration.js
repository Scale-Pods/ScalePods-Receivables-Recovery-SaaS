/**
 * GET /api/whatsapp-integration?uid=...&email=...
 *   Returns safe integration status (no access token).
 *
 * DELETE /api/whatsapp-integration  { uid, email }
 *   Disconnects the tenant's WhatsApp integration (falls back to platform).
 */
import {
  getWhatsAppIntegration,
  disconnectWhatsAppIntegration,
  getWhatsAppPublicConfig,
} from '../server/whatsappIntegration.js';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 100_000) { reject(new Error('Request body too large.')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch { reject(new Error('Invalid JSON body.')); }
    });
    req.on('error', reject);
  });
}

function readQuery(req) {
  try { return new URL(req.url || '/', 'http://localhost').searchParams; }
  catch { return new URLSearchParams(); }
}

export default async function handler(req, res, env = process.env) {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }

  if (req.method === 'GET') {
    const q = readQuery(req);
    const uid = String(q.get('uid') || '').trim();
    const email = String(q.get('email') || '').trim();
    try {
      const { accountId, integration } = await getWhatsAppIntegration(env, { uid, email });
      const config = getWhatsAppPublicConfig(env);
      sendJson(res, 200, {
        success: true,
        account_id: accountId,
        configured: config.is_configured,
        integration: integration
          ? {
              status: integration.status,
              provider: integration.provider,
              phone_number: integration.phone_number,
              phone_number_id: integration.phone_number_id,
              waba_id: integration.waba_id,
              verified_name: integration.metadata?.verified_name || null,
              connected_at: integration.metadata?.connected_at || integration.created_at || null,
              payment: integration.metadata?.payment || null,
              templates: integration.metadata?.templates || [],
              templates_synced_at: integration.metadata?.templates_synced_at || null,
            }
          : null,
      });
    } catch (error) {
      sendJson(res, 400, { success: false, error: error?.message || 'Could not load WhatsApp integration.' });
    }
    return;
  }

  if (req.method === 'DELETE') {
    let payload = {};
    try { payload = await readBody(req); } catch (error) {
      sendJson(res, 400, { success: false, error: error?.message || 'Invalid JSON body.' });
      return;
    }
    const uid = String(payload?.uid || payload?.customer_uid || '').trim();
    const email = String(payload?.email || '').trim();
    try {
      const result = await disconnectWhatsAppIntegration(env, { uid, email });
      sendJson(res, 200, { success: true, ...result });
    } catch (error) {
      sendJson(res, 400, { success: false, error: error?.message || 'Could not disconnect WhatsApp integration.' });
    }
    return;
  }

  res.setHeader('Allow', 'GET, DELETE, OPTIONS');
  sendJson(res, 405, { success: false, error: 'Method not allowed.' });
}

