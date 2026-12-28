/**
 * GET/POST /api/whatsapp-payment
 * Checks WABA billing/payment status and returns a Meta Billing Hub link.
 */
import {
  getWhatsAppIntegrationWithToken,
  fetchWabaPaymentStatus,
  buildMetaBillingHubUrl,
  upsertWhatsAppIntegration,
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
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    sendJson(res, 405, { success: false, error: 'Method not allowed.' });
    return;
  }

  try {
    const source = req.method === 'GET' ? Object.fromEntries(readQuery(req).entries()) : await readBody(req);
    const uid = String(source?.uid || '').trim();
    const email = String(source?.email || '').trim();
    const { integration } = await getWhatsAppIntegrationWithToken(env, { uid, email });
    if (!integration?.waba_id || !integration?.access_token) {
      sendJson(res, 404, { success: false, error: 'No active WhatsApp integration found.' });
      return;
    }

    const payment = await fetchWabaPaymentStatus(integration.waba_id, integration.access_token, process.env);
    const billing_url = buildMetaBillingHubUrl({
      businessId: integration?.metadata?.business_id || null,
      wabaId: integration.waba_id,
    });

    await upsertWhatsAppIntegration(env, {
      account_id: integration.account_id,
      provider: integration.provider,
      status: integration.status,
      phone_number: integration.phone_number,
      phone_number_id: integration.phone_number_id,
      waba_id: integration.waba_id,
      access_token: integration.access_token,
      metadata: { ...(integration.metadata || {}), payment, billing_url },
    });

    sendJson(res, 200, { success: true, payment, billing_url });
  } catch (error) {
    sendJson(res, 500, { success: false, error: error?.message || 'Could not check WhatsApp payment status.' });
  }
}

