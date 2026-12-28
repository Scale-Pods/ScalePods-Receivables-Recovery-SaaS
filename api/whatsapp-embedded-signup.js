/**
 * POST /api/whatsapp-embedded-signup
 * Exchanges Meta Embedded Signup code, registers the number, stores credentials.
 */
import {
  exchangeEmbeddedSignupCode,
  fetchPhoneNumberDetails,
  subscribeWabaToApp,
  registerPhoneNumber,
  provisionWhatsAppTemplates,
  fetchWabaPaymentStatus,
  upsertWhatsAppIntegration,
  resolveAccountId,
  requireIntegrationTier,
} from '../server/whatsappIntegration.js';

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
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 200_000) {
        reject(new Error('Request body too large.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch { reject(new Error('Invalid JSON body.')); }
    });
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

  let payload;
  try {
    payload = await readBody(req);
  } catch (error) {
    sendJson(res, 400, { success: false, error: error?.message || 'Invalid request body.' });
    return;
  }

  const code = String(payload?.code || '').trim();
  const wabaId = String(payload?.waba_id || payload?.wabaId || '').trim();
  const phoneNumberId = String(payload?.phone_number_id || payload?.phoneNumberId || '').trim();
  const businessId = String(payload?.business_id || payload?.businessId || '').trim();
  const uid = String(payload?.uid || payload?.customer_uid || '').trim();
  const email = String(payload?.email || '').trim();

  if (!code) {
    sendJson(res, 400, { success: false, error: 'Missing Meta signup code.' });
    return;
  }
  if (!wabaId || !phoneNumberId) {
    sendJson(res, 400, { success: false, error: 'Missing waba_id or phone_number_id from Embedded Signup.' });
    return;
  }

  try {
    const tierCheck = await requireIntegrationTier(env, { uid, email });
    if (!tierCheck.allowed) {
      sendJson(res, 403, {
        success: false,
        error: `Connecting your own WhatsApp Business Account requires the ${tierCheck.requiredTier} plan. Lower tiers use the platform WhatsApp number.`,
        code: 'integration_tier_required',
        plan: tierCheck,
      });
      return;
    }
    const accountId = await resolveAccountId(env, { uid, email });

    // 1) Exchange code for access token
    const tokenResult = await exchangeEmbeddedSignupCode(code, env);
    const accessToken = tokenResult.access_token;

    // 2) Fetch phone number details
    const phoneDetails = await fetchPhoneNumberDetails(phoneNumberId, accessToken, env);

    // 3) Subscribe WABA webhooks
    let subscribeResult = null;
    try {
      subscribeResult = await subscribeWabaToApp(wabaId, accessToken, env);
    } catch (e) {
      subscribeResult = { error: e?.message || 'subscribe_failed' };
    }

    // 4) Register phone number (best-effort)
    const registerResult = await registerPhoneNumber(phoneNumberId, accessToken, env);

    // 5) Provision default templates (best-effort)
    let templates = [];
    try {
      templates = await provisionWhatsAppTemplates(wabaId, accessToken, env);
    } catch (e) {
      templates = [{ status: 'error', error: e?.message || 'template_provision_failed' }];
    }

    // 6) Billing/payment status (best-effort)
    const payment = await fetchWabaPaymentStatus(wabaId, accessToken, env);

    // 7) Store integration
    const integration = await upsertWhatsAppIntegration(env, {
      account_id: accountId,
      provider: 'meta_embedded',
      status: 'active',
      phone_number: phoneDetails?.display_phone_number || null,
      phone_number_id: phoneNumberId,
      waba_id: wabaId,
      access_token: accessToken,
      metadata: {
        verified_name: phoneDetails?.verified_name || null,
        code_verification_status: phoneDetails?.code_verification_status || null,
        quality_rating: phoneDetails?.quality_rating || null,
        platform_type: phoneDetails?.platform_type || null,
        business_id: businessId || null,
        connected_at: new Date().toISOString(),
        subscribed_apps: subscribeResult,
        registration: registerResult,
        templates,
        templates_synced_at: new Date().toISOString(),
        payment,
        token_type: tokenResult?.token_type || null,
        expires_in: tokenResult?.expires_in || null,
      },
    });

    sendJson(res, 200, {
      success: true,
      integration,
      phone: {
        display_phone_number: phoneDetails?.display_phone_number || null,
        verified_name: phoneDetails?.verified_name || null,
      },
      templates,
      payment,
    });
  } catch (error) {
    console.error('whatsapp-embedded-signup:', error?.message || error);
    sendJson(res, error?.status || 500, {
      success: false,
      error: error?.message || 'WhatsApp signup failed.',
      details: error?.details || undefined,
    });
  }
}

