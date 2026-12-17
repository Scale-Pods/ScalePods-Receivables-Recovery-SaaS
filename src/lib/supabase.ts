import { createClient, type User } from '@supabase/supabase-js';
import { UserAccount, PlanTierType, UserRole, STORAGE_KEY_USER, STORAGE_KEY_USERS_DB } from '../types/auth';
import { hashPassword, verifyPassword } from './security';
import { extractRootDomain, validateWorkEmail, resolveDomainSeatPlan, hasUnlimitedDomainSeats } from './workEmailValidator';
import { getCurrencyCode } from './currency';
import {
  completeAuthCallbackFlow,
  ensureCredentialProfileForAuthUser,
  stashPendingSignupProfile,
  type AuthFlowDeps,
} from './supabaseAuthFlow.mjs';

// 1. Read public Supabase credentials from Vite environment variables (.env)
// Never expose SUPABASE_SERVICE_ROLE_KEY in the browser bundle.
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || '';
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

// Detect if Supabase is properly configured
export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
    supabaseKey &&
    !supabaseUrl.includes('your-project') &&
    supabaseUrl.startsWith('https://')
);

// 2. Initialize Supabase Client (browser PKCE Auth + session management)
export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseKey, {
      auth: {
        flowType: 'pkce',
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

const authFlowDeps: AuthFlowDeps = {
  validateWorkEmail,
  resolveDomainSeatPlan,
  hasUnlimitedDomainSeats,
  hashPassword,
  getCurrencyCode,
};

let callbackInFlightKey = '';
let callbackInFlightPromise: Promise<{ account: UserAccount | null; error: string | null }> | null =
  null;

/** Redirect URI that must be allowlisted in Supabase URL Configuration. */
export function getGoogleAuthRedirectUrl(): string {
  return `${window.location.origin}/auth/google/callback`;
}

/**
 * Starts Google sign-in/up via Supabase Auth OAuth.
 * Redirects to Google and returns to /auth/google/callback for PKCE code exchange.
 */
export async function startGoogleSignIn(): Promise<{ error: string | null }> {
  if (!isSupabaseConfigured || !supabase) {
    return { error: 'Google sign-in requires Supabase Auth to be configured.' };
  }

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: getGoogleAuthRedirectUrl(),
      queryParams: {
        access_type: 'offline',
        prompt: 'select_account',
      },
    },
  });

  if (error) {
    return { error: error.message || 'Unable to start Google sign-in.' };
  }
  if (data?.url && typeof window !== 'undefined') {
    window.location.assign(data.url);
  }
  return { error: null };
}

async function resolveProfileViaServer(accessToken: string): Promise<{
  account: UserAccount | null;
  error: string | null;
  handled: boolean;
}> {
  try {
    const res = await fetch('/api/auth-profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: accessToken }),
    });
    const payload = await res.json().catch(() => ({} as any));
    if (!res.ok) {
      return { account: null, error: payload?.error || 'Unable to resolve workspace account.', handled: true };
    }
    if (payload?.account?.email) {
      return { account: payload.account as UserAccount, error: null, handled: true };
    }
    return { account: null, error: 'Unable to resolve workspace account.', handled: true };
  } catch {
    return { account: null, error: null, handled: false };
  }
}

/**
 * Completes the Supabase Auth callback (/auth/google/callback or /auth/callback):
 * handles PKCE ?code=..., email OTP ?token_hash=..., or hydrated session, then
 * resolves or provisions the matching Credentials row (enforcing corporate domains).
 */
export async function completeGoogleSignIn(): Promise<{
  account: UserAccount | null;
  error: string | null;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { account: null, error: 'Google sign-in requires Supabase Auth to be configured.' };
  }

  const currentUrl = typeof window !== 'undefined' ? window.location.href : 'https://localhost/';
  if (callbackInFlightPromise && callbackInFlightKey === currentUrl) {
    return callbackInFlightPromise;
  }

  callbackInFlightKey = currentUrl;
  callbackInFlightPromise = (async () => {
    try {
      // Exchange code / verify session on the client (needs browser PKCE storage).
      const url = new URL(currentUrl, window.location.origin);
      const searchParams = url.searchParams;
      const hashParams = new URLSearchParams(String(url.hash || '').replace(/^#/, ''));
      const providerError =
        searchParams.get('error_description') ||
        hashParams.get('error_description') ||
        searchParams.get('error') ||
        hashParams.get('error');
      if (providerError) {
        return { account: null, error: providerError === 'access_denied' ? 'Google sign-in was cancelled.' : providerError };
      }

      const code = String(searchParams.get('code') || '').trim();
      const tokenHash = String(searchParams.get('token_hash') || '').trim();
      const type = String(searchParams.get('type') || '').trim();

      if (code) {
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        if (error) {
          const existing = await supabase.auth.getSession().catch(() => null);
          if (!existing?.data?.session?.user) {
            return { account: null, error: error.message || 'Unable to complete sign-in.' };
          }
        }
      } else if (tokenHash && type) {
        const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: type as any });
        if (error) {
          return { account: null, error: error.message || 'Verification link is invalid or expired.' };
        }
      }

      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      const session = sessionData?.session;
      if (sessionError || !session?.user) {
        return { account: null, error: sessionError?.message || 'Authentication session could not be verified.' };
      }

      // Prefer server-side profile provisioning (service role) to avoid RLS blocking Credentials.
      const serverResolved = await resolveProfileViaServer(session.access_token);
      if (serverResolved.handled) {
        if (serverResolved.account) {
          try { localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(serverResolved.account)); } catch {}
          return { account: serverResolved.account, error: null };
        }
        // Server endpoint responded with an error (e.g. blocked personal email).
        if (serverResolved.error) {
          await supabase.auth.signOut().catch(() => {});
          return { account: null, error: serverResolved.error };
        }
      }

      // Fallback: client-side resolution (works when RLS allows).
      const result = await completeAuthCallbackFlow(supabase, currentUrl, authFlowDeps);
      if (result.account) {
        try { localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(result.account)); } catch {}
      }
      return result;
    } catch (err: any) {
      return { account: null, error: err?.message || 'Unable to complete authentication.' };
    }
  })();

  return callbackInFlightPromise;
}

/**
 * Resolves a Credentials-backed UserAccount from an active Supabase Auth user.
 */
export async function resolveAuthenticatedAccount(
  authUser: User | null | undefined
): Promise<{ account: UserAccount | null; error: string | null }> {
  if (!isSupabaseConfigured || !supabase || !authUser) {
    return { account: null, error: 'No active authenticated user.' };
  }

  // Prefer server-side provisioning (service role) to avoid RLS blocking Credentials.
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (token) {
      const serverResolved = await resolveProfileViaServer(token);
      if (serverResolved.handled) {
        if (serverResolved.account) {
          try { localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(serverResolved.account)); } catch {}
          return { account: serverResolved.account, error: null };
        }
        if (serverResolved.error) return { account: null, error: serverResolved.error };
      }
    }
  } catch {
    // fall back to client-side resolution
  }

  const result = await ensureCredentialProfileForAuthUser(supabase, authUser, authFlowDeps);
  if (result.account) {
    try {
      localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(result.account));
    } catch {}
  }
  return result;
}

/**
 * Checks whether an email already has an account (Credentials row or auth user).
 * Returns null when the server check is unavailable, so callers can avoid
 * offering account creation on a false negative.
 */
export async function checkAccountExists(email: string): Promise<boolean | null> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return null;
  try {
    const res = await fetch('/api/auth-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'check_signin_email', email: cleanEmail }),
    });
    if (!res.ok) return null;
    const payload = await res.json().catch(() => ({} as any));
    return typeof payload?.exists === 'boolean' ? payload.exists : null;
  } catch {
    return null;
  }
}

/**
 * SIGN UP USER via Supabase Auth:
 * Validates corporate work email & domain seat quota, registers via supabase.auth.signUp,
 * and provisions the Credentials row either immediately or upon email confirmation.
 */
export async function signUpUser(params: {
  email: string;
  password: string;
  fullName: string;
  companyName: string;
  companyLogo?: string | null;
  currency?: string;
}): Promise<{
  account: UserAccount | null;
  error: string | null;
  requiresEmailConfirmation?: boolean;
}> {
  const { email, password, fullName, companyName, companyLogo, currency } = params;
  const normalizedCurrency = getCurrencyCode(currency, 'INR');
  const normalizedEmail = email.trim().toLowerCase();

  const emailValidation = validateWorkEmail(normalizedEmail);
  if (!emailValidation.isValid) {
    return {
      account: null,
      error: emailValidation.error || 'Please use a corporate work email address.',
    };
  }
  const rootDomain = emailValidation.rootDomain || emailValidation.domain;

  if (!companyLogo || !companyLogo.trim()) {
    return { account: null, error: 'Company logo is required to create an account.' };
  }

  if (isSupabaseConfigured && supabase) {
    try {
      const { data: existingUser } = await supabase
        .from('Credentials')
        .select('id')
        .ilike('Email', normalizedEmail)
        .maybeSingle();

      if (existingUser) {
        return { account: null, error: 'An account with this email already exists. Please log in.' };
      }

      const unlimitedSeats = hasUnlimitedDomainSeats(rootDomain);
      const { data: domainAccounts } = await supabase
        .from('Credentials')
        .select('*')
        .or(`Email.ilike.%@${rootDomain},Email.ilike.%.${rootDomain}`);

      const domainRows = domainAccounts || [];
      const domainPlan = resolveDomainSeatPlan(
        domainRows.map((row: any) => row.Tier ?? row.tier ?? row.plan_tier),
        domainRows.length
      );
      if (!unlimitedSeats && domainRows.length > 0 && domainRows.length >= domainPlan.seats) {
        return {
          account: null,
          error: `Your domain (${rootDomain}) already has ${domainRows.length} accounts, the ${domainPlan.tier.toUpperCase()} plan limit of ${domainPlan.seats}. The highest plan on a domain sets its shared seat limit. Ask a workspace owner to upgrade, or sign in with an existing account.`,
        };
      }

      stashPendingSignupProfile(normalizedEmail, {
        fullName,
        companyName,
        companyLogo,
        currency: normalizedCurrency,
      });

      const { data, error } = await supabase.auth.signUp({
        email: normalizedEmail,
        password,
        options: {
          emailRedirectTo: getGoogleAuthRedirectUrl(),
          data: {
            full_name: fullName,
            company_name: companyName,
            currency: normalizedCurrency,
          },
        },
      });

      if (error) {
        return { account: null, error: error.message || 'Unable to create account.' };
      }

      // Supabase returns empty identities when email enumeration protection hides duplicate signups.
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        return { account: null, error: 'An account with this email already exists. Please log in.' };
      }

      if (data.session && data.user) {
        const resolved = await ensureCredentialProfileForAuthUser(
          supabase,
          data.user,
          authFlowDeps,
          { fullName, companyName, companyLogo, currency: normalizedCurrency }
        );
        if (resolved.account) {
          try {
            localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(resolved.account));
          } catch {}
        }
        return resolved;
      }

      return {
        account: null,
        error: null,
        requiresEmailConfirmation: true,
      };
    } catch (err: any) {
      return { account: null, error: err?.message || 'Network error connecting to Supabase.' };
    }
  }

  // --- LOCAL DEV MODE Fallback when Supabase .env keys are absent ---
  try {
    const usersDbRaw = localStorage.getItem(STORAGE_KEY_USERS_DB) || '[]';
    const usersDb = JSON.parse(usersDbRaw);

    if (usersDb.some((u: any) => u.email.toLowerCase() === normalizedEmail)) {
      return { account: null, error: 'An account with this work email already exists. Please log in.' };
    }

    const domainAccounts = usersDb.filter((u: any) => {
      const e = String(u.email || '').toLowerCase();
      return extractRootDomain(e) === rootDomain;
    });
    const domainPlan = resolveDomainSeatPlan(
      domainAccounts.map((u: any) => u.planTier || 'free'),
      domainAccounts.length
    );
    const isOrgOwner = domainAccounts.length === 0;
    const unlimitedSeats = hasUnlimitedDomainSeats(rootDomain);

    if (!unlimitedSeats && domainAccounts.length > 0 && domainAccounts.length >= domainPlan.seats) {
      return {
        account: null,
        error: `Your domain (${rootDomain}) already has ${domainAccounts.length} accounts, the ${domainPlan.tier.toUpperCase()} plan limit of ${domainPlan.seats}. The highest plan on a domain sets its shared seat limit. Ask a workspace owner to upgrade, or sign in with an existing account.`,
      };
    }

    const newAccount: UserAccount = {
      id: `usr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      email: normalizedEmail,
      name: fullName,
      companyName,
      companyLogo: companyLogo || undefined,
      planTier: 'free',
      billingCycle: 'monthly',
      currency: normalizedCurrency,
      role: isOrgOwner ? 'owner' : 'client',
      isOwner: isOrgOwner,
      domain: rootDomain,
      createdAt: new Date().toISOString(),
      authenticatedAt: new Date().toISOString(),
    };

    const hashedPassword = await hashPassword(password);
    usersDb.push({ ...newAccount, password: hashedPassword });
    localStorage.setItem(STORAGE_KEY_USERS_DB, JSON.stringify(usersDb));
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(newAccount));
    return { account: newAccount, error: null };
  } catch (err: any) {
    return { account: null, error: err?.message || 'Local storage error' };
  }
}

export async function resendVerificationEmail(email: string): Promise<{ error: string | null }> {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!isSupabaseConfigured || !supabase || !normalizedEmail) {
    return { error: 'Enter your work email address to resend the verification email.' };
  }
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: normalizedEmail,
    options: { emailRedirectTo: getGoogleAuthRedirectUrl() },
  });
  return { error: error?.message || null };
}

async function signInViaServerBridge(params: {
  email: string;
  password: string;
}): Promise<{
  account: UserAccount | null;
  error: string | null;
  emailNotConfirmed?: boolean;
  handled: boolean;
}> {
  try {
    const res = await fetch('/api/auth-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: params.email, password: params.password }),
    });

    const payload = await res.json().catch(() => ({} as any));
    if (!res.ok) {
      return {
        account: null,
        error: payload?.error || 'Invalid email or password.',
        emailNotConfirmed: Boolean(payload?.emailNotConfirmed),
        handled: true,
      };
    }

    if (!payload?.access_token || !payload?.refresh_token || !supabase) {
      return { account: null, error: 'Unable to establish a sign-in session.', handled: true };
    }

    const { data, error } = await supabase.auth.setSession({
      access_token: payload.access_token,
      refresh_token: payload.refresh_token,
    });
    if (error || !data?.user) {
      return { account: null, error: error?.message || 'Unable to establish a sign-in session.', handled: true };
    }

    // Prefer server-resolved account (service role) to avoid client-side RLS issues.
    if (payload?.account && typeof payload.account === 'object' && payload.account.email) {
      const account = payload.account as UserAccount;
      try {
        localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(account));
      } catch {}
      return { account, error: null, handled: true };
    }

    const resolved = await ensureCredentialProfileForAuthUser(supabase, data.user, authFlowDeps);
    if (resolved.error || !resolved.account) {
      await supabase.auth.signOut().catch(() => {});
      return { account: null, error: resolved.error || 'Unable to load your workspace account.', handled: true };
    }

    try {
      localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(resolved.account));
    } catch {}
    return { account: resolved.account, error: null, handled: true };
  } catch {
    // Endpoint unavailable (e.g. plain Vite dev without API proxy) - let caller fall through.
    return { account: null, error: null, handled: false };
  }
}

/**
 * SIGN IN USER via Supabase Auth:
 * Authenticates via supabase.auth.signInWithPassword and resolves the linked Credentials row.
 * Falls back to a server-side legacy bridge for pre-migration Credentials accounts.
 */
export async function signInUser(params: {
  email: string;
  password: string;
}): Promise<{ account: UserAccount | null; error: string | null; emailNotConfirmed?: boolean }> {
  const { email, password } = params;
  const normalizedEmail = email.trim().toLowerCase();

  if (isSupabaseConfigured && supabase) {
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password,
      });

      if (!error && data?.user) {
        const resolved = await ensureCredentialProfileForAuthUser(supabase, data.user, authFlowDeps);
        if (resolved.error || !resolved.account) {
          // Profile resolution can fail due to client-side RLS; try server bridge.
          const bridged = await signInViaServerBridge({ email: normalizedEmail, password });
          if (bridged.handled && bridged.account) {
            return { account: bridged.account, error: null, emailNotConfirmed: bridged.emailNotConfirmed };
          }
          await supabase.auth.signOut().catch(() => {});
          return { account: null, error: bridged.error || resolved.error || 'Unable to load your workspace account.' };
        }

        try {
          localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(resolved.account));
        } catch {}
        return { account: resolved.account, error: null };
      }

      const msg = String(error?.message || '');
      const unconfirmed = msg.toLowerCase().includes('email not confirmed');
      if (unconfirmed) {
        return {
          account: null,
          emailNotConfirmed: true,
          error: 'Please confirm your email address first (check your inbox or resend the link below).',
        };
      }

      // Legacy bridge: handles Credentials-only accounts that predate Supabase Auth.
      const bridged = await signInViaServerBridge({ email: normalizedEmail, password });
      if (bridged.handled) {
        return {
          account: bridged.account,
          error: bridged.error,
          emailNotConfirmed: bridged.emailNotConfirmed,
        };
      }

      return {
        account: null,
        error: msg || 'Invalid email or password.',
      };
    } catch (err: any) {
      // Network/auth client error - try the server bridge once before giving up.
      const bridged = await signInViaServerBridge({ email: normalizedEmail, password });
      if (bridged.handled) {
        return {
          account: bridged.account,
          error: bridged.error,
          emailNotConfirmed: bridged.emailNotConfirmed,
        };
      }
      return { account: null, error: err?.message || 'Failed to authenticate with Supabase Auth.' };
    }
  }

  // --- LOCAL DEV MODE Fallback ---
  try {
    const usersDbRaw = localStorage.getItem(STORAGE_KEY_USERS_DB) || '[]';
    const usersDb = JSON.parse(usersDbRaw);
    const userRecord = usersDb.find((u: any) => u.email.toLowerCase() === normalizedEmail);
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

/**
 * SIGN OUT:
 * Clears Supabase Auth session and localStorage cache.
 */
export async function signOutUser(): Promise<void> {
  if (isSupabaseConfigured && supabase) {
    try {
      await supabase.auth.signOut();
    } catch {
      // Ignore network errors while clearing local session.
    }
  }
  try {
    localStorage.removeItem(STORAGE_KEY_USER);
  } catch {}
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
