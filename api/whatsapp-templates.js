/**
 * GET /api/whatsapp-templates?uid=...&email=...
 * POST /api/whatsapp-templates  { uid, email, action: 'sync'|'provision' }
 */
import {
  getWhatsAppIntegrationWithToken,
  listWabaTemplates,
  provisionWhatsAppTemplates,
  upsertWhatsAppIntegration,
  resolveAccountId,
  getWhatsAppIntegration,
} from '../server/whatsappIntegration.js';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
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
    req.on('data', (chunk) => { body += chunk; if (body.length > 100_000) { reject(new Error('Request body too large.')); req.destroy(); } });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('Invalid JSON body.')); } });
    req.on('error', reject);
  });
}
function readQuery(req) {
  try { return new URL(req.url || '/', 'http://localhost').searchParams; } catch { return new URLSearchParams(); }
}

export default async function handler(req, res, env = process.env) {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }

  try {
    if (req.method === 'GET') {
      const q = readQuery(req);
      const uid = String(q.get('uid') || '').trim();
      const email = String(q.get('email') || '').trim();
      const { integration } = await getWhatsAppIntegrationWithToken(env, { uid, email });
      if (!integration?.waba_id || !integration?.access_token) {
        sendJson(res, 404, { success: false, error: 'No active WhatsApp integration found.' });
        return;
      }
      const templates = await listWabaTemplates(integration.waba_id, integration.access_token, process.env);
      // Persist synced status
      await upsertWhatsAppIntegration(env, {
        account_id: integration.account_id,
        provider: integration.provider,
        status: integration.status,
        phone_number: integration.phone_number,
        phone_number_id: integration.phone_number_id,
        waba_id: integration.waba_id,
        access_token: integration.access_token,
        metadata: { ...(integration.metadata || {}), templates, templates_synced_at: new Date().toISOString() },
      });
      sendJson(res, 200, { success: true, templates });
      return;
    }

    if (req.method === 'POST') {
      const payload = await readBody(req);
      const uid = String(payload?.uid || '').trim();
      const email = String(payload?.email || '').trim();
      const action = String(payload?.action || 'provision').trim();
      const { integration } = await getWhatsAppIntegrationWithToken(env, { uid, email });
      if (!integration?.waba_id || !integration?.access_token) {
        sendJson(res, 404, { success: false, error: 'No active WhatsApp integration found.' });
        return;
      }
      if (action === 'sync') {
        const templates = await listWabaTemplates(integration.waba_id, integration.access_token, process.env);
        await upsertWhatsAppIntegration(env, {
          account_id: integration.account_id,
          provider: integration.provider,
          status: integration.status,
          phone_number: integration.phone_number,
          phone_number_id: integration.phone_number_id,
          waba_id: integration.waba_id,
          access_token: integration.access_token,
          metadata: { ...(integration.metadata || {}), templates, templates_synced_at: new Date().toISOString() },
        });
        sendJson(res, 200, { success: true, templates });
        return;
      }
      // provision
      const results = await provisionWhatsAppTemplates(integration.waba_id, integration.access_token, process.env);
      const templates = await listWabaTemplates(integration.waba_id, integration.access_token, process.env).catch(() => []);
      await upsertWhatsAppIntegration(env, {
        account_id: integration.account_id,
        provider: integration.provider,
        status: integration.status,
        phone_number: integration.phone_number,
        phone_number_id: integration.phone_number_id,
        waba_id: integration.waba_id,
        access_token: integration.access_token,
        metadata: { ...(integration.metadata || {}), templates: templates.length ? templates : (integration.metadata?.templates || []), templates_synced_at: new Date().toISOString(), last_provision: results },
      });
      sendJson(res, 200, { success: true, results, templates });
      return;
    }

    res.setHeader('Allow', 'GET, POST, OPTIONS');
    sendJson(res, 405, { success: false, error: 'Method not allowed.' });
  } catch (error) {
    sendJson(res, 500, { success: false, error: error?.message || 'WhatsApp templates request failed.' });
  }
}

