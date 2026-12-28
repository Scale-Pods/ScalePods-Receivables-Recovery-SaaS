/**
 * WhatsApp Business integration (Meta Embedded Signup + Cloud API).
 *
 * Per-account credentials are stored server-side in
 * public.account_channel_integrations (service-role only). The browser never
 * receives access tokens. Outbound sends resolve the tenant's WABA or fall back
 * to the platform-managed WhatsApp number when not connected / not eligible.
 */

import crypto from 'node:crypto';
import { getCredentialsSupabaseClient } from './aiCredentials.js';

const DEFAULT_GRAPH_VERSION = 'v27.0';
const PLATFORM_FALLBACK_PHONE_NUMBER_ID = '1080270115170890';
const PLATFORM_FALLBACK_DISPLAY_NUMBER = '+91 77385 58481';

const DEFAULT_TEMPLATES = [
  {
    name: 'scalepods_payment_reminder',
    language: 'en_US',
    category: 'UTILITY',
    components: [
      { type: 'HEADER', format: 'TEXT', text: 'Payment reminder' },
      {
        type: 'BODY',
        text: 'Hi {{1}}, this is a reminder from {{2}} that invoice {{3}} for {{4}} is due on {{5}}. Please reply if you need help or have already paid.',
      },
      { type: 'FOOTER', text: 'ScalePods Receivables Recovery' },
    ],
  },
  {
    name: 'scalepods_payment_followup',
    language: 'en_US',
    category: 'UTILITY',
    components: [
      { type: 'HEADER', format: 'TEXT', text: 'Payment follow-up' },
      {
        type: 'BODY',
        text: 'Hi {{1}}, invoice {{2}} for {{3}} is still outstanding. Please complete payment or reply to this message so we can assist you.',
      },
      { type: 'FOOTER', text: 'ScalePods Receivables Recovery' },
    ],
  },
];

function envValue(env, key) {
  return String(env?.[key] || process.env[key] || '').trim();
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeText(value) {
  return String(value || '').trim();
}

export function getWhatsAppPublicConfig(env = process.env) {
  const appId = envValue(env, 'NEXT_PUBLIC_META_APP_ID') || envValue(env, 'META_APP_ID');
  const configId =
    envValue(env, 'NEXT_PUBLIC_META_CONFIG_ID') || envValue(env, 'META_CONFIG_ID') || envValue(env, 'META_EMBEDDED_SIGNUP_CONFIG_ID');
  const appSecret = envValue(env, 'META_APP_SECRET');
  const missing = [];
  if (!appId) missing.push('META_APP_ID / NEXT_PUBLIC_META_APP_ID');
  if (!configId) missing.push('NEXT_PUBLIC_META_CONFIG_ID');
  if (!appSecret) missing.push('META_APP_SECRET');
  return {
    app_id: appId,
    config_id: configId,
    graph_version: graphVersion(env),
    is_configured: missing.length === 0,
    missing,
  };
}

function graphVersion(env = process.env) {
  return envValue(env, 'META_GRAPH_VERSION') || envValue(env, 'WHATSAPP_GRAPH_VERSION') || DEFAULT_GRAPH_VERSION;
}

function graphUrl(path, env = process.env) {
  const clean = String(path || '').replace(/^\/+/, '');
  return `https://graph.facebook.com/${graphVersion(env)}/${clean}`;
}

async function graphJson(path, { method = 'GET', token, body, env = process.env } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(graphUrl(path, env), { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const message =
      json?.error?.message ||
      json?.error?.error_user_msg ||
      json?.message ||
      `Meta Graph API request failed (${res.status}).`;
    const err = new Error(message);
    err.status = res.status;
    err.details = json;
    throw err;
  }
  return json;
}

export async function exchangeEmbeddedSignupCode(code, env = process.env) {
  const appId = envValue(env, 'META_APP_ID') || envValue(env, 'NEXT_PUBLIC_META_APP_ID');
  const appSecret = envValue(env, 'META_APP_SECRET');
  if (!appId || !appSecret) {
    throw new Error('Meta app credentials are not configured on the server (META_APP_ID / META_APP_SECRET).');
  }
  const url = new URL(graphUrl('oauth/access_token', env));
  url.searchParams.set('client_id', appId);
  url.searchParams.set('client_secret', appSecret);
  url.searchParams.set('code', String(code || '').trim());
  const res = await fetch(url.toString(), { method: 'GET', headers: { Accept: 'application/json' } });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.access_token) {
    const message = json?.error?.message || 'Could not exchange the Meta signup code for an access token.';
    const err = new Error(message);
    err.status = res.status || 400;
    err.details = json;
    throw err;
  }
  return json;
}

export async function fetchPhoneNumberDetails(phoneNumberId, accessToken, env = process.env) {
  if (!phoneNumberId) return null;
  return graphJson(
    `${encodeURIComponent(phoneNumberId)}?fields=id,display_phone_number,verified_name,code_verification_status,quality_rating,platform_type`,
    { token: accessToken, env }
  );
}

export async function subscribeWabaToApp(wabaId, accessToken, env = process.env) {
  if (!wabaId) return null;
  return graphJson(`${encodeURIComponent(wabaId)}/subscribed_apps`, {
    method: 'POST',
    token: accessToken,
    env,
  });
}

export async function registerPhoneNumber(phoneNumberId, accessToken, env = process.env) {
  if (!phoneNumberId) return null;
  const pin = String(Math.floor(100000 + Math.random() * 900000));
  try {
    return await graphJson(`${encodeURIComponent(phoneNumberId)}/register`, {
      method: 'POST',
      token: accessToken,
      body: { messaging_product: 'whatsapp', pin },
      env,
    });
  } catch (error) {
    // Already registered / not required for some number states — don't block onboarding.
    return { skipped: true, reason: error?.message || 'register_failed' };
  }
}

export async function provisionWhatsAppTemplates(wabaId, accessToken, env = process.env) {
  const results = [];
  for (const tpl of DEFAULT_TEMPLATES) {
    try {
      const res = await graphJson(`${encodeURIComponent(wabaId)}/message_templates`, {
        method: 'POST',
        token: accessToken,
        body: tpl,
        env,
      });
      results.push({ name: tpl.name, status: 'created', id: res?.id || null });
    } catch (error) {
      const message = String(error?.message || '');
      // Template already exists — treat as ok.
      if (/already exists|duplicate|name has been used/i.test(message)) {
        results.push({ name: tpl.name, status: 'exists' });
      } else {
        results.push({ name: tpl.name, status: 'error', error: message });
      }
    }
  }
  return results;
}

export async function listWabaTemplates(wabaId, accessToken, env = process.env) {
  if (!wabaId) return [];
  const json = await graphJson(
    `${encodeURIComponent(wabaId)}/message_templates?fields=name,status,category,language,components&limit=200`,
    { token: accessToken, env }
  );
  return Array.isArray(json?.data) ? json.data : [];
}

export async function fetchWabaPaymentStatus(wabaId, accessToken, env = process.env) {
  if (!wabaId) return { status: 'unknown', reason: 'missing_waba_id' };
  try {
    const details = await graphJson(
      `${encodeURIComponent(wabaId)}?fields=id,name,currency,account_review_status,message_template_namespace`,
      { token: accessToken, env }
    );
    // Best-effort: look for billing activity signals.
    let billing = null;
    try {
      billing = await graphJson(`${encodeURIComponent(wabaId)}/activities?limit=20`, { token: accessToken, env });
    } catch {
      billing = null;
    }
    const activities = Array.isArray(billing?.data) ? billing.data : [];
    const billingEvent = activities.find((a) => /BILLING_/i.test(String(a?.event_type || a?.type || '')));
    return {
      status: billingEvent ? 'billing_signal_found' : 'no_billing_signal',
      account_review_status: details?.account_review_status || null,
      currency: details?.currency || null,
      billing_event: billingEvent || null,
      checked_at: new Date().toISOString(),
    };
  } catch (error) {
    return { status: 'unknown', reason: error?.message || 'payment_check_failed' };
  }
}

export function buildMetaBillingHubUrl({ businessId, wabaId } = {}) {
  const url = new URL('https://business.facebook.com/latest/billing_hub/accounts');
  if (businessId) url.searchParams.set('business_id', String(businessId));
  if (wabaId) url.searchParams.set('asset_id', String(wabaId));
  return url.toString();
}

function getSupabase(env) {
  const sb = getCredentialsSupabaseClient(env);
  if (!sb) throw new Error('Supabase is not configured on the server (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY).');
  return sb;
}

async function lookupAccountRow(env, { uid, email }) {
  const sb = getSupabase(env);
  const normalizedUid = normalizeText(uid);
  const normalizedEmail = normalizeEmail(email);
  if (normalizedUid) {
    const byUid = await sb.from('Credentials').select('uid, customer_uid, Email').eq('uid', normalizedUid).limit(1).maybeSingle();
    if (byUid.data) return byUid.data;
  }
  if (normalizedEmail) {
    const byEmail = await sb.from('Credentials').select('uid, customer_uid, Email').ilike('Email', normalizedEmail).limit(1).maybeSingle();
    if (byEmail.data) return byEmail.data;
  }
  return null;
}

const TIER_RANK = { free: 1, basic: 2, growth: 3, enterprise: 4 };

/**
 * Enforces the minimum plan tier for BYO WhatsApp (Meta Embedded Signup).
 * Lower tiers continue to send via the platform fallback number.
 * Set WHATSAPP_MIN_INTEGRATION_TIER=free to disable the gate in development.
 */
export async function requireIntegrationTier(env, identity = {}) {
  const minTier = String(envValue(env, 'WHATSAPP_MIN_INTEGRATION_TIER') || 'enterprise').toLowerCase();
  if (!(minTier in TIER_RANK)) return { allowed: true, tier: 'free', requiredTier: minTier };

  const sb = getSupabase(env);
  let account = null;
  const uid = normalizeText(identity.uid);
  const email = normalizeEmail(identity.email);
  if (uid) {
    const byUid = await sb.from('Credentials').select('Tier, Email, uid').eq('uid', uid).limit(1).maybeSingle();
    account = byUid.data;
  }
  if (!account && email) {
    const byEmail = await sb.from('Credentials').select('Tier, Email, uid').ilike('Email', email).limit(1).maybeSingle();
    account = byEmail.data;
  }
  const tier = String(account?.Tier || account?.tier || 'free').toLowerCase();
  const allowed = (TIER_RANK[tier] || 1) >= TIER_RANK[minTier];
  return { allowed, tier, requiredTier: minTier };
}

export async function resolveAccountId(env, identity = {}) {
  const direct = normalizeText(identity.accountId || identity.account_id);
  if (direct) return direct;
  const row = await lookupAccountRow(env, identity);
  const resolved = normalizeText(row?.uid || row?.customer_uid || identity.uid || identity.customer_uid);
  if (!resolved) throw new Error('Could not resolve account for WhatsApp integration (missing uid/email).');
  return resolved;
}

export async function getWhatsAppIntegration(env, identity = {}) {
  const accountId = await resolveAccountId(env, identity);
  const sb = getSupabase(env);
  const { data, error } = await sb
    .from('account_channel_integrations')
    .select('account_id, channel, provider, status, phone_number, phone_number_id, waba_id, metadata, created_at, updated_at')
    .eq('account_id', accountId)
    .eq('channel', 'whatsapp')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message || 'Could not load WhatsApp integration.');
  return { accountId, integration: data || null };
}

export async function getWhatsAppIntegrationWithToken(env, identity = {}) {
  const accountId = await resolveAccountId(env, identity);
  const sb = getSupabase(env);
  const { data, error } = await sb
    .from('account_channel_integrations')
    .select('*')
    .eq('account_id', accountId)
    .eq('channel', 'whatsapp')
    .eq('status', 'active')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message || 'Could not load WhatsApp integration.');
  return { accountId, integration: data || null };
}

export async function upsertWhatsAppIntegration(env, payload) {
  const sb = getSupabase(env);
  const row = {
    account_id: payload.account_id,
    channel: 'whatsapp',
    provider: payload.provider || 'meta_embedded',
    status: payload.status || 'active',
    phone_number: payload.phone_number || null,
    phone_number_id: payload.phone_number_id || null,
    waba_id: payload.waba_id || null,
    access_token: payload.access_token || null,
    metadata: payload.metadata || {},
    updated_at: new Date().toISOString(),
  };
  const { data, error } = await sb
    .from('account_channel_integrations')
    .upsert(row, { onConflict: 'account_id,channel,provider' })
    .select('account_id, channel, provider, status, phone_number, phone_number_id, waba_id, metadata, created_at, updated_at')
    .single();
  if (error) throw new Error(error.message || 'Could not save WhatsApp integration.');
  return data;
}

export async function disconnectWhatsAppIntegration(env, identity = {}) {
  const accountId = await resolveAccountId(env, identity);
  const sb = getSupabase(env);
  const { error } = await sb
    .from('account_channel_integrations')
    .delete()
    .eq('account_id', accountId)
    .eq('channel', 'whatsapp');
  if (error) throw new Error(error.message || 'Could not disconnect WhatsApp integration.');
  return { accountId, disconnected: true };
}

export function maskToken(token) {
  const value = normalizeText(token);
  if (!value) return '';
  if (value.length <= 8) return '*'.repeat(value.length);
  return `${'*'.repeat(Math.max(0, value.length - 4))}${value.slice(-4)}`;
}

export async function resolveWhatsAppSender(env, identity = {}) {
  try {
    const { accountId, integration } = await getWhatsAppIntegrationWithToken(env, identity);
    if (integration?.phone_number_id && integration?.access_token) {
      return {
        accountId,
        source: 'tenant',
        is_fallback: false,
        phone_number_id: integration.phone_number_id,
        access_token: integration.access_token,
        display_phone_number: integration.phone_number || null,
        waba_id: integration.waba_id || null,
      };
    }
    return {
      accountId,
      source: 'platform_fallback',
      is_fallback: true,
      phone_number_id: PLATFORM_FALLBACK_PHONE_NUMBER_ID,
      access_token: envValue(env, 'META_SYSTEM_USER_TOKEN') || envValue(env, 'WHATSAPP_SYSTEM_USER_TOKEN'),
      display_phone_number: PLATFORM_FALLBACK_DISPLAY_NUMBER,
      waba_id: null,
      reason: integration ? 'integration_not_active' : 'not_connected',
    };
  } catch (error) {
    // If we can't resolve tenant, fall back to platform when token exists.
    const fallbackToken = envValue(env, 'META_SYSTEM_USER_TOKEN') || envValue(env, 'WHATSAPP_SYSTEM_USER_TOKEN');
    if (fallbackToken) {
      return {
        accountId: normalizeText(identity.uid || identity.accountId || ''),
        source: 'platform_fallback',
        is_fallback: true,
        phone_number_id: PLATFORM_FALLBACK_PHONE_NUMBER_ID,
        access_token: fallbackToken,
        display_phone_number: PLATFORM_FALLBACK_DISPLAY_NUMBER,
        waba_id: null,
        reason: 'lookup_error',
        error: error?.message || String(error),
      };
    }
    throw error;
  }
}

export async function computeWhatsAppWindow(env, { accountId, toPhone, entityId }) {
  const sb = getSupabase(env);
  let query = sb
    .from('outreach_log')
    .select('sent_at')
    .eq('account_id', accountId)
    .eq('channel', 'whatsapp')
    .eq('direction', 'inbound')
    .order('sent_at', { ascending: false })
    .limit(1);
  if (entityId) query = query.eq('entity_id', String(entityId));
  if (toPhone) query = query.eq('from_phone', String(toPhone));

  const { data, error } = await query.maybeSingle();
  if (error) {
    // Fail open for sending templates, but report unknown window.
    return { open: false, reason: 'lookup_error', error: error.message };
  }
  if (!data?.sent_at) return { open: false, reason: 'no_inbound_message', last_inbound_at: null };
  const lastInboundAt = new Date(data.sent_at);
  const msSince = Date.now() - lastInboundAt.getTime();
  const open = msSince >= 0 && msSince <= 24 * 60 * 60 * 1000;
  return {
    open,
    reason: open ? 'within_24h' : 'outside_24h',
    last_inbound_at: lastInboundAt.toISOString(),
    ms_since_last_inbound: msSince,
  };
}

function normalizePhone(value) {
  return String(value || '').replace(/[^\d+]/g, '').replace(/^\+/, '');
}

export async function sendWhatsAppMessage(env, input) {
  const {
    uid,
    email,
    accountId: explicitAccountId,
    to,
    type = 'text',
    text,
    template,
    entityType = 'recovery_outreach',
    entityId = null,
    replyToWamid = null,
    metadata = {},
  } = input || {};

  const sender = await resolveWhatsAppSender(env, { uid, email, accountId: explicitAccountId });
  if (!sender.access_token || !sender.phone_number_id) {
    throw new Error('No WhatsApp sender available (tenant not connected and platform fallback token missing).');
  }

  const toPhone = normalizePhone(to);
  if (!toPhone) throw new Error('A recipient phone number is required.');

  // Enforce 24-hour window for free-form messages.
  if (type === 'text') {
    const windowState = await computeWhatsAppWindow(env, {
      accountId: sender.accountId,
      toPhone,
      entityId,
    });
    if (!windowState.open) {
      const err = new Error('WhatsApp 24-hour customer service window is closed. Use an approved template message.');
      err.status = 409;
      err.code = 'whatsapp_window_closed';
      err.window = windowState;
      throw err;
    }
  }

  const payload =
    type === 'template'
      ? {
          messaging_product: 'whatsapp',
          to: toPhone,
          type: 'template',
          template,
        }
      : {
          messaging_product: 'whatsapp',
          to: toPhone,
          type: 'text',
          text: { body: String(text || '').slice(0, 4096), preview_url: false },
        };

  if (replyToWamid) {
    payload.context = { message_id: String(replyToWamid) };
  }

  const result = await graphJson(`${encodeURIComponent(sender.phone_number_id)}/messages`, {
    method: 'POST',
    token: sender.access_token,
    body: payload,
    env,
  });

  const wamid = result?.messages?.[0]?.id || null;
  const sb = getSupabase(env);
  await sb.from('outreach_log').insert({
    account_id: sender.accountId,
    entity_type: entityType,
    entity_id: entityId ? String(entityId) : null,
    channel: 'whatsapp',
    direction: 'outbound',
    message_type: type,
    to_phone: toPhone,
    from_phone: sender.display_phone_number || null,
    body: type === 'text' ? String(text || '') : null,
    template_name: type === 'template' ? template?.name || null : null,
    delivery_state: 'sent',
    provider_message_id: wamid,
    reply_to_wamid: replyToWamid ? String(replyToWamid) : null,
    fallback_used: Boolean(sender.is_fallback),
    metadata: { ...metadata, sender_source: sender.source, graph_response: result },
    sent_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  return {
    success: true,
    provider_message_id: wamid,
    wamid,
    sender: {
      source: sender.source,
      is_fallback: sender.is_fallback,
      phone_number_id: sender.phone_number_id,
      display_phone_number: sender.display_phone_number,
    },
    raw: result,
  };
}

export function verifyWhatsAppWebhookSignature(rawBody, headers, env = process.env) {
  const secret = envValue(env, 'META_APP_SECRET');
  if (!secret) return { ok: false, status: 503, reason: 'META_APP_SECRET is not configured.' };
  const header = String(headers?.['x-hub-signature-256'] || headers?.['X-Hub-Signature-256'] || '');
  if (!header.startsWith('sha256=')) {
    return { ok: false, status: 401, reason: 'Missing X-Hub-Signature-256 header.' };
  }
  const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  const received = header.slice('sha256='.length);
  const expectedBuf = Buffer.from(expected, 'hex');
  const receivedBuf = Buffer.from(received, 'hex');
  if (expectedBuf.length !== receivedBuf.length || !crypto.timingSafeEqual(expectedBuf, receivedBuf)) {
    return { ok: false, status: 401, reason: 'Invalid webhook signature.' };
  }
  return { ok: true };
}

export function verifyWhatsAppWebhookChallenge(query, env = process.env) {
  const mode = String(query?.['hub.mode'] || '');
  const token = String(query?.['hub.verify_token'] || '');
  const challenge = String(query?.['hub.challenge'] || '');
  const expected = envValue(env, 'WHATSAPP_VERIFY_TOKEN') || envValue(env, 'META_WEBHOOK_VERIFY_TOKEN');
  if (mode === 'subscribe' && expected && token === expected) {
    return { ok: true, status: 200, body: challenge };
  }
  return { ok: false, status: 403, body: 'Forbidden' };
}

export function parseInboundWhatsAppMessage(message) {
  const base = {
    wamid: message?.id || null,
    from: message?.from || null,
    timestamp: message?.timestamp ? new Date(Number(message.timestamp) * 1000).toISOString() : new Date().toISOString(),
    type: message?.type || 'unknown',
    reply_to_wamid: message?.context?.id || null,
    text: null,
    button: null,
    media_id: null,
    is_opt_out: false,
  };
  if (message?.type === 'text') {
    base.text = String(message?.text?.body || '');
  } else if (message?.type === 'button') {
    base.text = String(message?.button?.text || message?.button?.payload || '');
    base.button = message?.button || null;
  } else if (message?.type === 'interactive') {
    const interactive = message?.interactive || {};
    base.text = String(
      interactive?.button_reply?.title ||
        interactive?.list_reply?.title ||
        interactive?.nfm_reply?.response_json ||
        ''
    );
    base.button = interactive?.button_reply || interactive?.list_reply || interactive?.nfm_reply || null;
  } else if (message?.type === 'image' || message?.type === 'document' || message?.type === 'audio' || message?.type === 'video') {
    const media = message?.[message.type] || {};
    base.media_id = media?.id || null;
    base.text = media?.caption || null;
  }
  const lower = String(base.text || '').trim().toLowerCase();
  base.is_opt_out = ['stop', 'unsubscribe', 'opt out', 'optout', 'cancel'].includes(lower);
  return base;
}

export async function recordWhatsAppWebhookEvent(env, eventId, payload) {
  const sb = getSupabase(env);
  const row = {
    event_id: eventId,
    object_type: payload?.object || null,
    field: payload?.field || null,
    account_id: payload?.accountId || null,
    waba_id: payload?.wabaId || null,
    phone_number_id: payload?.phoneNumberId || null,
    payload: payload?.payload || null,
    received_at: new Date().toISOString(),
  };
  const { error } = await sb.from('whatsapp_webhook_events').insert(row);
  if (error) {
    // Unique violation means duplicate delivery — safe to ignore.
    if (/duplicate|unique/i.test(error.message || '')) return { duplicate: true };
    // If table missing, don't block webhook processing.
    return { duplicate: false, error: error.message };
  }
  return { duplicate: false };
}

export async function findAccountIdByPhoneNumberId(env, phoneNumberId) {
  if (!phoneNumberId) return null;
  const sb = getSupabase(env);
  const { data } = await sb
    .from('account_channel_integrations')
    .select('account_id')
    .eq('channel', 'whatsapp')
    .eq('phone_number_id', String(phoneNumberId))
    .limit(1)
    .maybeSingle();
  return data?.account_id || null;
}

export async function handleWhatsAppWebhookPayload(env, body) {
  const sb = getSupabase(env);
  const entries = Array.isArray(body?.entry) ? body.entry : [];
  const summary = { statuses: 0, messages: 0, template_updates: 0, ignored: 0 };

  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const field = change?.field;
      const value = change?.value || {};

      if (field === 'message_template_status_update') {
        summary.template_updates += 1;
        // Update template status in metadata for matching WABA.
        const templateName = value?.message_template_name;
        const event = value?.event;
        if (templateName && event) {
          // entry.id is the WABA ID for message_template_status_update events.
          const businessId = value?.waba_id ? String(value.waba_id) : entry?.id ? String(entry.id) : null;
          // Best-effort: find integrations by waba_id (entry.id is waba id for this field).
          if (businessId) {
            const { data: rows } = await sb
              .from('account_channel_integrations')
              .select('id, metadata')
              .eq('channel', 'whatsapp')
              .eq('waba_id', businessId);
            for (const row of rows || []) {
              const templates = Array.isArray(row?.metadata?.templates) ? [...row.metadata.templates] : [];
              const idx = templates.findIndex((t) => t?.name === templateName);
              const next = { name: templateName, status: event, language: value?.message_template_language || null, updated_at: new Date().toISOString() };
              if (idx >= 0) templates[idx] = { ...templates[idx], ...next };
              else templates.push(next);
              await sb
                .from('account_channel_integrations')
                .update({ metadata: { ...(row.metadata || {}), templates, templates_synced_at: new Date().toISOString() }, updated_at: new Date().toISOString() })
                .eq('id', row.id);
            }
          }
        }
        continue;
      }

      // messages field
      const metadata = value?.metadata || {};
      const phoneNumberId = metadata?.phone_number_id ? String(metadata.phone_number_id) : null;
      const accountId = await findAccountIdByPhoneNumberId(env, phoneNumberId);

      const statuses = Array.isArray(value?.statuses) ? value.statuses : [];
      for (const status of statuses) {
        summary.statuses += 1;
        const wamid = status?.id;
        if (!wamid) continue;
        const state = String(status?.status || '').toLowerCase(); // sent, delivered, read, failed
        const errorMessage = status?.errors?.[0]?.title || status?.errors?.[0]?.message || null;
        const update = {
          delivery_state: state || 'unknown',
          error_message: errorMessage,
          updated_at: new Date().toISOString(),
        };
        let q = sb.from('outreach_log').update(update).eq('provider_message_id', wamid);
        if (accountId) q = q.eq('account_id', accountId);
        const { data: updated } = await q.select('id');
        // Fallback: match by recipient + recent outbound if wamid missing match (rare).
        if ((!updated || updated.length === 0) && status?.recipient_id) {
          const toPhone = normalizePhone(status.recipient_id);
          let q2 = sb
            .from('outreach_log')
            .update(update)
            .eq('channel', 'whatsapp')
            .eq('direction', 'outbound')
            .eq('to_phone', toPhone)
            .order('sent_at', { ascending: false })
            .limit(1);
          if (accountId) q2 = q2.eq('account_id', accountId);
          await q2;
        }
      }

      const messages = Array.isArray(value?.messages) ? value.messages : [];
      for (const message of messages) {
        summary.messages += 1;
        const parsed = parseInboundWhatsAppMessage(message);
        const fromPhone = normalizePhone(parsed.from);
        // Dedupe by wamid.
        if (parsed.wamid) {
          const { data: existing } = await sb
            .from('outreach_log')
            .select('id')
            .eq('provider_message_id', parsed.wamid)
            .limit(1)
            .maybeSingle();
          if (existing?.id) continue;
        }

        // Try to associate to the most recent outbound thread to this phone.
        let entityId = null;
        let entityType = 'recovery_outreach';
        if (accountId) {
          const { data: thread } = await sb
            .from('outreach_log')
            .select('entity_id, entity_type')
            .eq('account_id', accountId)
            .eq('channel', 'whatsapp')
            .eq('to_phone', fromPhone)
            .order('sent_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (thread?.entity_id) {
            entityId = thread.entity_id;
            entityType = thread.entity_type || entityType;
          }
        }

        await sb.from('outreach_log').insert({
          account_id: accountId || 'unknown',
          entity_type: entityType,
          entity_id: entityId,
          channel: 'whatsapp',
          direction: 'inbound',
          message_type: parsed.type,
          to_phone: metadata?.display_phone_number ? normalizePhone(metadata.display_phone_number) : null,
          from_phone: fromPhone,
          body: parsed.text,
          delivery_state: 'received',
          provider_message_id: parsed.wamid,
          reply_to_wamid: parsed.reply_to_wamid,
          fallback_used: false,
          metadata: {
            raw: message,
            button: parsed.button,
            media_id: parsed.media_id,
            is_opt_out: parsed.is_opt_out,
            phone_number_id: phoneNumberId,
          },
          sent_at: parsed.timestamp,
          updated_at: new Date().toISOString(),
        });

        // Optional: mark opt-out on outreach_log metadata; no auto-reply (agent is opt-in per guide).
      }

      if (statuses.length === 0 && messages.length === 0 && field !== 'message_template_status_update') {
        summary.ignored += 1;
      }
    }
  }

  return summary;
}

export function getDefaultWhatsAppTemplates() {
  return DEFAULT_TEMPLATES.map((t) => ({ name: t.name, language: t.language, category: t.category }));
}
