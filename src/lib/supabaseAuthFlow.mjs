/**
 * Shared Supabase Auth + Credentials profile orchestration.
 * Pure JS module so both Vite React components and Node unit tests can run it.
 */

const PENDING_SIGNUP_PREFIX = 'scalepods_pending_signup_';

export function generateUnusablePassword() {
  const bytes = new Uint8Array(32);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function companyNameFromEmail(email) {
  const domainPart = String(email || '').split('@')[1]?.split('.')[0] || 'My Enterprise';
  const words = domainPart
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return words.join(' ') || 'My Enterprise';
}

export function defaultAvatarLogo(fullName) {
  const initial = (String(fullName || '').trim().charAt(0) || 'R')
    .toUpperCase()
    .replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#7c3aed"/><text x="64" y="80" font-size="56" text-anchor="middle" fill="#ffffff" font-family="Arial,sans-serif">${initial}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function stashPendingSignupProfile(email, profile) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${PENDING_SIGNUP_PREFIX}${cleanEmail}`, JSON.stringify(profile));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function consumePendingSignupProfile(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || typeof localStorage === 'undefined') return null;
  const key = `${PENDING_SIGNUP_PREFIX}${cleanEmail}`;
  try {
    const raw = localStorage.getItem(key);
    localStorage.removeItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function tryCredentialFilter(supabase, filter) {
  if (!supabase) return { row: null, columnExists: false };
  try {
    const query = supabase.from('Credentials').select('*');
    const { data, error } = await (filter.operator === 'ilike'
      ? query.ilike(filter.column, String(filter.value))
      : query.eq(filter.column, filter.value)
    ).maybeSingle();
    if (error) return { row: null, columnExists: false };
    return { row: data, columnExists: true };
  } catch {
    return { row: null, columnExists: false };
  }
}

export async function findCredentialRow(supabase, { email = '', uid = '' }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanUid = String(uid || '').trim();
  const lookups = [];
  if (cleanEmail) {
    lookups.push([
      { column: 'Email', operator: 'ilike', value: cleanEmail },
      { column: 'email', operator: 'ilike', value: cleanEmail },
    ]);
  }
  if (cleanUid && cleanUid !== 'local_user') {
    lookups.push([
      { column: 'uid', operator: 'eq', value: cleanUid },
      { column: 'customer_uid', operator: 'eq', value: cleanUid },
    ]);
  }

  for (const alternatives of lookups) {
    for (const filter of alternatives) {
      const { row, columnExists } = await tryCredentialFilter(supabase, filter);
      if (row) return row;
      if (columnExists) break;
    }
  }
  return null;
}

export function buildAccountFromCredentialRow(row, fallback = {}) {
  const fallbackEmail = String(fallback.email || '').trim().toLowerCase();
  const rawRole = (row.Role ?? row.role) ? String(row.Role ?? row.role).trim().toLowerCase() : null;
  const assignedRole =
    rawRole === 'developer' ? 'developer' : rawRole === 'owner' ? 'owner' : 'client';
  const customerUid = (row.customer_uid ?? row.uid)
    ? String(row.customer_uid ?? row.uid)
    : (row.id != null ? String(row.id) : fallback.authUid || '');
  const email = row.Email || row.email || fallbackEmail;
  const domain = row.domain || String(email).split('@')[1] || '';

  return {
    id: String(row.id),
    customer_uid: customerUid,
    uid: customerUid,
    email,
    connected_email: row.connected_email || undefined,
    name: row.Name || row.name || fallback.fullName || email.split('@')[0],
    companyName:
      row.companyName || row.company_name || fallback.companyName || companyNameFromEmail(email),
    companyLogo: row.companyLogo || row.company_logo || fallback.companyLogo || undefined,
    planTier: String(row.Tier ?? row.tier ?? 'free').toLowerCase(),
    billingCycle: row.billingCycle || 'monthly',
    currency: fallback.getCurrencyCode
      ? fallback.getCurrencyCode(row.currency ?? row.Currency ?? fallback.currency, 'INR')
      : String(row.currency ?? row.Currency ?? fallback.currency ?? 'INR'),
    role: assignedRole,
    isOwner: assignedRole === 'owner',
    domain,
    createdAt: row.created_at || new Date().toISOString(),
    authenticatedAt: new Date().toISOString(),
  };
}

/**
 * Resolves or provisions a Credentials row for a verified Supabase Auth user.
 * Enforces work email validation and domain seat quota for new sign-ups.
 */
export async function ensureCredentialProfileForAuthUser(
  supabase,
  authUser,
  deps,
  overrides = {}
) {
  const normalizedEmail = String(authUser?.email || overrides.email || '')
    .trim()
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return { account: null, error: 'Authentication did not return a valid email address.' };
  }

  const metadata = authUser?.user_metadata || {};
  const stashed = consumePendingSignupProfile(normalizedEmail) || {};
  const fullName =
    String(overrides.fullName || stashed.fullName || metadata.full_name || metadata.name || '').trim() ||
    normalizedEmail.split('@')[0];
  const companyName =
    String(overrides.companyName || stashed.companyName || metadata.company_name || '').trim() ||
    companyNameFromEmail(normalizedEmail);
  const companyLogo =
    overrides.companyLogo ||
    stashed.companyLogo ||
    metadata.avatar_url ||
    metadata.picture ||
    defaultAvatarLogo(fullName);
  const currency = deps.getCurrencyCode(
    overrides.currency || stashed.currency || metadata.currency,
    'INR'
  );

  // 1. Existing Credentials row -> sign straight in (keeps existing Tier, keys, customer_uid)
  const existingRow = await findCredentialRow(supabase, {
    email: normalizedEmail,
    uid: authUser?.id || '',
  });
  if (existingRow) {
    const account = buildAccountFromCredentialRow(existingRow, {
      email: normalizedEmail,
      authUid: authUser?.id || '',
      fullName,
      companyName,
      companyLogo,
      currency,
      getCurrencyCode: deps.getCurrencyCode,
    });

    // If the row has no stable identifier (e.g. a legacy signup created before
    // Supabase Auth was introduced), bind it to the verified auth user so the
    // built-in "Credentials update own row" RLS policy can match on uid.
    const storedUid = String(existingRow.uid ?? existingRow.customer_uid ?? '').trim();
    const needsUidBackfill =
      authUser?.id &&
      (!storedUid || (existingRow.id != null && storedUid === String(existingRow.id)));
    if (needsUidBackfill && typeof supabase?.from === 'function') {
      const idValue = Number(existingRow.id);
      const idFilter =
        Number.isFinite(idValue) && idValue > 0 && String(idValue) === String(existingRow.id)
          ? idValue
          : existingRow.id;
      const payload = { uid: authUser.id, customer_uid: authUser.id };
      const byUid = await supabase.from('Credentials').update(payload).eq('id', idFilter);
      if (byUid?.error) {
        await supabase.from('Credentials').update(payload).eq('Email', normalizedEmail);
      }
    }

    return { account, error: null };
  }

  // 2. New user -> enforce corporate work email + domain seat quota
  const emailValidation = deps.validateWorkEmail(normalizedEmail);
  if (!emailValidation.isValid) {
    return {
      account: null,
      error:
        emailValidation.error || 'Sign-up requires a corporate work email address.',
    };
  }

  const rootDomain = emailValidation.rootDomain || emailValidation.domain;
  const unlimitedSeats = deps.hasUnlimitedDomainSeats(rootDomain);
  let domainRows = [];
  try {
    const { data } = await supabase
      .from('Credentials')
      .select('*')
      .or(`Email.ilike.%@${rootDomain},Email.ilike.%.${rootDomain}`);
    domainRows = Array.isArray(data) ? data : [];
  } catch {
    domainRows = [];
  }

  const isOrgOwner = domainRows.length === 0;
  const domainPlan = deps.resolveDomainSeatPlan(
    domainRows.map((r) => r.Tier ?? r.tier ?? r.plan_tier),
    domainRows.length
  );

  if (!unlimitedSeats && domainRows.length > 0 && domainRows.length >= domainPlan.seats) {
    return {
      account: null,
      error: `Your domain (${rootDomain}) already has ${domainRows.length} accounts, the ${domainPlan.tier.toUpperCase()} plan limit of ${domainPlan.seats}. The highest plan on a domain sets its shared seat limit. Ask a workspace owner to upgrade, or sign in with an existing account.`,
    };
  }

  const initialRole = isOrgOwner ? 'owner' : 'client';
  const passwordPlaceholder = await deps.hashPassword(generateUnusablePassword());
  const insertPayload = {
    Name: fullName,
    Email: normalizedEmail,
    Password: passwordPlaceholder,
    Tier: 'free',
    companyName,
    companyLogo: companyLogo || null,
    currency,
    Role: initialRole,
    ...(authUser?.id ? { uid: authUser.id, customer_uid: authUser.id } : {}),
  };

  let createdRow = null;
  let insertError = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await supabase.from('Credentials').insert([insertPayload]).select().single();
    createdRow = res.data;
    insertError = res.error;
    if (!insertError) break;

    const msg = String(insertError.message || '').toLowerCase();
    const isMissingCol =
      insertError.code === '42703' || insertError.code === 'PGRST204' || msg.includes('column');
    if (!isMissingCol) break;

    // Extract the exact missing column from messages like
    // 'column "customer_uid" of relation "Credentials" does not exist'.
    // Do NOT use substring matching here: 'customer_uid'.includes('uid') is
    // true, and stripping `uid` breaks the RLS `uid = auth.uid()` check.
    const quotedCol = insertError.message?.match(/column\s+"([^"]+)"/i)?.[1];
    let stripped = false;
    if (quotedCol && quotedCol in insertPayload) {
      delete insertPayload[quotedCol];
      stripped = true;
    } else {
      for (const col of ['customer_uid', 'Role', 'role', 'currency', 'Currency', 'uid']) {
        if (new RegExp(`\\b${col}\\b`, 'i').test(msg) && col in insertPayload) {
          delete insertPayload[col];
          stripped = true;
          break;
        }
      }
    }
    if (!stripped) break;
  }

  if (insertError || !createdRow) {
    return {
      account: null,
      error: insertError?.message || 'Unable to provision workspace account in Credentials.',
    };
  }

  return {
    account: buildAccountFromCredentialRow(createdRow, {
      email: normalizedEmail,
      authUid: authUser?.id || '',
      fullName,
      companyName,
      companyLogo,
      currency,
      getCurrencyCode: deps.getCurrencyCode,
    }),
    error: null,
  };
}

/**
 * Completes OAuth / email-verification callback using Supabase Auth PKCE/OTP or existing session.
 */
export async function completeAuthCallbackFlow(supabase, urlString, deps) {
  const url = new URL(urlString, 'https://localhost');
  const searchParams = url.searchParams;
  const hashParams = new URLSearchParams(String(url.hash || '').replace(/^#/, ''));

  const providerError =
    searchParams.get('error_description') ||
    hashParams.get('error_description') ||
    searchParams.get('error') ||
    hashParams.get('error');
  if (providerError) {
    return {
      account: null,
      error: providerError === 'access_denied' ? 'Google sign-in was cancelled.' : providerError,
    };
  }

  const code = String(searchParams.get('code') || '').trim();
  const tokenHash = String(searchParams.get('token_hash') || '').trim();
  const type = String(searchParams.get('type') || '').trim();

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      // detectSessionInUrl may have already exchanged this PKCE code.
      const existing = await supabase.auth.getSession().catch(() => null);
      const sessionUser = existing?.data?.session?.user;
      if (!sessionUser) {
        return { account: null, error: error.message || 'Unable to complete sign-in.' };
      }
    }
  } else if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
    if (error) {
      return { account: null, error: error.message || 'Verification link is invalid or expired.' };
    }
  } else {
    const { data, error } = await supabase.auth.getSession();
    if (error) {
      return { account: null, error: error.message || 'Unable to verify session.' };
    }
    if (!data?.session?.user) {
      return { account: null, error: 'Authentication session could not be verified.' };
    }
  }

  const userRes =
    typeof supabase.auth.getUser === 'function'
      ? await supabase.auth.getUser()
      : await supabase.auth.getSession().then((r) => ({ data: { user: r?.data?.session?.user }, error: r?.error }));

  const authUser = userRes?.data?.user;
  if (userRes?.error || !authUser?.email) {
    return {
      account: null,
      error: userRes?.error?.message || 'Google did not return an email address. Please try again.',
    };
  }

  const resolved = await ensureCredentialProfileForAuthUser(supabase, authUser, deps);
  if (resolved.error || !resolved.account) {
    try {
      await supabase.auth.signOut();
    } catch {}
    return { account: null, error: resolved.error || 'Unable to verify workspace access.' };
  }

  return resolved;
}
