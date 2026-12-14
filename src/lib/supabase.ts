import { createClient } from '@supabase/supabase-js';
import { UserAccount, PlanTierType, UserRole, STORAGE_KEY_USER, STORAGE_KEY_USERS_DB } from '../types/auth';
import { hashPassword, verifyPassword } from './security';
import { extractRootDomain, validateWorkEmail, resolveDomainSeatPlan, hasUnlimitedDomainSeats } from './workEmailValidator';
import { getCurrencyCode } from './currency';

// 1. Read Supabase credentials from Vite environment variables (.env)
// Supports both VITE_ prefixed and standard SUPABASE_ prefixed variables
const supabaseUrl = 
  import.meta.env.VITE_SUPABASE_URL || 
  import.meta.env.SUPABASE_URL || 
  '';

// Pricing is never read with this client: recovery_plan_limits.Price comes
// only from the server-side /api/plan-limits endpoint.
const supabaseKey = 
  import.meta.env.SUPABASE_SERVICE_ROLE_KEY || 
  import.meta.env.VITE_SUPABASE_ANON_KEY || 
  import.meta.env.SUPABASE_ANON_KEY || 
  '';

// Detect if Supabase is properly configured
export const isSupabaseConfigured = Boolean(
  supabaseUrl && 
  supabaseKey && 
  !supabaseUrl.includes('your-project') &&
  supabaseUrl.startsWith('https://')
);

// 2. Initialize Supabase Client
export const supabase = isSupabaseConfigured 
  ? createClient(supabaseUrl, supabaseKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

const GOOGLE_AUTH_STATE_KEY = 'scalepods_google_auth_state';
const googleCodeExchangeInFlight = new Map<
  string,
  Promise<{ account: UserAccount | null; error: string | null }>
>();

/** Redirect URI that must be allowlisted in Google Cloud Console OAuth settings. */
export function getGoogleAuthRedirectUrl(): string {
  return `${window.location.origin}/auth/google/callback`;
}

/**
 * Starts Google sign-in/up directly via Google OAuth 2.0 using VITE_GOOGLE_CLIENT_ID.
 * Exchanging the returned code server-side avoids requiring Google provider
 * configuration in Supabase Auth while keeping all credentials in Credentials.
 */
export async function startGoogleSignIn(): Promise<{ error: string | null }> {
  const clientId = String(import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();
  if (!clientId || clientId.includes('your-google-client-id')) {
    return { error: 'Google Client ID (VITE_GOOGLE_CLIENT_ID) is not configured.' };
  }

  const state = generateUnusablePassword().slice(0, 32);
  try {
    sessionStorage.setItem(GOOGLE_AUTH_STATE_KEY, state);
  } catch {
    // Continue even if sessionStorage is restricted in strict privacy mode.
  }

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getGoogleAuthRedirectUrl(),
    response_type: 'code',
    scope: 'openid email profile',
    prompt: 'select_account',
    state,
  });

  window.location.href = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  return { error: null };
}

/**
 * Completes the direct Google OAuth callback (/auth/google/callback):
 * checks CSRF state, exchanges the authorization code at /api/google-auth, and
 * resolves or provisions the matching Credentials row.
 */
export async function completeGoogleSignIn(): Promise<{
  account: UserAccount | null;
  error: string | null;
}> {
  const searchParams = new URLSearchParams(window.location.search);
  const code = String(searchParams.get('code') || '').trim();
  const returnedState = String(searchParams.get('state') || '').trim();

  if (!code) {
    return { account: null, error: 'Google did not return an authorization code. Please try again.' };
  }

  // Deduplicate React StrictMode double-mounts for the same single-use OAuth code.
  const existingPromise = googleCodeExchangeInFlight.get(code);
  if (existingPromise) {
    return existingPromise;
  }

  const run = (async (): Promise<{ account: UserAccount | null; error: string | null }> => {
    try {
      let expectedState = '';
      try {
        expectedState = sessionStorage.getItem(GOOGLE_AUTH_STATE_KEY) || '';
        sessionStorage.removeItem(GOOGLE_AUTH_STATE_KEY);
      } catch {}

      if (expectedState && returnedState !== expectedState) {
        return {
          account: null,
          error: 'Google sign-in state mismatch. Please start sign-in again.',
        };
      }

      const response = await fetch('/api/google-auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          redirectUri: getGoogleAuthRedirectUrl(),
        }),
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload?.success || !payload?.user?.email) {
        return {
          account: null,
          error: payload?.error || 'Unable to verify your Google account.',
        };
      }

      return signInWithGoogleUser({
        email: String(payload.user.email),
        fullName: String(payload.user.name || ''),
        avatarUrl: String(payload.user.picture || ''),
      });
    } catch (err: any) {
      return { account: null, error: err?.message || 'Unable to complete Google sign-in.' };
    }
  })();

  googleCodeExchangeInFlight.set(code, run);
  return run;
}

/**
 * SIGN UP USER:
 * Inserts a new record into the "Credentials" table:
 * - "Name": fullName
 * - "Email": email
 * - "Password": password
 * - "Tier": 'free'
 * - "companyName": companyName
 * - "companyLogo": companyLogo
 */
export async function signUpUser(params: {
  email: string;
  password: string;
  fullName: string;
  companyName: string;
  companyLogo?: string | null;
  currency?: string;
  role?: UserRole;
}): Promise<{ account: UserAccount | null; error: string | null }> {
  const { email, password, fullName, companyName, companyLogo, currency, role = 'client' } = params;
  const normalizedCurrency = getCurrencyCode(currency, 'INR');
  const normalizedEmail = email.trim().toLowerCase();

  // Phase 1: Work Email Validation (Filtering Out Personal / Disposable Emails)
  const emailValidation = validateWorkEmail(normalizedEmail);
  if (!emailValidation.isValid) {
    return { account: null, error: emailValidation.error || 'Please use a corporate work email address.' };
  }
  const domain = emailValidation.domain;
  const rootDomain = emailValidation.rootDomain || domain;

  if (!companyLogo || !companyLogo.trim()) {
    return { account: null, error: 'Company logo is required to create an account.' };
  }

  if (isSupabaseConfigured && supabase) {
    try {
      // 1. Check if user with this email already exists in "Credentials"
      const { data: existingUser, error: checkError } = await supabase
        .from('Credentials')
        .select('id')
        .ilike('Email', normalizedEmail)
        .maybeSingle();

      if (checkError && checkError.code !== 'PGRST116') {
        console.warn('Check user query notice:', checkError);
      }

      if (existingUser) {
        return { account: null, error: 'An account with this email already exists. Please log in.' };
      }

      // Phase 2: Domain-Level Seat Quota Enforcement
      // Checks across rootDomain to prevent subdomain bypass abuse (e.g. sales.acme.com vs eng.acme.com).
      // Plans stay exclusive to each person; only the shared seat limit comes
      // from the highest plan held on the domain (Free/Basic 3, Growth 5, Enterprise 10).
      let isOrgOwner = true;
      // Test/internal domains (e.g. scalepods.co) are exempt from seat limits.
      const unlimitedSeats = hasUnlimitedDomainSeats(rootDomain);

      const { data: domainAccounts, error: domainCheckError } = await supabase
        .from('Credentials')
        .select('*')
        .or(`Email.ilike.%@${rootDomain},Email.ilike.%.${rootDomain}`);

      if (domainCheckError) {
        console.warn('Domain quota check notice:', domainCheckError);
      }

      const domainRows = domainAccounts || [];
      const domainPlan = resolveDomainSeatPlan(
        domainRows.map((row: any) => row.Tier ?? row.tier ?? row.plan_tier),
        domainRows.length
      );
      // The new account keeps its own plan; it does not inherit the domain's
      // highest plan. Only the seat allowance is shared.
      const assignedTier: PlanTierType = 'free';

      if (domainRows.length > 0) {
        isOrgOwner = false; // Existing account(s) exist; this user is a team member

        if (!unlimitedSeats && domainRows.length >= domainPlan.seats) {
          return {
            account: null,
            error: `Your domain (${rootDomain}) already has ${domainRows.length} accounts, the ${domainPlan.tier.toUpperCase()} plan limit of ${domainPlan.seats}. The highest plan on a domain sets its shared seat limit. Ask a workspace owner to upgrade, or sign in with an existing account.`,
          };
        }
      }

      // 2. Cryptographically hash password before storing in Supabase
      const hashedPassword = await hashPassword(password);

      // 3. Insert new user into "Credentials" (Account #1 is marked owner, subsequent users are team members)
      const initialRole: UserRole = isOrgOwner ? 'owner' : (role || 'client');
      const insertPayload: Record<string, any> = {
        Name: fullName,
        Email: normalizedEmail,
        Password: hashedPassword,
        Tier: assignedTier,
        companyName: companyName,
        companyLogo: companyLogo || null,
        currency: normalizedCurrency,
        Role: initialRole,
      };

      let createdRow: any = null;
      let insertError: any = null;

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const res = await supabase
          .from('Credentials')
          .insert([insertPayload])
          .select()
          .single();

        createdRow = res.data;
        insertError = res.error;
        if (!insertError) break;

        const msg = (insertError.message || '').toLowerCase();
        const isMissingCol =
          insertError.code === '42703' ||
          insertError.code === 'PGRST204' ||
          msg.includes('column');
        if (!isMissingCol) break;

        let stripped = false;
        if (msg.includes('role') && ('Role' in insertPayload || 'role' in insertPayload)) {
          delete insertPayload.Role;
          delete insertPayload.role;
          stripped = true;
        }
        if (msg.includes('currency') && ('currency' in insertPayload || 'Currency' in insertPayload)) {
          delete insertPayload.currency;
          delete insertPayload.Currency;
          stripped = true;
        }
        if (!stripped) break;
      }

      if (insertError) {
        return { account: null, error: insertError.message || 'Failed to create user in Credentials table.' };
      }

      if (!createdRow) {
        return { account: null, error: 'Sign up failed. Please try again.' };
      }

      // Read role from DB (checks both Role and role, defaults to 'client')
      const rawRole = (createdRow.Role ?? createdRow.role)
        ? String(createdRow.Role ?? createdRow.role).trim().toLowerCase()
        : null;
      const assignedRole: UserRole = rawRole === 'developer' ? 'developer' : rawRole === 'owner' ? 'owner' : isOrgOwner ? 'owner' : 'client';

      const customerUid = (createdRow.customer_uid ?? createdRow.uid)
        ? String(createdRow.customer_uid ?? createdRow.uid)
        : String(createdRow.id);

      const account: UserAccount = {
        id: String(createdRow.id),
        customer_uid: customerUid,
        uid: customerUid,
        email: createdRow.Email || normalizedEmail,
        connected_email: createdRow.connected_email || undefined,
        name: createdRow.Name || fullName,
        companyName: createdRow.companyName || companyName,
        companyLogo: createdRow.companyLogo || undefined,
        planTier: ((createdRow.Tier ?? createdRow.tier)?.toLowerCase() || 'free') as PlanTierType,
        billingCycle: 'monthly',
        currency: getCurrencyCode(createdRow.currency ?? createdRow.Currency ?? normalizedCurrency, 'INR'),
        role: assignedRole,
        isOwner: isOrgOwner || assignedRole === 'owner',
        domain: rootDomain,
        createdAt: createdRow.created_at || new Date().toISOString(),
        authenticatedAt: new Date().toISOString(),
      };

      // Persist active session in localStorage
      localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(account));
      return { account, error: null };
    } catch (err: any) {
      return { account: null, error: err?.message || 'Network error connecting to Supabase.' };
    }
  }

  // --- LOCAL DEV MODE (Fallback when Supabase .env keys are not provided yet) ---
  try {
    const usersDbRaw = localStorage.getItem(STORAGE_KEY_USERS_DB) || '[]';
    const usersDb = JSON.parse(usersDbRaw);

    if (usersDb.some((u: any) => u.email.toLowerCase() === normalizedEmail)) {
      return { account: null, error: 'An account with this work email already exists. Please log in.' };
    }

    // Phase 2: Domain-Level Seat Quota in Local Storage (matches across root domain).
    // Plans stay exclusive to each person; only the shared seat limit comes
    // from the highest plan held on the domain (Free/Basic 3, Growth 5, Enterprise 10).
    const domainAccounts = usersDb.filter((u: any) => {
      const email = String(u.email || '').toLowerCase();
      return extractRootDomain(email) === rootDomain;
    });
    const domainPlan = resolveDomainSeatPlan(
      domainAccounts.map((u: any) => u.planTier || 'free'),
      domainAccounts.length
    );
    // The new account keeps its own plan; it does not inherit the domain's
    // highest plan. Only the seat allowance is shared.
    const assignedTier: PlanTierType = 'free';
    const isOrgOwner = domainAccounts.length === 0;
    // Test/internal domains (e.g. scalepods.co) are exempt from seat limits.
    const unlimitedSeats = hasUnlimitedDomainSeats(rootDomain);

    if (!unlimitedSeats && domainAccounts.length > 0 && domainAccounts.length >= domainPlan.seats) {
      return {
        account: null,
        error: `Your domain (${rootDomain}) already has ${domainAccounts.length} accounts, the ${domainPlan.tier.toUpperCase()} plan limit of ${domainPlan.seats}. The highest plan on a domain sets its shared seat limit. Ask a workspace owner to upgrade, or sign in with an existing account.`,
      };
    }

    const assignedRole: UserRole = isOrgOwner ? 'owner' : (role || 'client');

    const newAccount: UserAccount = {
      id: `usr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      email: normalizedEmail,
      name: fullName,
      companyName,
      companyLogo: companyLogo || undefined,
      planTier: assignedTier,
      billingCycle: 'monthly',
      currency: normalizedCurrency,
      role: assignedRole,
      isOwner: isOrgOwner,
      domain: rootDomain,
      createdAt: new Date().toISOString(),
      authenticatedAt: new Date().toISOString(),
    };

    const hashedPassword = await hashPassword(password);

    usersDb.push({
      ...newAccount,
      password: hashedPassword,
    });

    localStorage.setItem(STORAGE_KEY_USERS_DB, JSON.stringify(usersDb));
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(newAccount));

    return { account: newAccount, error: null };
  } catch (err: any) {
    return { account: null, error: err?.message || 'Local storage error' };
  }
}

/**
 * SIGN IN USER:
 * Queries the "Credentials" table by Email and verifies Password.
 */
export async function signInUser(params: {
  email: string;
  password: string;
}): Promise<{ account: UserAccount | null; error: string | null }> {
  const { email, password } = params;
  const normalizedEmail = email.trim().toLowerCase();

  if (isSupabaseConfigured && supabase) {
    try {
      // 1. Query "Credentials" table for matching Email
      const { data: userRow, error: fetchError } = await supabase
        .from('Credentials')
        .select('*')
        .ilike('Email', normalizedEmail)
        .maybeSingle();

      if (fetchError) {
        return { account: null, error: `Authentication error: ${fetchError.message}` };
      }

      if (!userRow) {
        return { account: null, error: 'No account found with this email. Please sign up.' };
      }

      // 2. Cryptographically verify password
      const isPasswordValid = await verifyPassword(password, userRow.Password);
      if (!isPasswordValid) {
        return { account: null, error: 'Incorrect password. Please verify your credentials.' };
      }

      // Read role from DB column "Role" or "role" in Supabase Credentials table
      const rawRole = (userRow.Role ?? userRow.role)
        ? String(userRow.Role ?? userRow.role).trim().toLowerCase()
        : null;
      const assignedRole: UserRole = rawRole === 'developer' ? 'developer' : 'client';

      const customerUid = (userRow.customer_uid ?? userRow.uid)
        ? String(userRow.customer_uid ?? userRow.uid)
        : String(userRow.id);

      const account: UserAccount = {
        id: String(userRow.id),
        customer_uid: customerUid,
        uid: customerUid,
        email: userRow.Email || normalizedEmail,
        connected_email: userRow.connected_email || undefined,
        name: userRow.Name || 'Admin',
        companyName: userRow.companyName || 'My Enterprise',
        companyLogo: userRow.companyLogo || undefined,
        planTier: ((userRow.Tier ?? userRow.tier)?.toLowerCase() || 'free') as PlanTierType,
        billingCycle: 'monthly',
        currency: getCurrencyCode(userRow.currency ?? userRow.Currency, 'INR'),
        role: assignedRole,
        createdAt: userRow.created_at || new Date().toISOString(),
        authenticatedAt: new Date().toISOString(),
      };

      // Persist active session in localStorage
      localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(account));
      return { account, error: null };
    } catch (err: any) {
      return { account: null, error: err?.message || 'Failed to authenticate with Supabase.' };
    }
  }

  // --- LOCAL DEV MODE Fallback ---
  try {
    const usersDbRaw = localStorage.getItem(STORAGE_KEY_USERS_DB) || '[]';
    const usersDb = JSON.parse(usersDbRaw);

    const userRecord = usersDb.find(
      (u: any) => u.email.toLowerCase() === normalizedEmail
    );

    if (!userRecord) {
      return { account: null, error: 'No account found with this email. Please sign up.' };
    }

    const isPasswordValid = await verifyPassword(password, userRecord.password);
    if (!isPasswordValid) {
      return { account: null, error: 'Incorrect password. Please verify your credentials.' };
    }

    const rawRole = userRecord.role ? String(userRecord.role).trim().toLowerCase() : null;
    const assignedRole: UserRole = rawRole === 'developer' ? 'developer' : 'client';

    const account: UserAccount = {
      id: userRecord.id,
      customer_uid: userRecord.customer_uid || userRecord.uid || userRecord.id,
      uid: userRecord.uid || userRecord.customer_uid || userRecord.id,
      email: userRecord.email,
      connected_email: userRecord.connected_email || undefined,
      name: userRecord.name,
      companyName: userRecord.companyName,
      companyLogo: userRecord.companyLogo || undefined,
      planTier: userRecord.planTier || 'free',
      billingCycle: userRecord.billingCycle || 'monthly',
      currency: getCurrencyCode(userRecord.currency, 'INR'),
      role: assignedRole,
      createdAt: userRecord.createdAt,
      authenticatedAt: new Date().toISOString(),
    };

    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(account));
    return { account, error: null };
  } catch (err: any) {
    return { account: null, error: err?.message || 'Local sign in error' };
  }
}

function generateUnusablePassword(): string {
  const bytes = new Uint8Array(32);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function companyNameFromEmail(email: string): string {
  const domainPart = email.split('@')[1]?.split('.')[0] || 'My Enterprise';
  const words = domainPart
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return words.join(' ') || 'My Enterprise';
}

function defaultGoogleLogo(fullName: string): string {
  const initial = (fullName.trim().charAt(0) || 'R').toUpperCase().replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#7c3aed"/><text x="64" y="80" font-size="56" text-anchor="middle" fill="#ffffff" font-family="Arial,sans-serif">${initial}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function accountFromGoogleCredentialRow(row: any, fallbackEmail: string): UserAccount {
  const rawRole = (row.Role ?? row.role)
    ? String(row.Role ?? row.role).trim().toLowerCase()
    : null;
  const assignedRole: UserRole = rawRole === 'developer' ? 'developer' : rawRole === 'owner' ? 'owner' : 'client';
  const customerUid = (row.customer_uid ?? row.uid)
    ? String(row.customer_uid ?? row.uid)
    : String(row.id);
  const domain = row.domain || String(row.Email || row.email || fallbackEmail).split('@')[1] || '';

  return {
    id: String(row.id),
    customer_uid: customerUid,
    uid: customerUid,
    email: row.Email || row.email || fallbackEmail,
    connected_email: row.connected_email || undefined,
    name: row.Name || row.name || fallbackEmail.split('@')[0],
    companyName: row.companyName || row.company_name || companyNameFromEmail(fallbackEmail),
    companyLogo: row.companyLogo || row.company_logo || undefined,
    planTier: ((row.Tier ?? row.tier)?.toLowerCase() || 'free') as PlanTierType,
    billingCycle: row.billingCycle || 'monthly',
    currency: getCurrencyCode(row.currency ?? row.Currency, 'INR'),
    role: assignedRole,
    isOwner: assignedRole === 'owner',
    domain,
    createdAt: row.created_at || new Date().toISOString(),
    authenticatedAt: new Date().toISOString(),
  };
}

/**
 * Resolves a verified Google identity against the custom Credentials table.
 * Existing accounts sign in directly; new Google users are created with an
 * unusable random password and can still use email/password reset later.
 */
export async function signInWithGoogleUser(params: {
  email: string;
  fullName?: string;
  avatarUrl?: string;
}): Promise<{ account: UserAccount | null; error: string | null }> {
  const normalizedEmail = params.email.trim().toLowerCase();
  const fullName = String(params.fullName || '').trim() || normalizedEmail.split('@')[0];

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return { account: null, error: 'Google did not return a valid email address.' };
  }

  const newAccountParams = {
    email: normalizedEmail,
    password: generateUnusablePassword(),
    fullName,
    companyName: companyNameFromEmail(normalizedEmail),
    companyLogo: params.avatarUrl || defaultGoogleLogo(fullName),
    role: 'client' as UserRole,
  };

  if (isSupabaseConfigured && supabase) {
    try {
      const row = await readCredentialsRow([[
        { column: 'Email', operator: 'ilike', value: normalizedEmail },
        { column: 'email', operator: 'ilike', value: normalizedEmail },
      ]]);

      if (row) {
        const account = accountFromGoogleCredentialRow(row, normalizedEmail);
        localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(account));
        return { account, error: null };
      }

      const emailValidation = validateWorkEmail(normalizedEmail);
      if (!emailValidation.isValid) {
        return {
          account: null,
          error: emailValidation.error || 'Google sign-up requires a corporate work email.',
        };
      }

      return signUpUser(newAccountParams);
    } catch (err: any) {
      return { account: null, error: err?.message || 'Unable to sign in with Google.' };
    }
  }

  // Local dev fallback keeps the same lookup/create behaviour without Supabase.
  try {
    const usersDbRaw = localStorage.getItem(STORAGE_KEY_USERS_DB) || '[]';
    const usersDb = JSON.parse(usersDbRaw);
    const existing = usersDb.find(
      (user: any) => String(user.email || '').toLowerCase() === normalizedEmail
    );

    if (existing) {
      const account: UserAccount = {
        id: existing.id,
        customer_uid: existing.customer_uid || existing.uid || existing.id,
        uid: existing.uid || existing.customer_uid || existing.id,
        email: existing.email,
        name: existing.name,
        companyName: existing.companyName,
        companyLogo: existing.companyLogo,
        planTier: existing.planTier || 'free',
        billingCycle: existing.billingCycle || 'monthly',
        currency: getCurrencyCode(existing.currency, 'INR'),
        role: existing.role || 'client',
        createdAt: existing.createdAt || new Date().toISOString(),
        authenticatedAt: new Date().toISOString(),
      };
      localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(account));
      return { account, error: null };
    }

    return signUpUser(newAccountParams);
  } catch (err: any) {
    return { account: null, error: err?.message || 'Local Google sign-in failed.' };
  }
}

/**
 * SIGN OUT:
 * Clears Supabase session and localStorage.
 */
export async function signOutUser(): Promise<void> {
  if (isSupabaseConfigured && supabase) {
    try {
      await supabase.auth.signOut();
    } catch (e) {
      // Ignored for custom credentials table
    }
  }
  localStorage.removeItem(STORAGE_KEY_USER);
}

interface CredentialFilter {
  column: string;
  operator: 'eq' | 'ilike';
  value: string | number;
}

async function tryCredentialFilter(
  filter: CredentialFilter
): Promise<{ row: any | null; columnExists: boolean }> {
  if (!supabase) return { row: null, columnExists: false };

  try {
    // Select every column instead of guessing names: PostgREST returns 400 as
    // soon as a single select field does not exist, which made the old
    // multi-column fallback loop fail on every deployment.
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

/**
 * Reads the authoritative account state from Supabase. The browser keeps a
 * cached session in localStorage, so a tier edited directly in the Credentials
 * table would otherwise never be reflected in the UI.
 *
 * Each lookup has ordered column alternatives. An alternative is only tried
 * when the previous column is missing from the schema, not when a valid column
 * simply has no matching row.
 */
async function readCredentialsRow(lookups: CredentialFilter[][]): Promise<any | null> {
  for (const alternatives of lookups) {
    for (const filter of alternatives) {
      const { row, columnExists } = await tryCredentialFilter(filter);
      if (row) return row;
      if (columnExists) break;
    }
  }
  return null;
}

export interface RemoteAccountState {
  tier: PlanTierType | null;
  uid: string | null;
  name: string | null;
  companyName: string | null;
  companyLogo: string | null;
  connectedEmail: string | null;
  currency: string | null;
  planExpiresAt: string | null;
  passwordChangedAt: string | null;
}

export async function fetchRemoteAccountState(
  user: Pick<UserAccount, 'email' | 'customer_uid' | 'uid' | 'id'>
): Promise<RemoteAccountState | null> {
  if (!isSupabaseConfigured || !supabase) return null;

  const planTiers: PlanTierType[] = ['free', 'basic', 'growth', 'enterprise'];

  const normalize = (row: any): RemoteAccountState => {
    const rawTier = row?.Tier ?? row?.tier ?? row?.plan_tier ?? '';
    const tierValue = String(rawTier).trim().toLowerCase() as PlanTierType;
    const rawUid = row?.customer_uid ?? row?.uid ?? row?.id;
    const text = (value: unknown) =>
      value === undefined || value === null || String(value).trim() === ''
        ? null
        : String(value);
    const rawCurrency = text(row?.currency ?? row?.Currency);
    return {
      tier: planTiers.includes(tierValue) ? tierValue : null,
      uid: rawUid !== undefined && rawUid !== null ? String(rawUid) : null,
      name: text(row?.Name ?? row?.name),
      companyName: text(row?.companyName ?? row?.company_name),
      companyLogo: text(row?.companyLogo ?? row?.company_logo),
      connectedEmail: text(row?.connected_email ?? row?.ConnectedEmail),
      currency: rawCurrency ? getCurrencyCode(rawCurrency, 'INR') : null,
      planExpiresAt: text(
        row?.plan_expires_at ??
        row?.PlanExpiresAt ??
        row?.planExpiry ??
        row?.PlanExpiry ??
        row?.expires_at
      ),
      passwordChangedAt: text(row?.password_changed_at ?? row?.PasswordChangedAt),
    };
  };

  try {
    const lookups: CredentialFilter[][] = [];

    const email = (user.email || '').trim().toLowerCase();
    if (email) {
      lookups.push([
        { column: 'Email', operator: 'ilike', value: email },
        { column: 'email', operator: 'ilike', value: email },
      ]);
    }

    const uid = user.customer_uid || user.uid || '';
    if (uid && uid !== 'local_user') {
      lookups.push([
        { column: 'uid', operator: 'eq', value: uid },
        { column: 'customer_uid', operator: 'eq', value: uid },
      ]);
    }

    const numericId = Number(user.id);
    if (!Number.isNaN(numericId) && numericId > 0) {
      lookups.push([{ column: 'id', operator: 'eq', value: numericId }]);
    }

    const row = await readCredentialsRow(lookups);
    return row ? normalize(row) : null;
  } catch (err) {
    console.warn('Unable to refresh account state from Supabase:', err);
  }

  return null;
}

/**
 * UPDATE PLAN TIER:
 * Updates the "Tier" column in the "Credentials" table and localStorage.
 */
export async function updatePlanTierInSupabase(
  userId: string,
  newTier: PlanTierType,
  cycle: 'monthly' | 'annual',
  userEmail?: string,
  customerUid?: string,
  planExpiresAt?: string
): Promise<void> {
  if (isSupabaseConfigured && supabase) {
    try {
      // 1. Update "Tier" in "Credentials" table
      // Uses Email matching first to prevent PostgreSQL "invalid input syntax for integer: UUID" errors
      let credUpdated = false;
      const cleanEmail = (userEmail || '').toLowerCase().trim();

      if (cleanEmail) {
        // Try uppercase "Tier"
        const attempt1 = await supabase
          .from('Credentials')
          .update({ Tier: newTier })
          .ilike('Email', cleanEmail);
        
        if (!attempt1.error) {
          credUpdated = true;
        } else {
          // Fallback to lowercase "tier"
          const attempt2 = await supabase
            .from('Credentials')
            .update({ tier: newTier })
            .ilike('Email', cleanEmail);
          if (!attempt2.error) credUpdated = true;
        }
      }

      // If not updated by Email, try matching by uid
      const targetUid = customerUid || userId;
      if (!credUpdated && targetUid && targetUid !== 'local_user') {
        const attemptUid1 = await supabase
          .from('Credentials')
          .update({ Tier: newTier })
          .eq('uid', targetUid);

        if (!attemptUid1.error) {
          credUpdated = true;
        } else {
          const attemptUid2 = await supabase
            .from('Credentials')
            .update({ tier: newTier })
            .eq('uid', targetUid);
          if (!attemptUid2.error) credUpdated = true;
        }
      }

      // If still not updated, try matching by numeric id
      const numericId = Number(userId);
      if (!credUpdated && !isNaN(numericId) && numericId > 0) {
        const attemptId1 = await supabase
          .from('Credentials')
          .update({ Tier: newTier })
          .eq('id', numericId);

        if (attemptId1.error) {
          await supabase
            .from('Credentials')
            .update({ tier: newTier })
            .eq('id', numericId);
        }
      }

      // 2. Also sync plan_tier to all existing invoices in recovery_outreach table
      // Matches by both customer_uid and customer_email to guarantee coverage
      try {
        if (targetUid && targetUid !== 'local_user') {
          await supabase
            .from('recovery_outreach')
            .update({ plan_tier: newTier })
            .eq('customer_uid', String(targetUid));
        }

        if (cleanEmail) {
          await supabase
            .from('recovery_outreach')
            .update({ plan_tier: newTier })
            .ilike('customer_email', cleanEmail);
        }
      } catch (err) {
        console.warn('Notice updating plan_tier in recovery_outreach table:', err);
      }
    } catch (e) {
      console.warn('Failed to update Tier in Credentials table:', e);
    }
  }

  // Update active localStorage session
  const stored = localStorage.getItem(STORAGE_KEY_USER);
  if (stored) {
    try {
      const parsed: UserAccount = JSON.parse(stored);
      parsed.planTier = newTier;
      parsed.billingCycle = cycle;
      if (planExpiresAt) parsed.planExpiresAt = planExpiresAt;
      localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(parsed));
    } catch (e) {
      console.warn('Failed to update local storage user tier:', e);
    }
  }
}

/**
 * UPDATE ACCOUNT PROFILE:
 * Persists the editable account fields (name, company name and logo) in the
 * authoritative Credentials table and mirrors them into the local session.
 * Work email is intentionally not editable here: it is the account identity
 * used for sign-in and for scoping all recovery records.
 */
export async function updateUserProfileInSupabase(
  user: UserAccount,
  patch: { name: string; companyName: string; companyLogo?: string | null; currency?: string }
): Promise<{ account: UserAccount; error: string | null }> {
  const cleanEmail = (user.email || '').trim().toLowerCase();
  const name = patch.name.trim();
  const companyName = patch.companyName.trim();
  const logo = patch.companyLogo ?? '';
  const currency = patch.currency ? getCurrencyCode(patch.currency, 'INR') : undefined;

  if (!name || !companyName) {
    return { account: user, error: 'Name and company name are required.' };
  }

  if (isSupabaseConfigured && supabase) {
    // Different deployments use different capitalisation for these columns.
    // Try a full payload first, then progressively simpler variants.
    const payloads = currency
      ? [
          { Name: name, companyName, companyLogo: logo, currency },
          { name, company_name: companyName, company_logo: logo, currency },
          { Name: name, companyName, currency },
          { name, company_name: companyName, currency },
          { Name: name, companyName, companyLogo: logo },
          { name, company_name: companyName, company_logo: logo },
          { Name: name, companyName },
          { name, company_name: companyName },
        ]
      : [
          { Name: name, companyName, companyLogo: logo },
          { name, company_name: companyName, company_logo: logo },
          { Name: name, companyName },
          { name, company_name: companyName },
        ];

    const filters: Array<{ column: string; operator: 'eq' | 'ilike'; value: string | number }> = [];
    if (cleanEmail) filters.push({ column: 'Email', operator: 'ilike', value: cleanEmail });
    if (cleanEmail) filters.push({ column: 'email', operator: 'ilike', value: cleanEmail });

    const uid = user.customer_uid || user.uid || '';
    if (uid && uid !== 'local_user') {
      filters.push({ column: 'uid', operator: 'eq', value: uid });
      filters.push({ column: 'customer_uid', operator: 'eq', value: uid });
    }
    const numericId = Number(user.id);
    if (!Number.isNaN(numericId) && numericId > 0) {
      filters.push({ column: 'id', operator: 'eq', value: numericId });
    }

    let saved = false;
    for (const filter of filters) {
      for (const payload of payloads) {
        try {
          let query = supabase.from('Credentials').update(payload);
          query = filter.operator === 'ilike'
            ? query.ilike(filter.column, String(filter.value))
            : query.eq(filter.column, filter.value);
          const { error } = await query;
          if (!error) {
            saved = true;
            break;
          }
        } catch {
          // Try the next column spelling / identifier.
        }
      }
      if (saved) break;
    }

    if (!saved) {
      return {
        account: user,
        error: 'Could not save profile details to the server. Please try again.',
      };
    }
  }

  const updated: UserAccount = {
    ...user,
    name,
    companyName,
    companyLogo: logo || undefined,
    ...(currency ? { currency } : {}),
  };

  try {
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updated));
    const usersDbRaw = localStorage.getItem(STORAGE_KEY_USERS_DB);
    if (usersDbRaw) {
      const usersDb: any[] = JSON.parse(usersDbRaw);
      let changed = false;
      const next = usersDb.map((entry) => {
        if (
          (entry.email || '').toLowerCase() !== cleanEmail &&
          entry.id !== user.id
        ) {
          return entry;
        }
        changed = true;
        return {
          ...entry,
          name,
          companyName,
          companyLogo: logo || undefined,
        };
      });
      if (changed) localStorage.setItem(STORAGE_KEY_USERS_DB, JSON.stringify(next));
    }
  } catch (err) {
    console.warn('Failed to cache updated profile locally:', err);
  }

  return { account: updated, error: null };
}
