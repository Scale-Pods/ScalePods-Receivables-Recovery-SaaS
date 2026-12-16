import { createClient } from '@supabase/supabase-js';
import crypto from 'node:crypto';
import { ensureCredentialProfileForAuthUser, findCredentialRow } from '../src/lib/supabaseAuthFlow.mjs';
import { validateEmailFormat } from '../src/lib/contactValidation.mjs';

const BLOCKED_EMAIL_DOMAINS = new Set([
  'gmail.com','googlemail.com','yahoo.com','yahoo.co.in','yahoo.co.uk','yahoo.com.br','yahoo.fr','yahoo.de','yahoo.es','ymail.com','rocketmail.com',
  'hotmail.com','hotmail.co.uk','hotmail.fr','outlook.com','outlook.in','live.com','msn.com','passport.com',
  'icloud.com','me.com','mac.com','aol.com','aim.com','proton.me','protonmail.com','protonmail.ch',
  'zoho.com','zohomail.com','mail.com','email.com','gmx.com','gmx.net','gmx.de','yandex.com','yandex.ru',
  'tutanota.com','tuta.com','fastmail.com','rediffmail.com','inbox.com',
  'mailinator.com','10minutemail.com','10minutemail.net','temp-mail.org','tempmail.com','guerrillamail.com','guerrillamailblock.com','throwawaymail.com','yopmail.com','yopmail.fr','sharklasers.com','trashmail.com','trashmail.net','getairmail.com','dispostable.com','burnermail.io','maildrop.cc','crazymailing.com','fakemailgenerator.com','nada.ltd','dropmail.me','mohmal.com','mytemp.email','generator.email',
]);

const MULTI_PART_TLDS = new Set([
  'co.in','net.in','org.in','gen.in','ind.in','nic.in','ac.in','edu.in','res.in','gov.in','mil.in',
  'com.au','net.au','org.au','edu.au','gov.au','co.uk','org.uk','me.uk','ltd.uk','plc.uk','net.uk',
  'co.nz','net.nz','org.nz','co.za','net.za','org.za','co.jp','ne.jp','or.jp','com.br','net.br','org.br','com.sg','edu.sg','gov.sg',
]);

const UNLIMITED_SEAT_DOMAINS = new Set(['scalepods.co']);
const TIER_SEAT_LIMITS = { free: 3, basic: 3, growth: 5, enterprise: 10 };
const TIER_HIERARCHY = { free: 1, basic: 2, growth: 3, enterprise: 4 };

function extractRootDomain(domainOrEmail) {
  if (!domainOrEmail) return '';
  let domain = domainOrEmail.includes('@')
    ? domainOrEmail.trim().toLowerCase().split('@')[1] || ''
    : domainOrEmail.trim().toLowerCase();
  domain = domain.replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  const parts = domain.split('.').filter(Boolean);
  if (parts.length <= 2) return domain;
  const lastTwo = parts.slice(-2).join('.');
  if (MULTI_PART_TLDS.has(lastTwo)) return parts.slice(-3).join('.');
  return parts.slice(-2).join('.');
}

function validateWorkEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return { isValid: false, domain: '', rootDomain: '', error: 'Email address is required.' };
  const formatCheck = validateEmailFormat(normalized);
  if (!formatCheck.isValid) return { isValid: false, domain: '', rootDomain: '', error: formatCheck.error || 'Please enter a valid email address.' };
  const domain = normalized.split('@')[1] || '';
  const rootDomain = extractRootDomain(domain);
  if (!domain || !domain.includes('.')) return { isValid: false, domain, rootDomain, error: 'Please enter a valid company work email address.' };
  if (BLOCKED_EMAIL_DOMAINS.has(domain) || BLOCKED_EMAIL_DOMAINS.has(rootDomain)) {
    return { isValid: false, domain, rootDomain, error: "Please sign up using your company's work email address (e.g., name@yourcompany.com). Personal email providers like Gmail and Yahoo are not permitted." };
  }
  return { isValid: true, domain, rootDomain };
}

function hasUnlimitedDomainSeats(domainOrEmail) {
  return UNLIMITED_SEAT_DOMAINS.has(extractRootDomain(domainOrEmail));
}

function getHighestTier(tierA, tierB) {
  const rankA = TIER_HIERARCHY[String(tierA || '').toLowerCase()] || 1;
  const rankB = TIER_HIERARCHY[String(tierB || '').toLowerCase()] || 1;
  return rankA >= rankB ? String(tierA || 'free').toLowerCase() : String(tierB || 'free').toLowerCase();
}

function getTierSeatLimit(tier) {
  return TIER_SEAT_LIMITS[String(tier || 'free').toLowerCase()] || 3;
}

function resolveDomainSeatPlan(tiers, accounts = tiers.length) {
  const tier = tiers.reduce((highest, current) => getHighestTier(highest, current || 'free'), 'free');
  const seats = getTierSeatLimit(tier);
  return { tier, seats, accounts, remaining: Math.max(0, seats - accounts) };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const iterations = 100000;
  const derived = crypto.pbkdf2Sync(String(password), salt, iterations, 32, 'sha256');
  return `pbkdf2:${iterations}:${salt.toString('hex')}:${derived.toString('hex')}`;
}

function getCurrencyCode(value, fallback = 'INR') {
  const raw = String(value || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(raw) ? raw : fallback;
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type, Authorization');
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 100_000) {
        reject(new Error('Request body too large.'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

export default async function handler(req, res, env = process.env, deps = {}) {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
  if (req.method !== 'POST') { sendJson(res, 405, { error: 'Method not allowed. Use POST.' }); return; }

  let payload;
  try {
    payload = req.body && typeof req.body === 'object' ? req.body : JSON.parse((await readBody(req)) || '{}');
  } catch {
    sendJson(res, 400, { error: 'Invalid JSON body.' });
    return;
  }

  const accessToken = String(payload.access_token || '').trim();
  if (!accessToken) { sendJson(res, 400, { error: 'Missing access_token.' }); return; }

  const supabaseUrl = env.SUPABASE_URL || env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  const anonKey = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  if ((!deps.adminClient || !deps.anonClient) && (!supabaseUrl || !serviceRoleKey || !anonKey)) {
    sendJson(res, 500, { error: 'Server auth configuration is missing.' });
    return;
  }

  const anonClient = deps.anonClient || createClient(supabaseUrl, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const adminClient = deps.adminClient || createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });

  try {
    const { data: userData, error: userError } = await anonClient.auth.getUser(accessToken);
    const authUser = userData?.user;
    if (userError || !authUser) {
      sendJson(res, 401, { error: userError?.message || 'Invalid session.' });
      return;
    }

    const depsProfile = { validateWorkEmail, resolveDomainSeatPlan, hasUnlimitedDomainSeats, hashPassword, getCurrencyCode };
    const result = await ensureCredentialProfileForAuthUser(adminClient, authUser, depsProfile);
    if (result.error || !result.account) {
      // If Supabase Auth auto-created an auth.users record during Google OAuth for a
      // disallowed personal email or blocked signup, remove it so it isn't left in Users.
      const existingCred = await findCredentialRow(adminClient, {
        email: authUser.email || '',
        uid: authUser.id || '',
      });
      if (!existingCred && authUser.id && adminClient?.auth?.admin?.deleteUser) {
        await adminClient.auth.admin.deleteUser(authUser.id).catch(() => {});
      }
      sendJson(res, 400, { error: result.error || 'Unable to provision workspace account.' });
      return;
    }

    sendJson(res, 200, { account: result.account });
  } catch (error) {
    console.error('auth-profile error:', error);
    sendJson(res, 500, { error: 'Unable to resolve account profile.' });
  }
}
