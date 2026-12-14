/**
 * Password reset helpers for the custom Credentials-table auth flow.
 *
 * The reset token is only ever emailed to the customer. Supabase stores its
 * SHA-256 hash, so a database leak cannot be used to hijack an account.
 */

import { createClient } from '@supabase/supabase-js';
import { createHash, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import { validateEmailFormat } from '../src/lib/contactValidation.mjs';

const RESET_TTL_MS = 30 * 60 * 1000;
export const PASSWORD_MIN_LENGTH = 8;
const RESET_COOLDOWN_MS = 60 * 1000;
const RESET_EMAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_EMAIL_REQUESTS_PER_WINDOW = 3;
const IP_RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FORGOT_IP_REQUESTS = 10;
const MAX_RESET_IP_REQUESTS = 20;
const MAX_TRACKED_IPS = 2000;
const PBKDF2_ITERATIONS = 100000;
const PBKDF2_KEY_LENGTH = 32;
const PBKDF2_SALT_BYTES = 16;

const ipRateBuckets = new Map();

export function resetRateLimitsForTests() {
  ipRateBuckets.clear();
}

function envValue(env, key) {
  return env?.[key] || process.env[key] || '';
}

function isProductionEnv(env) {
  return (
    String(envValue(env, 'NODE_ENV')).toLowerCase() === 'production' ||
    String(envValue(env, 'VERCEL_ENV')).toLowerCase() === 'production' ||
    String(envValue(env, 'VERCEL')) === '1'
  );
}

function normalizeOrigin(raw, defaultProtocol = 'https') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `${defaultProtocol}://${trimmed}`;
  try {
    const parsed = new URL(withProtocol);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

function isLocalhostOrigin(origin) {
  try {
    const { hostname } = new URL(origin);
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  } catch {
    return false;
  }
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader?.('Content-Type', 'application/json; charset=utf-8');
  res.setHeader?.('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function getAllowedOrigins(req, env) {
  const allowed = new Set();
  const candidates = [
    [envValue(env, 'APP_URL'), 'https'],
    [envValue(env, 'SITE_URL'), 'https'],
    [envValue(env, 'PUBLIC_APP_URL'), 'https'],
    [envValue(env, 'APP_BASE_URL'), 'https'],
    [envValue(env, 'VITE_DASHBOARD_URL'), 'http'],
    [envValue(env, 'VERCEL_PROJECT_PRODUCTION_URL'), 'https'],
    [envValue(env, 'VERCEL_URL'), 'https'],
  ];

  for (const [value, proto] of candidates) {
    const origin = normalizeOrigin(value, proto);
    if (origin) allowed.add(origin);
  }
  allowed.add('https://receivables.scalepods.tech');

  if (!isProductionEnv(env) && req?.headers?.host) {
    const proto = String(req?.headers?.['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const hostOrigin = normalizeOrigin(`${proto}://${req.headers.host}`, proto);
    if (hostOrigin && isLocalhostOrigin(hostOrigin)) {
      allowed.add(hostOrigin);
    }
  }

  return allowed;
}

function cors(req, res, env) {
  const requestOrigin = normalizeOrigin(req?.headers?.origin || '', 'https');
  const allowedOrigins = getAllowedOrigins(req, env);
  const isOriginAllowed =
    Boolean(requestOrigin) &&
    (allowedOrigins.has(requestOrigin) || (!isProductionEnv(env) && isLocalhostOrigin(requestOrigin)));

  if (isOriginAllowed) {
    res.setHeader?.('Access-Control-Allow-Origin', requestOrigin);
    res.setHeader?.('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader?.('Vary', 'Origin');
  res.setHeader?.('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader?.('Access-Control-Allow-Headers', 'Accept, Content-Type');
}

function getClientIp(req) {
  const forwarded = String(req?.headers?.['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  if (forwarded) return forwarded;
  const realIp = String(req?.headers?.['x-real-ip'] || '').trim();
  if (realIp) return realIp;
  return String(req?.socket?.remoteAddress || req?.ip || 'local');
}

function consumeIpRateLimit(namespace, ip, maxRequests, windowMs) {
  const now = Date.now();
  const key = `${namespace}:${ip}`;
  const cutoff = now - windowMs;
  const existing = (ipRateBuckets.get(key) || []).filter((ts) => ts > cutoff);

  if (existing.length >= maxRequests) {
    ipRateBuckets.set(key, existing);
    const retryAfterSeconds = Math.max(1, Math.ceil((existing[0] + windowMs - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  existing.push(now);
  ipRateBuckets.set(key, existing);

  // Prevent unbounded growth across long-lived server processes.
  if (ipRateBuckets.size > MAX_TRACKED_IPS) {
    for (const [entryKey, timestamps] of ipRateBuckets) {
      if (!timestamps.some((ts) => ts > now - IP_RATE_WINDOW_MS)) {
        ipRateBuckets.delete(entryKey);
      }
      if (ipRateBuckets.size <= MAX_TRACKED_IPS / 2) break;
    }
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return req.body.trim() ? JSON.parse(req.body) : {};

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

export function getPasswordResetSupabaseClient(env) {
  const url = envValue(env, 'SUPABASE_URL') || envValue(env, 'VITE_SUPABASE_URL');
  const key =
    envValue(env, 'SUPABASE_SERVICE_ROLE_KEY') ||
    envValue(env, 'SUPABASE_ANON_KEY') ||
    envValue(env, 'VITE_SUPABASE_ANON_KEY');

  if (!url || !key) {
    throw new Error('Supabase is not configured for password reset.');
  }

  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function getResetSecret(env) {
  const configured =
    envValue(env, 'PASSWORD_RESET_SECRET') ||
    envValue(env, 'DRAFT_SIGNING_SECRET') ||
    envValue(env, 'SUPABASE_SERVICE_ROLE_KEY') ||
    envValue(env, 'ANTHROPIC_API_KEY');
  if (configured) return configured;

  if (isProductionEnv(env)) {
    throw new Error('Password reset secret is not configured. Set PASSWORD_RESET_SECRET.');
  }
  return 'recovr-dev-password-reset-secret';
}

export function hashResetToken(token, env = process.env) {
  return createHash('sha256').update(`${getResetSecret(env)}:${token}`).digest('hex');
}

export function hashPassword(password) {
  const salt = randomBytes(PBKDF2_SALT_BYTES);
  const derived = pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, PBKDF2_KEY_LENGTH, 'sha256');
  return `pbkdf2:${PBKDF2_ITERATIONS}:${salt.toString('hex')}:${derived.toString('hex')}`;
}

export function verifyStoredPassword(plainText, storedValue) {
  if (!plainText || !storedValue) return false;
  const rawStored = String(storedValue);
  const rawPlain = String(plainText);

  if (rawStored.startsWith('pbkdf2:')) {
    const parts = rawStored.split(':');
    if (parts.length !== 4) return false;
    const iterations = parseInt(parts[1], 10);
    const saltHex = parts[2];
    const expectedHex = parts[3];
    if (!Number.isFinite(iterations) || iterations <= 0 || !saltHex || !expectedHex) {
      return false;
    }
    try {
      const salt = Buffer.from(saltHex, 'hex');
      const expected = Buffer.from(expectedHex, 'hex');
      if (!salt.length || !expected.length) return false;
      const derived = pbkdf2Sync(rawPlain, salt, iterations, expected.length, 'sha256');
      return derived.length === expected.length && timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  const a = Buffer.from(rawPlain, 'utf8');
  const b = Buffer.from(rawStored, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

export function getRequestOrigin(req, env = process.env) {
  const explicitOrigin =
    normalizeOrigin(envValue(env, 'APP_URL'), 'https') ||
    normalizeOrigin(envValue(env, 'SITE_URL'), 'https') ||
    normalizeOrigin(envValue(env, 'PUBLIC_APP_URL'), 'https') ||
    normalizeOrigin(envValue(env, 'APP_BASE_URL'), 'https');
  if (explicitOrigin) return explicitOrigin;

  if (isProductionEnv(env)) {
    const prodOrigin =
      normalizeOrigin(envValue(env, 'VERCEL_PROJECT_PRODUCTION_URL'), 'https') ||
      normalizeOrigin(envValue(env, 'VERCEL_URL'), 'https') ||
      normalizeOrigin(envValue(env, 'VITE_DASHBOARD_URL'), 'https');
    if (prodOrigin && !isLocalhostOrigin(prodOrigin)) return prodOrigin;
    throw new Error('Password reset origin is not configured. Set APP_URL.');
  }

  const originHeader = normalizeOrigin(req?.headers?.origin || '', 'http');
  if (originHeader && isLocalhostOrigin(originHeader)) return originHeader;

  const host = String(req?.headers?.host || '').trim();
  if (host) {
    const protocol = String(req?.headers?.['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const hostOrigin = normalizeOrigin(`${protocol}://${host}`, protocol);
    if (hostOrigin && isLocalhostOrigin(hostOrigin)) return hostOrigin;
  }

  return normalizeOrigin(envValue(env, 'VITE_DASHBOARD_URL'), 'http') || 'http://localhost:5173';
}

function buildResetUrl(origin, token) {
  return `${origin}/reset-password?token=${encodeURIComponent(token)}`;
}

function buildEmailContent({ to, name, companyName, resetUrl }) {
  const safeName = String(name || 'there').trim() || 'there';
  const safeCompany = String(companyName || '').trim();
  const safeEmail = String(to || '').trim();
  const accountLabel = safeEmail ? ` (${safeEmail})` : '';
  const workspaceLine = safeCompany ? ` for ${safeCompany}` : '';

  const text = [
    `Hi ${safeName},`,
    '',
    `We received a request to reset the password for your ScalePods account${workspaceLine}${accountLabel}.`,
    `Open this link to choose a new password: ${resetUrl}`,
    '',
    'This link expires in 30 minutes and can only be used once.',
    'If you did not request a password reset, you can safely ignore this email — your current password will stay the same.',
  ].join('\n');

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#18181b;background:#ffffff;border:1px solid #e4e4e7;border-radius:12px">
      <div style="font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#6d28d9;margin-bottom:16px">ScalePods</div>
      <h2 style="margin:0 0 14px;font-size:20px;line-height:1.3;color:#09090b">Reset your password</h2>
      <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#27272a">Hi ${escapeHtml(safeName)},</p>
      <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#27272a">
        We received a request to reset the password for your ScalePods account${safeCompany ? ` (${escapeHtml(safeCompany)})` : ''}${safeEmail ? ` associated with <strong>${escapeHtml(safeEmail)}</strong>` : ''}. Click the button below to choose a new password:
      </p>
      <p style="margin:24px 0">
        <a href="${escapeHtml(resetUrl)}" style="background:#7c3aed;color:#ffffff;padding:12px 22px;border-radius:10px;text-decoration:none;font-size:14px;font-weight:600;display:inline-block">Reset Password</a>
      </p>
      <p style="margin:0 0 10px;font-size:12px;line-height:1.5;color:#52525b">
        This link expires in <strong>30 minutes</strong> and can only be used once.
      </p>
      <p style="margin:0 0 18px;font-size:12px;line-height:1.5;color:#52525b">
        If you didn't request a password reset, you can safely ignore this email — your current password will stay the same.
      </p>
      <hr style="border:none;border-top:1px solid #e4e4e7;margin:18px 0" />
      <p style="margin:0 0 6px;font-size:11px;color:#71717a">Button not working? Copy and paste this link into your browser:</p>
      <p style="margin:0;font-size:11px;line-height:1.5;word-break:break-all;color:#6d28d9">${escapeHtml(resetUrl)}</p>
    </div>
  `.trim();

  return { text, html };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function sendResetEmail(env, { to, name, companyName = '', resetUrl }) {
  const { text, html } = buildEmailContent({ to, name, companyName, resetUrl });
  const webhookUrl =
    envValue(env, 'PASSWORD_RESET_WEBHOOK_URL') || envValue(env, 'FORGOT_PASSWORD_WEBHOOK_URL');

  const payload = {
    type: 'password_reset',
    to,
    name: name || '',
    company_name: companyName || '',
    subject: 'Reset your ScalePods password',
    text,
    html,
    reset_url: resetUrl,
    expires_in_minutes: 30,
  };

  if (webhookUrl) {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const rawBody = await response.text().catch(() => '');
    let parsedBody = null;
    if (rawBody) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        parsedBody = null;
      }
    }

    if (parsedBody?.accountExists === false) {
      return {
        sent: false,
        accountNotFound: true,
        message: parsedBody?.message || NO_ACCOUNT_MESSAGE,
      };
    }
    if (!response.ok) {
      throw new Error(`Password reset email webhook failed (${response.status})`);
    }
    return { sent: true, provider: 'webhook' };
  }

  const resendKey = envValue(env, 'RESEND_API_KEY');
  const from = envValue(env, 'EMAIL_FROM') || envValue(env, 'PASSWORD_RESET_FROM_EMAIL');
  if (resendKey && from) {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from, to: [to], subject: payload.subject, html, text }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`Password reset email failed (${response.status}) ${detail.slice(0, 200)}`);
    }
    return { sent: true, provider: 'resend' };
  }

  return { sent: false, reason: 'EMAIL_DELIVERY_NOT_CONFIGURED' };
}

const GENERIC_FORGOT_MESSAGE =
  'A password reset link has been sent to your email.';
const NO_ACCOUNT_MESSAGE =
  'No account found with this email. Please sign up.';

async function findCredentialRow(supabase, email) {
  const attempts = [
    supabase.from('Credentials').select('*').ilike('Email', email).maybeSingle(),
  ];

  for (const attempt of attempts) {
    const { data, error } = await attempt;
    if (error && String(error.message || '').toLowerCase().includes('column')) continue;
    if (data) return data;
  }

  const lower = await supabase
    .from('Credentials')
    .select('*')
    .ilike('email', email)
    .maybeSingle();
  return lower.data || null;
}

async function isEmailRateLimited(supabase, email, nowMs) {
  const windowStartIso = new Date(nowMs - RESET_EMAIL_WINDOW_MS).toISOString();
  const { data, error } = await supabase
    .from('password_reset_tokens')
    .select('created_at')
    .eq('email', email)
    .gte('created_at', windowStartIso)
    .order('created_at', { ascending: false })
    .limit(MAX_EMAIL_REQUESTS_PER_WINDOW);

  if (error) return { error, throttled: false };
  const rows = Array.isArray(data) ? data : [];
  if (rows.length >= MAX_EMAIL_REQUESTS_PER_WINDOW) {
    return { error: null, throttled: true };
  }

  const latestMs = rows[0]?.created_at ? Date.parse(rows[0].created_at) : NaN;
  if (!Number.isNaN(latestMs) && nowMs - latestMs < RESET_COOLDOWN_MS) {
    return { error: null, throttled: true };
  }

  return { error: null, throttled: false };
}

export async function handleForgotPassword(req, res, env = process.env, deps = {}) {
  cors(req, res, env);
  if (req.method === 'OPTIONS') {
    res.statusCode = 200;
    return res.end();
  }
  if (req.method !== 'POST') {
    return sendJson(res, 405, { success: false, message: 'Method not allowed' });
  }

  const ipLimit = consumeIpRateLimit('forgot', getClientIp(req), MAX_FORGOT_IP_REQUESTS, IP_RATE_WINDOW_MS);
  if (!ipLimit.allowed) {
    res.setHeader?.('Retry-After', String(ipLimit.retryAfterSeconds));
    return sendJson(res, 429, {
      success: false,
      message: 'Too many password reset requests. Please wait a few minutes and try again.',
    });
  }

  try {
    const body = await readJsonBody(req);
    const email = normalizeEmail(body.email ?? body.customerEmail);
    const emailCheck = validateEmailFormat(email);
    if (!emailCheck.isValid) {
      return sendJson(res, 400, { success: false, message: emailCheck.error || 'Enter a valid email address.' });
    }

    const origin = getRequestOrigin(req, env);
    const supabase = deps.supabase || getPasswordResetSupabaseClient(env);
    const row = await findCredentialRow(supabase, email);

    if (!row) {
      return sendJson(res, 404, { success: false, message: NO_ACCOUNT_MESSAGE });
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const throttle = await isEmailRateLimited(supabase, email, nowMs);
    if (throttle.error) {
      console.error('Password reset throttle check failed:', throttle.error.message);
      return sendJson(res, 500, {
        success: false,
        message: 'Unable to start a password reset right now. Please try again.',
      });
    }
    if (throttle.throttled) {
      return sendJson(res, 429, {
        success: false,
        message: 'A password reset link was recently sent. Please wait a minute before trying again.',
      });
    }

    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashResetToken(token, env);
    const expiresAt = new Date(nowMs + RESET_TTL_MS).toISOString();

    // Invalidate any prior unused links for this email before issuing the new one.
    const { error: invalidateError } = await supabase
      .from('password_reset_tokens')
      .update({ used_at: nowIso })
      .eq('email', email)
      .is('used_at', null);
    if (invalidateError) {
      console.error('Failed to invalidate prior reset tokens:', invalidateError.message);
      return sendJson(res, 500, {
        success: false,
        message: 'Unable to start a password reset right now. Please try again.',
      });
    }

    const { error: insertError } = await supabase.from('password_reset_tokens').insert([{
      email,
      token_hash: tokenHash,
      expires_at: expiresAt,
      created_at: nowIso,
    }]);
    if (insertError) {
      console.error('Password reset token insert failed:', insertError.message);
      return sendJson(res, 500, {
        success: false,
        message: 'Unable to start a password reset right now. Please try again.',
      });
    }

    const resetUrl = buildResetUrl(origin, token);
    const name = row.Name ?? row.name ?? '';
    const companyName = row.companyName ?? row.company_name ?? '';
    const emailSender = deps.sendResetEmail || sendResetEmail;

    let delivery = { sent: false, reason: 'EMAIL_DELIVERY_NOT_CONFIGURED' };
    let deliveryError = null;
    try {
      delivery = await emailSender(env, { to: email, name, companyName, resetUrl });
    } catch (emailError) {
      deliveryError = emailError;
      console.error('Password reset email delivery failed:', emailError.message);
    }

    if (delivery?.accountNotFound) {
      return sendJson(res, 404, {
        success: false,
        message: delivery.message || NO_ACCOUNT_MESSAGE,
      });
    }

    const isProd = isProductionEnv(env);
    if (deliveryError && isProd) {
      return sendJson(res, 502, {
        success: false,
        message: 'Unable to send the reset email right now. Please try again.',
      });
    }

    return sendJson(res, 200, {
      success: true,
      message: GENERIC_FORGOT_MESSAGE,
      // Local dev helper only: no provider is configured in a fresh checkout.
      ...(!delivery.sent && !isProd ? { devResetUrl: resetUrl } : {}),
    });
  } catch (error) {
    console.error('Forgot password error:', error);
    return sendJson(res, 500, {
      success: false,
      message: error?.message || 'Unable to start a password reset right now.',
    });
  }
}

async function updateCredentialPassword(supabase, email, passwordHash, changedAtIso) {
  const attempts = [
    { filterCol: 'Email', payload: { Password: passwordHash, password_changed_at: changedAtIso } },
    { filterCol: 'Email', payload: { Password: passwordHash } },
    { filterCol: 'email', payload: { password: passwordHash, password_changed_at: changedAtIso } },
    { filterCol: 'email', payload: { password: passwordHash } },
  ];

  let lastError = null;
  for (const attempt of attempts) {
    const { error } = await supabase
      .from('Credentials')
      .update(attempt.payload)
      .ilike(attempt.filterCol, email);
    if (!error) return null;
    lastError = error;
    const msg = String(error.message || '').toLowerCase();
    const isMissingColumn = msg.includes('column') || msg.includes('schema cache');
    if (!isMissingColumn) return error;
  }

  return lastError;
}

export async function handleResetPassword(req, res, env = process.env, deps = {}) {
  cors(req, res, env);
  if (req.method === 'OPTIONS') {
    res.statusCode = 200;
    return res.end();
  }
  if (req.method !== 'POST') {
    return sendJson(res, 405, { success: false, message: 'Method not allowed' });
  }

  const ipLimit = consumeIpRateLimit('reset', getClientIp(req), MAX_RESET_IP_REQUESTS, IP_RATE_WINDOW_MS);
  if (!ipLimit.allowed) {
    res.setHeader?.('Retry-After', String(ipLimit.retryAfterSeconds));
    return sendJson(res, 429, {
      success: false,
      message: 'Too many password reset attempts. Please wait a few minutes and try again.',
    });
  }

  try {
    const body = await readJsonBody(req);
    const token = String(body.token || '').trim();
    const password = String(body.password || '');

    if (!token) {
      return sendJson(res, 400, { success: false, message: 'This reset link is invalid.' });
    }
    if (password.length < PASSWORD_MIN_LENGTH) {
      return sendJson(res, 400, {
        success: false,
        message: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`,
      });
    }

    const supabase = deps.supabase || getPasswordResetSupabaseClient(env);
    const tokenHash = hashResetToken(token, env);
    const nowIso = new Date().toISOString();

    // Claim the token atomically: two concurrent submissions must not both be
    // allowed to use the same link.
    const { data: resetRow, error: claimError } = await supabase
      .from('password_reset_tokens')
      .update({ used_at: nowIso })
      .eq('token_hash', tokenHash)
      .is('used_at', null)
      .gt('expires_at', nowIso)
      .select('id,email,token_hash,expires_at,used_at')
      .maybeSingle();

    if (claimError) {
      console.error('Password reset token lookup failed:', claimError.message);
      return sendJson(res, 500, {
        success: false,
        message: 'Unable to validate the reset link right now. Please try again.',
      });
    }
    if (!resetRow) {
      return sendJson(res, 400, {
        success: false,
        message: 'This reset link is invalid or has expired. Request a new one.',
      });
    }

    const updateError = await updateCredentialPassword(
      supabase,
      resetRow.email,
      hashPassword(password),
      nowIso
    );
    if (updateError) {
      console.error('Password update failed:', updateError.message);
      // Allow another attempt if the write itself failed; the customer still
      // has a valid, unexpired link in their email.
      await supabase
        .from('password_reset_tokens')
        .update({ used_at: null })
        .eq('id', resetRow.id);
      return sendJson(res, 500, {
        success: false,
        message: 'Unable to update the password right now. Please try again.',
      });
    }

    return sendJson(res, 200, {
      success: true,
      message: 'Password updated. You can now log in with your new password.',
    });
  } catch (error) {
    console.error('Reset password error:', error);
    return sendJson(res, 500, {
      success: false,
      message: error?.message || 'Unable to reset the password right now.',
    });
  }
}

export async function handleChangePassword(req, res, env = process.env, deps = {}) {
  cors(req, res, env);
  if (req.method === 'OPTIONS') {
    res.statusCode = 200;
    return res.end();
  }
  if (req.method !== 'POST') {
    return sendJson(res, 405, { success: false, message: 'Method not allowed' });
  }

  const ipLimit = consumeIpRateLimit('change', getClientIp(req), MAX_RESET_IP_REQUESTS, IP_RATE_WINDOW_MS);
  if (!ipLimit.allowed) {
    res.setHeader?.('Retry-After', String(ipLimit.retryAfterSeconds));
    return sendJson(res, 429, {
      success: false,
      message: 'Too many password change attempts. Please wait a few minutes and try again.',
    });
  }

  try {
    const body = await readJsonBody(req);
    const email = normalizeEmail(body.email);
    const requestedUid = String(body.customer_uid ?? body.customerUid ?? body.uid ?? '').trim();
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');

    const emailCheck = validateEmailFormat(email);
    if (!emailCheck.isValid) {
      return sendJson(res, 400, {
        success: false,
        message: emailCheck.error || 'A valid account email is required.',
      });
    }
    if (!currentPassword) {
      return sendJson(res, 400, {
        success: false,
        message: 'Enter your current password.',
      });
    }
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      return sendJson(res, 400, {
        success: false,
        message: `New password must be at least ${PASSWORD_MIN_LENGTH} characters.`,
      });
    }
    if (newPassword === currentPassword) {
      return sendJson(res, 400, {
        success: false,
        message: 'New password must be different from your current password.',
      });
    }

    const supabase = deps.supabase || getPasswordResetSupabaseClient(env);
    const row = await findCredentialRow(supabase, email);
    if (!row) {
      return sendJson(res, 404, {
        success: false,
        message: NO_ACCOUNT_MESSAGE,
      });
    }

    const rowUid = String(row.customer_uid ?? row.uid ?? '').trim();
    if (requestedUid && requestedUid !== 'local_user' && rowUid && requestedUid !== rowUid && requestedUid !== String(row.id || '')) {
      return sendJson(res, 403, {
        success: false,
        message: 'Account verification mismatch. Please sign in again.',
      });
    }

    const storedPassword = row.Password ?? row.password;
    if (!verifyStoredPassword(currentPassword, storedPassword)) {
      return sendJson(res, 401, {
        success: false,
        message: 'Current password is incorrect.',
      });
    }

    const nowIso = new Date().toISOString();
    const updateError = await updateCredentialPassword(
      supabase,
      email,
      hashPassword(newPassword),
      nowIso
    );
    if (updateError) {
      console.error('Change password write failed:', updateError.message);
      return sendJson(res, 500, {
        success: false,
        message: 'Unable to update your password right now. Please try again.',
      });
    }

    return sendJson(res, 200, {
      success: true,
      message: 'Password updated. Older sessions have been signed out.',
      passwordChangedAt: nowIso,
    });
  } catch (error) {
    console.error('Change password error:', error);
    return sendJson(res, 500, {
      success: false,
      message: error?.message || 'Unable to change your password right now.',
    });
  }
}
