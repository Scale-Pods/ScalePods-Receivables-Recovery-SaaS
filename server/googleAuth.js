/**
 * Direct Google OAuth 2.0 Sign-In / Sign-Up code exchange.
 *
 * Exchanges the short-lived Google authorization code server-side using
 * GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET, verifies the user's Google email,
 * and returns minimal verified identity metadata to the browser without
 * exposing OAuth tokens to client JavaScript.
 */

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

  const rawHost = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '')
    .split(',')[0]
    .trim();
  if (rawHost) {
    const defaultProto = isProductionEnv(env) ? 'https' : 'http';
    const proto = String(req?.headers?.['x-forwarded-proto'] || defaultProto).split(',')[0].trim();
    const hostOrigin = normalizeOrigin(`${proto}://${rawHost}`, proto);
    if (
      hostOrigin &&
      (isLocalhostOrigin(hostOrigin) ||
        !isProductionEnv(env) ||
        hostOrigin.endsWith('.vercel.app') ||
        hostOrigin.endsWith('.scalepods.tech'))
    ) {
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

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader?.('Content-Type', 'application/json; charset=utf-8');
  res.setHeader?.('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  if (req?.body && typeof req.body === 'object') return req.body;
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 64) {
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

function validateRedirectUri(rawRedirectUri, req, env) {
  try {
    const parsed = new URL(String(rawRedirectUri || '').trim());
    if (parsed.pathname !== '/auth/google/callback') return null;
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

    const allowedOrigins = getAllowedOrigins(req, env);
    if (allowedOrigins.has(parsed.origin)) return parsed.toString();
    if (!isProductionEnv(env) && isLocalhostOrigin(parsed.origin)) return parsed.toString();

    const requestOrigin = normalizeOrigin(req?.headers?.origin || '', 'https');
    if (requestOrigin && requestOrigin === parsed.origin && !isProductionEnv(env)) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export async function handleGoogleAuth(req, res, env = process.env, deps = {}) {
  cors(req, res, env);

  if (req.method === 'OPTIONS') {
    res.statusCode = 200;
    return res.end();
  }

  if (req.method !== 'POST') {
    return sendJson(res, 405, { success: false, error: 'Method not allowed.' });
  }

  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return sendJson(res, 500, { success: false, error: 'Server fetch implementation unavailable.' });
  }

  try {
    const body = await readJsonBody(req);
    const code = String(body?.code || '').trim();
    if (!code) {
      return sendJson(res, 400, { success: false, error: 'Missing Google authorization code.' });
    }

    const redirectUri = validateRedirectUri(body?.redirectUri, req, env);
    if (!redirectUri) {
      return sendJson(res, 400, { success: false, error: 'Invalid Google OAuth redirect URI.' });
    }

    const clientId = envValue(env, 'GOOGLE_CLIENT_ID') || envValue(env, 'VITE_GOOGLE_CLIENT_ID');
    const clientSecret =
      envValue(env, 'GOOGLE_CLIENT_SECRET') || envValue(env, 'VITE_GOOGLE_CLIENT_SECRET');

    if (!clientId || !clientSecret || clientId.includes('your-google-client-id')) {
      return sendJson(res, 500, {
        success: false,
        error: 'Server is missing Google OAuth credentials (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).',
      });
    }

    const tokenRes = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }).toString(),
    });

    const tokenData = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenData?.access_token) {
      return sendJson(res, tokenRes.status >= 400 ? tokenRes.status : 401, {
        success: false,
        error:
          tokenData?.error_description ||
          tokenData?.error ||
          'Google authorization could not be verified.',
      });
    }

    const profileRes = await fetchImpl('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });

    const profile = await profileRes.json().catch(() => ({}));
    if (!profileRes.ok) {
      return sendJson(res, 401, {
        success: false,
        error: 'Unable to retrieve your verified Google profile.',
      });
    }

    const email = String(profile?.email || '').trim().toLowerCase();
    if (!email || profile?.email_verified === false) {
      return sendJson(res, 403, {
        success: false,
        error: 'A verified Google email address is required to sign in.',
      });
    }

    return sendJson(res, 200, {
      success: true,
      user: {
        email,
        name: String(profile?.name || '').trim() || email.split('@')[0],
        picture: String(profile?.picture || '').trim(),
        emailVerified: true,
      },
    });
  } catch (error) {
    return sendJson(res, 500, {
      success: false,
      error: error?.message || 'Unable to complete Google sign-in.',
    });
  }
}
