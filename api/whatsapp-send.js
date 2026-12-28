/**
 * POST /api/whatsapp-send
 * Sends a WhatsApp message (text within 24h window, or template) using the
 * tenant's connected WABA or the platform fallback sender.
 */
import { sendWhatsAppMessage } from '../server/whatsappIntegration.js';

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
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; if (body.length > 200_000) { reject(new Error('Request body too large.')); req.destroy(); } });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('Invalid JSON body.')); } });
    req.on('error', reject);
  });
}

export default async function handler(req, res, env = process.env) {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    sendJson(res, 405, { success: false, error: 'Method not allowed.' });
    return;
  }

  try {
    const payload = await readBody(req);
    const result = await sendWhatsAppMessage(env, payload);
    sendJson(res, 200, result);
  } catch (error) {
    const status = error?.status || (/not configured|No WhatsApp sender/i.test(error?.message || '') ? 503 : 400);
    sendJson(res, status, {
      success: false,
      error: error?.message || 'Could not send WhatsApp message.',
      code: error?.code,
      window: error?.window,
    });
  }
}

