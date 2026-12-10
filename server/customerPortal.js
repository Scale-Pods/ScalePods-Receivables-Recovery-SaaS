import { createClient } from '@supabase/supabase-js';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { normalizeAuditLog, serializeAuditLog } from '../src/lib/auditTimeline.mjs';

export const PORTAL_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_PROOF_BYTES = 5 * 1024 * 1024; // 5 MB
const PORTAL_RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_PORTAL_REQUESTS_PER_IP = 60;
const ALLOWED_CHANNELS = new Set(['email', 'whatsapp', 'voice']);
const ALLOWED_PROOF_MIME = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

const portalIpBuckets = new Map();

function getClientIp(req) {
  const fwd = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || String(req?.socket?.remoteAddress || 'unknown');
}

function consumePortalRateLimit(ip) {
  const now = Date.now();
  if (portalIpBuckets.size > 2000) portalIpBuckets.clear();
  const entry = portalIpBuckets.get(ip);
  if (!entry || now - entry.windowStart > PORTAL_RATE_WINDOW_MS) {
    portalIpBuckets.set(ip, { windowStart: now, count: 1 });
    return true;
  }
  entry.count += 1;
  return entry.count <= MAX_PORTAL_REQUESTS_PER_IP;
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

function asText(value) {
  const s = String(value ?? '').trim();
  return s || '';
}

function normalizeEmail(value) {
  return asText(value).toLowerCase();
}

function normalizeGstin(value) {
  return asText(value).toUpperCase().replace(/\s+/g, '');
}

function toBase64Url(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function fromBase64Url(segment) {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

function cors(req, res) {
  const origin = req?.headers?.origin || '';
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-portal-secret, Authorization');
}

async function readJsonBody(req) {
  if (req?.body && typeof req.body === 'object') return req.body;
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 9 * 1024 * 1024) {
        reject(new Error('Request payload exceeds maximum limit.'));
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON request body.'));
      }
    });
    req.on('error', reject);
  });
}

function getSupabaseClient(env) {
  const url = envValue(env, 'SUPABASE_URL') || envValue(env, 'VITE_SUPABASE_URL');
  const key = envValue(env, 'SUPABASE_SERVICE_ROLE_KEY') || envValue(env, 'VITE_SUPABASE_ANON_KEY');
  if (!url || !key) {
    throw new Error('Supabase configuration missing on server.');
  }
  return createClient(url, key);
}

export function getCustomerPortalSecret(env = process.env) {
  const configured =
    envValue(env, 'CUSTOMER_PORTAL_SECRET') ||
    envValue(env, 'PASSWORD_RESET_SECRET') ||
    envValue(env, 'DRAFT_SIGNING_SECRET') ||
    envValue(env, 'SUPABASE_SERVICE_ROLE_KEY');
  if (configured) return configured;

  if (isProductionEnv(env)) {
    throw new Error('Customer portal signing secret is not configured.');
  }
  return 'scalepods-dev-customer-portal-secret';
}

function resolvePortalOrigin(req, env) {
  const configured =
    envValue(env, 'APP_URL') ||
    envValue(env, 'SITE_URL') ||
    envValue(env, 'PUBLIC_APP_URL') ||
    envValue(env, 'VERCEL_PROJECT_PRODUCTION_URL') ||
    envValue(env, 'VERCEL_URL') ||
    envValue(env, 'VITE_DASHBOARD_URL');

  if (configured) {
    const withProto = /^https?:\/\//i.test(configured) ? configured : `https://${configured}`;
    try {
      return new URL(withProto).origin;
    } catch {}
  }

  const originHeader = asText(req?.headers?.origin);
  if (originHeader) {
    try {
      return new URL(originHeader).origin;
    } catch {}
  }

  const host = asText(req?.headers?.host);
  if (host) {
    const proto = asText(req?.headers?.['x-forwarded-proto']).split(',')[0] || 'http';
    try {
      return new URL(`${proto}://${host}`).origin;
    } catch {}
  }

  return 'http://localhost:5173';
}

export function createPortalToken(payload, env = process.env, ttlMs = PORTAL_TOKEN_TTL_MS) {
  const secret = getCustomerPortalSecret(env);
  const now = Date.now();
  const claims = {
    v: 1,
    uid: asText(payload.customerUid ?? payload.customer_uid ?? payload.uid),
    ce: normalizeEmail(payload.customerEmail ?? payload.customer_email),
    de: normalizeEmail(payload.debtorEmail ?? payload.debtor_email ?? payload.email),
    dg: normalizeGstin(payload.debtorGstin ?? payload.debtor_gstin ?? payload.gstin),
    inv: asText(payload.invoiceId ?? payload.invoice_id ?? payload.id),
    bill: asText(payload.billNo ?? payload.bill_no),
    jti: randomBytes(8).toString('hex'),
    iat: now,
    exp: now + ttlMs,
  };

  if (!claims.uid && !claims.ce) {
    throw new Error('Account identity (customerUid or customerEmail) is required to create a portal link.');
  }
  if (!claims.de && !claims.dg && !claims.inv) {
    throw new Error('Debtor identity or invoiceId is required to create a portal link.');
  }

  const body = toBase64Url(claims);
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyPortalToken(token, env = process.env, nowMs = Date.now()) {
  const raw = asText(token);
  const parts = raw.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    const err = new Error('This customer portal link is invalid.');
    err.statusCode = 400;
    err.code = 'PORTAL_INVALID';
    throw err;
  }

  const secret = getCustomerPortalSecret(env);
  const expectedSig = createHmac('sha256', secret).update(parts[0]).digest('base64url');
  const sigBuf = Buffer.from(parts[1]);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    const err = new Error('This customer portal link is invalid or tampered.');
    err.statusCode = 403;
    err.code = 'PORTAL_INVALID';
    throw err;
  }

  let claims;
  try {
    claims = fromBase64Url(parts[0]);
  } catch {
    const err = new Error('This customer portal link could not be decoded.');
    err.statusCode = 400;
    err.code = 'PORTAL_INVALID';
    throw err;
  }

  if (!claims || typeof claims !== 'object' || !claims.exp || nowMs > Number(claims.exp)) {
    const err = new Error(
      'This secure link has expired (links are valid for 24 hours). Please use the latest reminder or contact the sender for a fresh link.'
    );
    err.statusCode = 410;
    err.code = 'PORTAL_EXPIRED';
    throw err;
  }

  return claims;
}

export function normalizeOptedOutChannels(raw) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = raw.split(',').map((s) => s.trim());
    }
  }
  const seen = new Set();
  for (const ch of list) {
    const clean = String(ch || '').trim().toLowerCase();
    if (ALLOWED_CHANNELS.has(clean)) seen.add(clean);
  }
  return Array.from(seen);
}

export function isRowBelongsToTenant(row, claims) {
  if (!row || !claims) return false;
  const rowUid = asText(row.customer_uid);
  const rowCe = normalizeEmail(row.customer_email);
  if (claims.uid && rowUid && rowUid === claims.uid) return true;
  if (claims.ce && rowCe && rowCe === claims.ce) return true;
  return false;
}

export function isRowMatchingDebtor(row, claims) {
  if (!isRowBelongsToTenant(row, claims)) return false;

  const isClosed =
    String(row.closed || '').trim().toLowerCase() === 'yes' ||
    String(row.closed || '').trim().toLowerCase() === 'true' ||
    ['paid', 'closed'].includes(String(row.status || '').trim().toLowerCase());
  if (isClosed) return false;

  if (claims.inv && String(row.id) === String(claims.inv)) return true;

  const rowDe = normalizeEmail(row.email);
  if (claims.de && rowDe && rowDe === claims.de) return true;

  const rowDg = normalizeGstin(row.gstin);
  if (claims.dg && rowDg && rowDg === claims.dg) return true;

  return false;
}

function normalizePaymentHistory(raw) {
  let items = [];
  if (Array.isArray(raw)) items = raw;
  else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) items = parsed;
    } catch {
      items = [];
    }
  }
  return items
    .filter((entry) => entry && typeof entry === 'object' && Number(entry.amount) > 0)
    .map((entry, idx) => ({
      id: String(entry.id || `tr-${idx}`),
      amount: Number(entry.amount),
      paymentMethod: String(entry.paymentMethod || 'Transfer'),
      ...(entry.paymentNote ? { paymentNote: String(entry.paymentNote) } : {}),
      ...(entry.bankReference ? { bankReference: String(entry.bankReference) } : {}),
      settledAt: String(entry.settledAt || ''),
      isPartial: Boolean(entry.isPartial),
    }));
}

export function sanitizePortalInvoice(row, claims, defaultCurrency = 'INR') {
  const amount = Number(row.overdue_amount || row.running_balance || row.debit || 0);
  const dueDate = asText(row.transaction_date || row.oldest_due_date);
  let daysOverdue = 0;
  if (dueDate) {
    const dt = new Date(dueDate);
    if (!Number.isNaN(dt.getTime())) {
      daysOverdue = Math.max(0, Math.floor((Date.now() - dt.getTime()) / (1000 * 60 * 60 * 24)));
    }
  }
  if (row.max_overdue_days && !Number.isNaN(Number(row.max_overdue_days))) {
    daysOverdue = Math.max(daysOverdue, Number(row.max_overdue_days));
  }

  const rawStatus = String(row.status || '').trim().toLowerCase();
  const status =
    rawStatus === 'paused'
      ? 'paused'
      : rawStatus === 'dispute' || rawStatus === 'disputed' || row.dispute === 'yes'
        ? 'disputed'
        : rawStatus === 'promise' || rawStatus === 'promised'
          ? 'promise'
          : 'active';

  const paymentHistory = normalizePaymentHistory(row.payment_history);
  const paidAmount =
    Number(row.credit) > 0
      ? Number(row.credit)
      : paymentHistory.reduce((acc, p) => acc + p.amount, 0);

  const billNo = asText(row.bill_no || row.voucher_no) || `INV-${row.id}`;
  const isPrimary =
    (claims?.inv && String(row.id) === String(claims.inv)) ||
    (claims?.bill && billNo.toLowerCase() === String(claims.bill).toLowerCase());

  return {
    id: String(row.id),
    invoiceNumber: billNo,
    customerCompany: asText(row.party_name) || 'Valued Customer',
    dueDate: dueDate ? dueDate.slice(0, 10) : '',
    daysOverdue,
    currency: asText(row.currency) || defaultCurrency,
    amount,
    paidAmount,
    ...(row.original_amount !== null && row.original_amount !== undefined && !Number.isNaN(Number(row.original_amount))
      ? { originalAmount: Number(row.original_amount) }
      : {}),
    ...(row.original_currency ? { originalCurrency: asText(row.original_currency) } : {}),
    status,
    promisedDate: row.promised_date ? String(row.promised_date).slice(0, 10) : null,
    pauseUntil: row.pause_until ? String(row.pause_until).slice(0, 10) : null,
    pauseReason: asText(row.pause_reason) || null,
    hasDispute: Boolean(row.dispute === 'yes' || row.dispute === 'true' || status === 'disputed'),
    disputeReason: asText(row.dispute_reason) || null,
    hasProofFile: Boolean(row.proof_name || row.proof_url),
    proofName: asText(row.proof_name) || null,
    proofUploadedAt: asText(row.proof_uploaded_at) || null,
    paymentHistory,
    optedOutChannels: normalizeOptedOutChannels(row.opted_out_channels),
    isPrimary: Boolean(isPrimary),
  };
}

function addDaysIso(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function extractMissingColumnName(error) {
  if (!error) return null;
  const msg = String(error.message || '');
  const isMissingCol =
    error.code === 'PGRST204' ||
    error.code === '42703' ||
    msg.toLowerCase().includes('column');
  if (!isMissingCol) return null;
  const match =
    msg.match(/Could not find the '([^']+)' column/i) ||
    msg.match(/column "([^"]+)"/i);
  return match?.[1] || null;
}

async function updateRecoveryRowWithFallback(supabase, rowId, initialPatch) {
  const payload = { ...initialPatch };
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const { data, error } = await supabase
      .from('recovery_outreach')
      .update(payload)
      .eq('id', rowId)
      .select('*');
    if (!error) {
      return Array.isArray(data) ? data[0] || null : data || null;
    }
    const missingCol = extractMissingColumnName(error);
    if (missingCol && missingCol in payload) {
      delete payload[missingCol];
      continue;
    }
    throw new Error(`Unable to update invoice record: ${error.message}`);
  }
  return null;
}

async function fetchTenantDebtorRows(supabase, claims) {
  let query = supabase.from('recovery_outreach').select('*');
  if (claims.uid && claims.ce) {
    query = query.or(`customer_uid.eq.${claims.uid},customer_email.ilike.${claims.ce}`);
  } else if (claims.uid) {
    query = query.eq('customer_uid', claims.uid);
  } else {
    query = query.ilike('customer_email', claims.ce);
  }

  const { data, error } = await query
    .neq('closed', 'yes')
    .order('id', { ascending: false })
    .limit(250);
  if (error) throw new Error(`Failed to load portal invoices: ${error.message}`);
  return (Array.isArray(data) ? data : []).filter((row) => isRowMatchingDebtor(row, claims));
}

async function fetchVendorProfile(supabase, claims) {
  let row = null;
  if (claims.ce) {
    const res = await supabase.from('Credentials').select('*').ilike('Email', claims.ce).maybeSingle();
    if (!res.error && res.data) row = res.data;
    if (!row) {
      const lower = await supabase.from('Credentials').select('*').ilike('email', claims.ce).maybeSingle();
      if (!lower.error && lower.data) row = lower.data;
    }
  }
  if (!row && claims.uid) {
    const byUid = await supabase.from('Credentials').select('*').eq('uid', claims.uid).maybeSingle();
    if (!byUid.error && byUid.data) row = byUid.data;
    if (!row) {
      const byCustUid = await supabase.from('Credentials').select('*').eq('customer_uid', claims.uid).maybeSingle();
      if (!byCustUid.error && byCustUid.data) row = byCustUid.data;
    }
  }

  return {
    companyName: asText(row?.companyName ?? row?.company_name) || 'ScalePods Client',
    companyLogo: asText(row?.companyLogo ?? row?.company_logo) || null,
    supportEmail: asText(row?.Email ?? row?.email) || claims.ce || null,
    currency: asText(row?.currency ?? row?.Currency) || 'INR',
  };
}

async function uploadProofAttachment(supabase, claims, invoiceRow, proofFile) {
  if (!proofFile || !proofFile.base64) return null;

  const mimeType = asText(proofFile.mimeType).toLowerCase() || 'application/octet-stream';
  if (!ALLOWED_PROOF_MIME.has(mimeType)) {
    throw new Error('Unsupported proof file type. Please upload a PDF, PNG, JPG, or WEBP.');
  }

  const cleanBase64 = String(proofFile.base64).replace(/^data:[^;]+;base64,/, '');
  const buffer = Buffer.from(cleanBase64, 'base64');
  if (!buffer.length) throw new Error('Uploaded proof file is empty.');
  if (buffer.length > MAX_PROOF_BYTES) {
    throw new Error('Proof file exceeds the 5 MB limit.');
  }

  const safeName =
    asText(proofFile.fileName).replace(/[^a-zA-Z0-9._-]/g, '_') || `proof-${invoiceRow.id}.pdf`;
  const ownerKey = (claims.uid || claims.ce || 'tenant').replace(/[^a-zA-Z0-9_-]/g, '_');
  const storagePath = `${ownerKey}/${invoiceRow.id}/${Date.now()}-${safeName}`;

  if (supabase?.storage?.from) {
    const { error } = await supabase.storage.from('payment-proofs').upload(storagePath, buffer, {
      contentType: mimeType,
      upsert: false,
    });
    if (!error) {
      return {
        proofName: safeName,
        proofUrl: `payment-proofs/${storagePath}`,
        uploadedAt: new Date().toISOString(),
      };
    }
    console.warn('Supabase storage upload skipped, saving metadata:', error.message);
  }

  // Fallback metadata if private Storage bucket hasn't been created yet
  return {
    proofName: safeName,
    proofUrl: buffer.length <= 140 * 1024 ? `data:${mimeType};base64,${cleanBase64}` : `uploaded:${safeName}`,
    uploadedAt: new Date().toISOString(),
  };
}

function appendAuditEvents(existingAuditLog, newEvents) {
  const existing = normalizeAuditLog(existingAuditLog);
  return serializeAuditLog([...existing, ...newEvents]);
}

function verifyLinkMintSecret(req, body, env) {
  const expected =
    envValue(env, 'PORTAL_LINK_SECRET') ||
    envValue(env, 'N8N_PORTAL_SECRET') ||
    envValue(env, 'CUSTOMER_PORTAL_SECRET') ||
    envValue(env, 'PASSWORD_RESET_SECRET');

  if (!expected) {
    if (!isProductionEnv(env)) return true;
    return false;
  }

  const provided =
    asText(req?.headers?.['x-portal-secret']) ||
    asText(req?.headers?.authorization).replace(/^Bearer\s+/i, '') ||
    asText(body?.secret);

  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function handleCustomerPortal(req, res, env = process.env, deps = {}) {
  cors(req, res);
  res.setHeader?.('Referrer-Policy', 'no-referrer');
  res.setHeader?.('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    res.statusCode = 200;
    return res.end();
  }
  if (!consumePortalRateLimit(getClientIp(req))) {
    return sendJson(res, 429, {
      success: false,
      message: 'Too many requests. Please wait a few minutes and try again.',
    });
  }

  try {
    const supabase = deps.supabase || getSupabaseClient(env);
    const urlObj = new URL(req.url || '/', 'http://localhost');

    if (req.method === 'GET') {
      const token = urlObj.searchParams.get('token');
      const claims = verifyPortalToken(token, env);
      const [vendor, rows] = await Promise.all([
        fetchVendorProfile(supabase, claims),
        fetchTenantDebtorRows(supabase, claims),
      ]);

      const mapped = rows
        .map((r) => sanitizePortalInvoice(r, claims, vendor.currency))
        .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));

      const optedOutSet = new Set();
      for (const inv of mapped) {
        for (const ch of inv.optedOutChannels) optedOutSet.add(ch);
      }

      const primary = mapped.find((inv) => inv.isPrimary) || mapped[0] || null;
      return sendJson(res, 200, {
        success: true,
        expiresAt: new Date(Number(claims.exp)).toISOString(),
        vendor,
        primaryInvoiceId: primary?.id || null,
        invoices: mapped,
        optedOutChannels: Array.from(optedOutSet),
      });
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { success: false, message: 'Method not allowed' });
    }

    const body = await readJsonBody(req);
    const action = asText(body.action);

    // 1. Mint a 24-hour customer link (called by n8n reminder workflow or backend automation)
    if (action === 'create_link') {
      if (!verifyLinkMintSecret(req, body, env)) {
        return sendJson(res, 401, { success: false, message: 'Unauthorized portal link request.' });
      }

      let row = null;
      if (body.invoiceId) {
        const { data, error } = await supabase
          .from('recovery_outreach')
          .select('*')
          .eq('id', body.invoiceId)
          .maybeSingle();
        if (!error && data) row = data;
      }

      const tokenPayload = row
        ? {
            customerUid: row.customer_uid,
            customerEmail: row.customer_email,
            debtorEmail: row.email,
            debtorGstin: row.gstin,
            invoiceId: row.id,
            billNo: row.bill_no,
          }
        : body;

      const token = createPortalToken(tokenPayload, env, PORTAL_TOKEN_TTL_MS);
      const origin = resolvePortalOrigin(req, env);
      const portalUrl = `${origin}/portal?token=${encodeURIComponent(token)}`;
      return sendJson(res, 200, {
        success: true,
        portalUrl,
        token,
        expiresAt: new Date(Date.now() + PORTAL_TOKEN_TTL_MS).toISOString(),
      });
    }

    // 2. Signed-in vendor dashboard helper to resolve a signed URL for an uploaded proof
    if (action === 'get_proof_url') {
      const invoiceId = asText(body.invoiceId);
      const customerUid = asText(body.customerUid);
      const customerEmail = normalizeEmail(body.customerEmail);
      if (!invoiceId || (!customerUid && !customerEmail)) {
        return sendJson(res, 400, { success: false, message: 'invoiceId and account identity are required.' });
      }
      const { data: row, error } = await supabase
        .from('recovery_outreach')
        .select('id,customer_uid,customer_email,proof_url,proof_name')
        .eq('id', invoiceId)
        .maybeSingle();
      if (error || !row) {
        return sendJson(res, 404, { success: false, message: 'Invoice not found.' });
      }
      const ownsRow =
        (customerUid && asText(row.customer_uid) === customerUid) ||
        (customerEmail && normalizeEmail(row.customer_email) === customerEmail);
      if (!ownsRow) {
        return sendJson(res, 403, { success: false, message: 'Access denied.' });
      }
      const rawUrl = asText(row.proof_url);
      if (!rawUrl) {
        return sendJson(res, 200, { success: true, signedUrl: null, proofName: asText(row.proof_name) || null });
      }
      if (rawUrl.startsWith('data:') || rawUrl.startsWith('https://')) {
        return sendJson(res, 200, { success: true, signedUrl: rawUrl, proofName: asText(row.proof_name) || null });
      }
      if (rawUrl.startsWith('payment-proofs/') && supabase?.storage?.from) {
        const objectPath = rawUrl.slice('payment-proofs/'.length);
        const signed = await supabase.storage.from('payment-proofs').createSignedUrl(objectPath, 600);
        if (!signed.error && signed.data?.signedUrl) {
          return sendJson(res, 200, {
            success: true,
            signedUrl: signed.data.signedUrl,
            proofName: asText(row.proof_name) || null,
          });
        }
      }
      return sendJson(res, 200, { success: true, signedUrl: null, proofName: asText(row.proof_name) || null });
    }

    // All remaining POST actions require a valid 24h debtor portal token
    const claims = verifyPortalToken(body.token, env);
    const matchingRows = await fetchTenantDebtorRows(supabase, claims);
    if (matchingRows.length === 0) {
      return sendJson(res, 404, { success: false, message: 'No open invoices found for this link.' });
    }

    const nowIso = new Date().toISOString();

    if (action === 'opt_out_channel') {
      const nextOptOuts = normalizeOptedOutChannels(body.optedOutChannels);
      const prefDesc =
        nextOptOuts.length > 0
          ? `Customer opted out of: ${nextOptOuts.map((c) => c.toUpperCase()).join(', ')}.`
          : 'Customer enabled all reminder channels (Email, WhatsApp, Voice).';

      const updatedRows = [];
      for (const row of matchingRows) {
        const nextAudit = appendAuditEvents(row.audit_log, [
          {
            id: `evt-portal-opt-${row.id}-${Date.now()}`,
            timestamp: nowIso,
            type: 'owner_action',
            title: 'Communication Preferences Updated (Customer Portal)',
            description: prefDesc,
          },
        ]);
        const updated = await updateRecoveryRowWithFallback(supabase, row.id, {
          opted_out_channels: nextOptOuts,
          audit_log: nextAudit,
          updated_at: nowIso,
        });
        if (updated) updatedRows.push(updated);
      }

      return sendJson(res, 200, {
        success: true,
        message: 'Communication preferences saved.',
        optedOutChannels: nextOptOuts,
      });
    }

    const invoiceId = asText(body.invoiceId);
    const targetRow =
      matchingRows.find((r) => String(r.id) === invoiceId) ||
      (matchingRows.length === 1 && !invoiceId ? matchingRows[0] : null);
    if (!targetRow) {
      return sendJson(res, 404, {
        success: false,
        message: 'That invoice is closed or not accessible with this link.',
      });
    }

    const openAmount = Number(targetRow.overdue_amount || targetRow.running_balance || targetRow.debit || 0);
    const currencyCode = asText(targetRow.currency) || 'INR';

    if (action === 'report_paid') {
      const paymentScope = body.paymentScope === 'partial' ? 'partial' : 'full';
      const declaredAmount =
        paymentScope === 'partial' ? Number(body.amount) : openAmount;

      if (!Number.isFinite(declaredAmount) || declaredAmount <= 0 || (openAmount > 0 && declaredAmount > openAmount)) {
        return sendJson(res, 400, {
          success: false,
          message: `Enter a valid payment amount up to ${currencyCode} ${openAmount.toLocaleString('en-IN')}.`,
        });
      }

      const method = asText(body.paymentMethod) || 'Bank Transfer';
      const reference = asText(body.reference);
      const note = asText(body.note);
      const proofInfo = await uploadProofAttachment(supabase, claims, targetRow, body.proofFile);
      const pauseUntil = addDaysIso(3);

      const scopeLabel = paymentScope === 'partial' ? 'Partial / Half' : 'Full';
      const pauseReason = [
        `Customer reported ${scopeLabel.toLowerCase()} payment of ${currencyCode} ${declaredAmount.toLocaleString('en-IN')} via ${method}`,
        reference ? `(Ref: ${reference})` : '',
      ]
        .filter(Boolean)
        .join(' ');

      const newEvents = [
        {
          id: `evt-portal-paid-${targetRow.id}-${Date.now()}`,
          timestamp: nowIso,
          type: 'customer_reply',
          title: `Customer Reported "I Have Paid" (${scopeLabel}) — 3-Day Hold`,
          description: `${pauseReason}${note ? `. Note: ${note}` : ''}. Automated reminders paused until ${pauseUntil} pending verification.`,
        },
      ];
      if (proofInfo) {
        newEvents.push({
          id: `evt-portal-proof-${targetRow.id}-${Date.now()}`,
          timestamp: nowIso,
          type: 'proof_uploaded',
          title: 'Payment Proof Attached (Customer Portal)',
          description: `Uploaded ${proofInfo.proofName}${reference ? ` (Ref: ${reference})` : ''}.`,
        });
      }

      const updated = await updateRecoveryRowWithFallback(supabase, targetRow.id, {
        status: 'Paused',
        pause_until: pauseUntil,
        pause_reason: pauseReason,
        Escalation: `Portal payment verification (${scopeLabel}: ${currencyCode} ${declaredAmount.toLocaleString('en-IN')}${reference ? ` · Ref: ${reference}` : ''})`,
        ...(proofInfo
          ? {
              proof_name: proofInfo.proofName,
              proof_url: proofInfo.proofUrl,
              proof_uploaded_at: proofInfo.uploadedAt,
            }
          : {}),
        audit_log: appendAuditEvents(targetRow.audit_log, newEvents),
        updated_at: nowIso,
      });

      return sendJson(res, 200, {
        success: true,
        message: 'Thank you. Reminders are paused for 3 days while accounts verifies your payment.',
        invoice: sanitizePortalInvoice(updated || targetRow, claims, currencyCode),
      });
    }

    if (action === 'will_pay') {
      const paymentScope = body.paymentScope === 'partial' ? 'partial' : 'full';
      const promisedAmount =
        paymentScope === 'partial' ? Number(body.amount) : openAmount;
      const promisedDate = asText(body.promisedDate);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(promisedDate)) {
        return sendJson(res, 400, {
          success: false,
          message: 'Select a valid promised payment date (YYYY-MM-DD).',
        });
      }
      const todayIso = new Date().toISOString().slice(0, 10);
      if (promisedDate < todayIso) {
        return sendJson(res, 400, {
          success: false,
          message: 'Promised payment date must be today or in the future.',
        });
      }
      if (!Number.isFinite(promisedAmount) || promisedAmount <= 0 || (openAmount > 0 && promisedAmount > openAmount)) {
        return sendJson(res, 400, {
          success: false,
          message: `Enter a valid commitment amount up to ${currencyCode} ${openAmount.toLocaleString('en-IN')}.`,
        });
      }

      const note = asText(body.note);
      const proofInfo = await uploadProofAttachment(supabase, claims, targetRow, body.proofFile);
      const scopeLabel = paymentScope === 'partial' ? 'Partial / Half' : 'Full';

      const newEvents = [
        {
          id: `evt-portal-promise-${targetRow.id}-${Date.now()}`,
          timestamp: nowIso,
          type: 'promise_made',
          title: `Promise to Pay Recorded (${scopeLabel})`,
          description: `Customer committed to pay ${currencyCode} ${promisedAmount.toLocaleString('en-IN')} by ${promisedDate}${note ? `. Note: ${note}` : ''}.`,
        },
      ];
      if (proofInfo) {
        newEvents.push({
          id: `evt-portal-proof-${targetRow.id}-${Date.now()}`,
          timestamp: nowIso,
          type: 'proof_uploaded',
          title: 'Payment Schedule / Advice Attached (Customer Portal)',
          description: `Uploaded ${proofInfo.proofName} alongside payment commitment for ${promisedDate}.`,
        });
      }

      const updated = await updateRecoveryRowWithFallback(supabase, targetRow.id, {
        status: 'Promise',
        promised_date: promisedDate,
        pause_until: null,
        pause_reason: null,
        Escalation: `Portal payment commitment (${scopeLabel}: ${currencyCode} ${promisedAmount.toLocaleString('en-IN')} by ${promisedDate})`,
        ...(proofInfo
          ? {
              proof_name: proofInfo.proofName,
              proof_url: proofInfo.proofUrl,
              proof_uploaded_at: proofInfo.uploadedAt,
            }
          : {}),
        audit_log: appendAuditEvents(targetRow.audit_log, newEvents),
        updated_at: nowIso,
      });

      return sendJson(res, 200, {
        success: true,
        message: `Commitment recorded for ${promisedDate}. Automated reminders updated.`,
        invoice: sanitizePortalInvoice(updated || targetRow, claims, currencyCode),
      });
    }

    if (action === 'upload_proof') {
      if (!body.proofFile?.base64) {
        return sendJson(res, 400, { success: false, message: 'Attach a proof file to upload.' });
      }
      const reference = asText(body.reference);
      const note = asText(body.note);
      const proofInfo = await uploadProofAttachment(supabase, claims, targetRow, body.proofFile);
      const pauseUntil = addDaysIso(3);

      const updated = await updateRecoveryRowWithFallback(supabase, targetRow.id, {
        status: 'Paused',
        pause_until: pauseUntil,
        pause_reason: `Payment proof uploaded via portal${reference ? ` (Ref: ${reference})` : ''}`,
        Escalation: `Payment proof uploaded${reference ? ` · Ref: ${reference}` : ''}`,
        proof_name: proofInfo.proofName,
        proof_url: proofInfo.proofUrl,
        proof_uploaded_at: proofInfo.uploadedAt,
        audit_log: appendAuditEvents(targetRow.audit_log, [
          {
            id: `evt-portal-proof-${targetRow.id}-${Date.now()}`,
            timestamp: nowIso,
            type: 'proof_uploaded',
            title: 'Payment Proof Uploaded (Customer Portal)',
            description: `Attached ${proofInfo.proofName}${reference ? ` (Ref: ${reference})` : ''}${note ? `. Note: ${note}` : ''}. Outreach paused until ${pauseUntil}.`,
          },
        ]),
        updated_at: nowIso,
      });

      return sendJson(res, 200, {
        success: true,
        message: 'Payment proof received. Reminders paused for 3 days pending verification.',
        invoice: sanitizePortalInvoice(updated || targetRow, claims, currencyCode),
      });
    }

    if (action === 'raise_dispute') {
      const reason = asText(body.reason);
      if (reason.length < 4) {
        return sendJson(res, 400, {
          success: false,
          message: 'Please describe the issue (at least 4 characters).',
        });
      }
      const proofInfo = body.proofFile?.base64
        ? await uploadProofAttachment(supabase, claims, targetRow, body.proofFile)
        : null;

      const updated = await updateRecoveryRowWithFallback(supabase, targetRow.id, {
        status: 'Disputed',
        dispute: 'yes',
        dispute_reason: reason,
        ...(proofInfo
          ? {
              proof_name: proofInfo.proofName,
              proof_url: proofInfo.proofUrl,
              proof_uploaded_at: proofInfo.uploadedAt,
            }
          : {}),
        audit_log: appendAuditEvents(targetRow.audit_log, [
          {
            id: `evt-portal-dispute-${targetRow.id}-${Date.now()}`,
            timestamp: nowIso,
            type: 'dispute_opened',
            title: 'Issue / Dispute Raised (Customer Portal)',
            description: `"${reason}"${proofInfo ? ` (Attachment: ${proofInfo.proofName})` : ''}. Automated follow-ups paused.`,
          },
        ]),
        updated_at: nowIso,
      });

      return sendJson(res, 200, {
        success: true,
        message: 'Your issue has been logged and reminders are paused while the team reviews it.',
        invoice: sanitizePortalInvoice(updated || targetRow, claims, currencyCode),
      });
    }

    return sendJson(res, 400, { success: false, message: 'Unsupported customer portal action.' });
  } catch (error) {
    const status = Number(error?.statusCode) || 500;
    return sendJson(res, status, {
      success: false,
      code: error?.code || undefined,
      message: error?.message || 'Unable to process customer portal request.',
    });
  }
}
