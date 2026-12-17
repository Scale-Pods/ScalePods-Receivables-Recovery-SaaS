import { createClient } from '@supabase/supabase-js';
import crypto from 'node:crypto';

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

function timingSafeEqual(a, b) {
  const aBuf = Buffer.from(String(a));
  const bBuf = Buffer.from(String(b));
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function fromHex(hex) {
  const matches = String(hex || '').match(/.{1,2}/g);
  if (!matches) return Buffer.alloc(0);
  return Buffer.from(matches.map((byte) => parseInt(byte, 16)));
}

async function verifyPassword(plainText, storedValue) {
  if (!storedValue || !plainText) return false;

  if (String(storedValue).startsWith('pbkdf2:')) {
    const parts = String(storedValue).split(':');
    if (parts.length !== 4) return false;

    const iterations = parseInt(parts[1], 10);
    const saltHex = parts[2];
    const expectedHashHex = parts[3];
    if (!Number.isFinite(iterations) || !saltHex || !expectedHashHex) return false;

    const derived = await new Promise((resolve, reject) => {
      crypto.pbkdf2(
        String(plainText),
        fromHex(saltHex),
        iterations,
        32,
        'sha256',
        (err, key) => (err ? reject(err) : resolve(key))
      );
    });

    return timingSafeEqual(derived.toString('hex'), expectedHashHex);
  }

  // Legacy plain-text fallback (matches client verifier).
  return timingSafeEqual(String(plainText), String(storedValue));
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

async function findAuthUserByEmail(adminClient, email) {
  let page = 1;
  const perPage = 200;
  for (let i = 0; i < 10; i += 1) {
    const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage });
    if (error) throw error;
    const users = data?.users || [];
    const match = users.find((user) => String(user.email || '').toLowerCase() === email);
    if (match) return match;
    if (users.length < perPage) return null;
    page += 1;
  }
  return null;
}

async function ensureAuthUser(adminClient, email, password) {
  const { data: created, error: createError } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });

  if (!createError) return { user: created?.user || null, error: null };

  const message = String(createError.message || '').toLowerCase();
  const alreadyExists =
    message.includes('already') ||
    message.includes('exists') ||
    message.includes('registered');

  if (!alreadyExists) return { user: null, error: createError };

  const existing = await findAuthUserByEmail(adminClient, email);
  if (!existing) return { user: null, error: createError };

  const { data: updated, error: updateError } = await adminClient.auth.admin.updateUserById(
    existing.id,
    { password, email_confirm: true }
  );

  if (updateError) return { user: null, error: updateError };
  return { user: updated?.user || existing, error: null };
}

function buildAccountFromRow(row, email, authUid) {
  const rawRole = row.Role ?? row.role ? String(row.Role ?? row.role).trim().toLowerCase() : null;
  const assignedRole = rawRole === 'developer' ? 'developer' : rawRole === 'owner' ? 'owner' : 'client';
  const customerUid = (row.customer_uid ?? row.uid)
    ? String(row.customer_uid ?? row.uid)
    : (row.id != null ? String(row.id) : authUid || '');
  const resolvedEmail = row.Email || row.email || email;
  return {
    id: String(row.id),
    customer_uid: customerUid,
    uid: customerUid,
    email: resolvedEmail,
    connected_email: row.connected_email || undefined,
    name: row.Name || row.name || resolvedEmail.split('@')[0],
    companyName: row.companyName || row.company_name || 'My Enterprise',
    companyLogo: row.companyLogo || row.company_logo || undefined,
    planTier: String(row.Tier ?? row.tier ?? 'free').toLowerCase(),
    billingCycle: row.billingCycle || 'monthly',
    currency: String(row.currency ?? row.Currency ?? 'INR'),
    role: assignedRole,
    isOwner: assignedRole === 'owner',
    domain: row.domain || String(resolvedEmail).split('@')[1] || '',
    createdAt: row.created_at || new Date().toISOString(),
    authenticatedAt: new Date().toISOString(),
  };
}

async function findCredentialRow(adminClient, email, uid) {
  const lookups = [];
  if (email) {
    lookups.push(
      { column: 'Email', operator: 'ilike', value: email },
      { column: 'email', operator: 'ilike', value: email }
    );
  }
  if (uid) {
    lookups.push(
      { column: 'uid', operator: 'eq', value: uid },
      { column: 'customer_uid', operator: 'eq', value: uid }
    );
  }

  for (const lookup of lookups) {
    let query = adminClient.from('Credentials').select('*');
    query = lookup.operator === 'ilike'
      ? query.ilike(lookup.column, String(lookup.value))
      : query.eq(lookup.column, lookup.value);
    const { data, error } = await query.maybeSingle();
    if (!error && data) return data;
  }
  return null;
}

export default async function handler(req, res, env = process.env, deps = {}) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed. Use POST.' });
    return;
  }

  let payload;
  try {
    payload = req.body && typeof req.body === 'object' ? req.body : JSON.parse((await readBody(req)) || '{}');
  } catch {
    sendJson(res, 400, { error: 'Invalid JSON body.' });
    return;
  }

  const action = String(payload.action || '').trim();
  const email = String(payload.email || '').trim().toLowerCase();
  const password = String(payload.password || '');
  const accessToken = String(payload.access_token || '').trim();
  if (action === 'prepare_password_reset' || action === 'check_reset_email' || action === 'check_signin_email') {
    if (!email) {
      sendJson(res, 400, { error: 'Enter the email address for your account.' });
      return;
    }
  } else if (action === 'finalize_password_reset') {
    if (!accessToken) {
      sendJson(res, 400, { error: 'Missing access_token.' });
      return;
    }
  } else if (!email || !password) {
    sendJson(res, 400, { error: 'Email and password are required.' });
    return;
  }

  const supabaseUrl = env.SUPABASE_URL || env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  const anonKey = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;

  if (!deps.adminClient && (!supabaseUrl || !serviceRoleKey || !anonKey)) {
    sendJson(res, 500, { error: 'Server auth configuration is missing.' });
    return;
  }

  const adminClient =
    deps.adminClient ||
    createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  const anonClient =
    deps.anonClient ||
    createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

  if (action === 'check_signin_email') {
    // Used when a sign-in fails with generic "invalid credentials" so the UI can
    // distinguish a brand-new email (offer account completion) from a wrong
    // password on an existing account (show the normal error).
    try {
      const credentialRow = await findCredentialRow(adminClient, email, '');
      const authUser = await findAuthUserByEmail(adminClient, email).catch(() => null);
      sendJson(res, 200, { exists: Boolean(credentialRow || authUser) });
    } catch (error) {
      console.error('check_signin_email error:', error);
      sendJson(res, 500, { error: 'Unable to check account right now.' });
    }
    return;
  }

  if (action === 'finalize_password_reset') {
    // Called after supabase.auth.updateUser({ password }) succeeds. Writes a
    // timestamp to Credentials so other tabs/devices are forced to re-authenticate
    // with the new password (see App.tsx passwordChangedAt check). Uses the
    // service-role client so this works even when browser RLS is misconfigured.
    try {
      const { data: userData, error: userError } = await anonClient.auth.getUser(accessToken);
      const authUser = userData?.user;
      if (userError || !authUser?.email) {
        sendJson(res, 401, { error: 'Invalid or expired session.' });
        return;
      }

      const changedAt = new Date().toISOString();
      const row = await findCredentialRow(adminClient, authUser.email, authUser.id);
      if (row?.id != null) {
        await adminClient.from('Credentials').update({ password_changed_at: changedAt }).eq('id', row.id);
      }

      sendJson(res, 200, { password_changed_at: changedAt });
    } catch (error) {
      console.error('finalize_password_reset error:', error);
      sendJson(res, 500, { error: 'Unable to finalize password reset.' });
    }
    return;
  }

  if (action === 'prepare_password_reset' || action === 'check_reset_email') {
    // Lightweight check used by the forgot-password form before calling Supabase
    // Auth. resetPasswordForEmail() resolves successfully even for unknown or
    // unconfirmed emails, so we surface the real state here.
    try {
      const credentialRow = await findCredentialRow(adminClient, email, '');
      const existingAuthUser = await findAuthUserByEmail(adminClient, email).catch(() => null);

      if (action === 'check_reset_email') {
        // Do not reveal which check failed; only that the account cannot receive a reset.
        if (!credentialRow || !existingAuthUser || !existingAuthUser.email_confirmed_at) {
          sendJson(res, 404, {
            exists: false,
            error: 'No verified account exists with this email address.',
          });
          return;
        }
        sendJson(res, 200, { exists: true });
        return;
      }

      if (!credentialRow) {
        sendJson(res, 404, {
          exists: false,
          error: 'No account exists with this email address.',
        });
        return;
      }

      // Ensure legacy pre-migration Credentials users also exist in auth.users
      // without changing an existing Supabase Auth user's password.
      if (!existingAuthUser) {
        const tempPassword = crypto.randomBytes(24).toString('hex');
        await adminClient.auth.admin
          .createUser({ email, password: tempPassword, email_confirm: true })
          .catch(() => {});
      }

      sendJson(res, 200, { exists: true });
    } catch (error) {
      console.error('prepare_password_reset error:', error);
      sendJson(res, 500, { error: 'Unable to verify account right now. Please try again.' });
    }
    return;
  }

  try {
    // Fast path: normal Supabase Auth users.
    const direct = await anonClient.auth.signInWithPassword({ email, password });
    if (!direct.error && direct.data?.session) {
      const row = await findCredentialRow(adminClient, email, direct.data?.user?.id || '');
      sendJson(res, 200, {
        access_token: direct.data.session.access_token,
        refresh_token: direct.data.session.refresh_token,
        expires_in: direct.data.session.expires_in,
        token_type: direct.data.session.token_type,
        migrated: false,
        account: row ? buildAccountFromRow(row, email, direct.data?.user?.id || '') : null,
      });
      return;
    }

    const directMsg = String(direct.error?.message || '').toLowerCase();
    if (directMsg.includes('email not confirmed')) {
      sendJson(res, 403, {
        error: 'Please confirm your email address first (check your inbox or resend the link below).',
        emailNotConfirmed: true,
      });
      return;
    }

    // Legacy fallback: verify against Credentials table password hash, then bridge
    // the account into Supabase Auth so the client gets a real session.
    let credentialRow = null;
    const lookups = [
      { column: 'Email', operator: 'ilike', value: email },
      { column: 'email', operator: 'ilike', value: email },
    ];
    for (const lookup of lookups) {
      const query = adminClient.from('Credentials').select('*');
      const { data, error } = lookup.operator === 'ilike'
        ? await query.ilike(lookup.column, lookup.value).maybeSingle()
        : await query.eq(lookup.column, lookup.value).maybeSingle();
      if (!error && data) {
        credentialRow = data;
        break;
      }
    }

    if (!credentialRow) {
      sendJson(res, 401, { error: 'Invalid email or password.' });
      return;
    }

    const storedPassword = credentialRow.Password ?? credentialRow.password ?? '';
    const passwordMatches = await verifyPassword(password, storedPassword);
    if (!passwordMatches) {
      sendJson(res, 401, { error: 'Invalid email or password.' });
      return;
    }

    const ensured = await ensureAuthUser(adminClient, email, password);
    if (ensured.error) {
      console.error('Auth bridge ensure user failed:', ensured.error);
      sendJson(res, 401, { error: 'Invalid email or password.' });
      return;
    }

    const bridged = await anonClient.auth.signInWithPassword({ email, password });
    if (bridged.error || !bridged.data?.session) {
      console.error('Auth bridge sign-in failed:', bridged.error);
      sendJson(res, 401, { error: bridged.error?.message || 'Unable to sign in.' });
      return;
    }

    const row = await findCredentialRow(adminClient, email, bridged.data?.user?.id || '');
    sendJson(res, 200, {
      access_token: bridged.data.session.access_token,
      refresh_token: bridged.data.session.refresh_token,
      expires_in: bridged.data.session.expires_in,
      token_type: bridged.data.session.token_type,
      migrated: true,
      account: row ? buildAccountFromRow(row, email, bridged.data?.user?.id || '') : null,
    });
  } catch (error) {
    console.error('auth-login error:', error);
    sendJson(res, 500, { error: 'Unable to sign in right now. Please try again.' });
  }
}
