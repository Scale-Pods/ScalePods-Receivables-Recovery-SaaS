/**
 * Password reset helpers for the custom Credentials-table auth flow.
 *
 * The reset token is only ever emailed to the customer. Supabase stores its
 * SHA-256 hash, so a database leak cannot be used to hijack an account.
 */

import { createClient } from '@supabase/supabase-js';
import { createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import { validateEmailFormat } from '../src/lib/contactValidation.mjs';

const RESET_TTL_MS = 30 * 60 * 1000;
const PBKDF2_ITERATIONS = 100000;
const PBKDF2_KEY_LENGTH = 32;
const PBKDF2_SALT_BYTES = 16;

function envValue(env, key) {
  return env?.[key] || process.env[key] || '';
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader?.('Content-Type', 'application/json; charset=utf-8');
  res.setHeader?.('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function cors(res) {
  res.setHeader?.('Access-Control-Allow-Credentials', 'true');
  res.setHeader?.('Access-Control-Allow-Origin', '*');
  res.setHeader?.('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader?.('Access-Control-Allow-Headers', 'Accept, Content-Type');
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
  return (
    envValue(env, 'PASSWORD_RESET_SECRET') ||
    envValue(env, 'DRAFT_SIGNING_SECRET') ||
    envValue(env, 'SUPABASE_SERVICE_ROLE_KEY') ||
    envValue(env, 'ANTHROPIC_API_KEY') ||
    'recovr-password-reset-fallback'
  );
}

export function hashResetToken(token, env = process.env) {
  return createHash('sha256').update(`${getResetSecret(env)}:${token}`).digest('hex');
}

export function hashPassword(password) {
  const salt = randomBytes(PBKDF2_SALT_BYTES);
  const derived = pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, PBKDF2_KEY_LENGTH, 'sha256');
  return `pbkdf2:${PBKDF2_ITERATIONS}:${salt.toString('hex')}:${derived.toString('hex')}`;
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function getRequestOrigin(req, env) {
  const configured =
    envValue(env, 'APP_URL') || envValue(env, 'SITE_URL') || envValue(env, 'VITE_DASHBOARD_URL');
  if (configured) return configured.replace(/\/$/, '');

  const origin = req?.headers?.origin;
  if (origin) return String(origin).replace(/\/$/, '');

  const host = req?.headers?.host || 'localhost:5173';
  const protocol = String(req?.headers?.['x-forwarded-proto'] || 'http').split(',')[0].trim();
  return `${protocol}://${host}`;
}

function buildResetUrl(origin, token) {
  return `${origin}/reset-password?token=${encodeURIComponent(token)}`;
}

function buildEmailContent({ name, resetUrl }) {
  const safeName = String(name || 'there').trim() || 'there';
  const text = [
    `Hi ${safeName},`,
    '',
    'We received a request to reset your Recovr password.',
    `Open this link to choose a new password: ${resetUrl}`,
    '',
    'This link expires in 30 minutes and can only be used once.',
    'If you did not request this, you can safely ignore this email.',
  ].join('\n');

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#18181b">
      <h2 style="margin:0 0 16px;font-size:20px">Reset your Recovr password</h2>
      <p>Hi ${escapeHtml(safeName)},</p>
      <p>We received a request to reset your Recovr password. Click the button below to choose a new one.</p>
      <p style="margin:28px 0">
        <a href="${escapeHtml(resetUrl)}" style="background:#7c3aed;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:bold;display:inline-block">Create New Password</a>
      </p>
      <p style="font-size:12px;color:#71717a">This link expires in 30 minutes and can only be used once. If you did not request it, ignore this email.</p>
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

async function sendResetEmail(env, { to, name, resetUrl }) {
  const { text, html } = buildEmailContent({ name, resetUrl });
  const webhookUrl =
    envValue(env, 'PASSWORD_RESET_WEBHOOK_URL') || envValue(env, 'FORGOT_PASSWORD_WEBHOOK_URL');

  const payload = {
    type: 'password_reset',
    to,
    name: name || '',
    subject: 'Reset your Recovr password',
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
  'If an account exists for that email, a password reset link has been sent.';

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

export async function handleForgotPassword(req, res, env = process.env) {
  cors(res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 200;
    return res.end();
  }
  if (req.method !== 'POST') {
    return sendJson(res, 405, { success: false, message: 'Method not allowed' });
  }

  try {
    const body = await readJsonBody(req);
    const email = normalizeEmail(body.email ?? body.customerEmail);
    const emailCheck = validateEmailFormat(email);
    if (!emailCheck.isValid) {
      return sendJson(res, 400, { success: false, message: emailCheck.error || 'Enter a valid email address.' });
    }

    const supabase = getPasswordResetSupabaseClient(env);
    const row = await findCredentialRow(supabase, email);

    // Always return the same message so account existence is not leaked.
    if (!row) return sendJson(res, 200, { success: true, message: GENERIC_FORGOT_MESSAGE });

    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashResetToken(token, env);
    const expiresAt = new Date(Date.now() + RESET_TTL_MS).toISOString();

    const { error: insertError } = await supabase.from('password_reset_tokens').insert([{
      email,
      token_hash: tokenHash,
      expires_at: expiresAt,
      created_at: new Date().toISOString(),
    }]);
    if (insertError) {
      console.error('Password reset token insert failed:', insertError.message);
      return sendJson(res, 500, {
        success: false,
        message: 'Unable to start a password reset right now. Please try again.',
      });
    }

    const resetUrl = buildResetUrl(getRequestOrigin(req, env), token);
    const name = row.Name ?? row.name ?? '';

    let delivery = { sent: false, reason: 'EMAIL_DELIVERY_NOT_CONFIGURED' };
    try {
      delivery = await sendResetEmail(env, { to: email, name, resetUrl });
    } catch (emailError) {
      console.error('Password reset email delivery failed:', emailError.message);
    }

    const isProduction = String(envValue(env, 'NODE_ENV') || process.env.NODE_ENV) === 'production';
    return sendJson(res, 200, {
      success: true,
      message: GENERIC_FORGOT_MESSAGE,
      // Local dev helper only: no provider is configured in a fresh checkout.
      ...(!delivery.sent && !isProduction ? { devResetUrl: resetUrl } : {}),
    });
  } catch (error) {
    console.error('Forgot password error:', error);
    return sendJson(res, 500, {
      success: false,
      message: error?.message || 'Unable to start a password reset right now.',
    });
  }
}

async function updateCredentialPassword(supabase, email, passwordHash) {
  const uppercase = await supabase
    .from('Credentials')
    .update({ Password: passwordHash })
    .ilike('Email', email);
  if (!uppercase.error) return null;

  const lowercase = await supabase
    .from('Credentials')
    .update({ password: passwordHash })
    .ilike('email', email);
  if (!lowercase.error) return null;

  return uppercase.error;
}

export async function handleResetPassword(req, res, env = process.env) {
  cors(res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 200;
    return res.end();
  }
  if (req.method !== 'POST') {
    return sendJson(res, 405, { success: false, message: 'Method not allowed' });
  }

  try {
    const body = await readJsonBody(req);
    const token = String(body.token || '').trim();
    const password = String(body.password || '');

    if (!token) {
      return sendJson(res, 400, { success: false, message: 'This reset link is invalid.' });
    }
    if (password.length < 6) {
      return sendJson(res, 400, {
        success: false,
        message: 'Password must be at least 6 characters.',
      });
    }

    const supabase = getPasswordResetSupabaseClient(env);
    const tokenHash = hashResetToken(token, env);

    // Claim the token atomically: two concurrent submissions must not both be
    // allowed to use the same link.
    const { data: resetRow, error: claimError } = await supabase
      .from('password_reset_tokens')
      .update({ used_at: new Date().toISOString() })
      .eq('token_hash', tokenHash)
      .is('used_at', null)
      .gt('expires_at', new Date().toISOString())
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

    const updateError = await updateCredentialPassword(supabase, resetRow.email, hashPassword(password));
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
