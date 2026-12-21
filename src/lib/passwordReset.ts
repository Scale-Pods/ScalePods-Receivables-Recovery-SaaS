import { supabase, isSupabaseConfigured, signOutUser } from './supabase';

export interface PasswordResetResponse {
  success: boolean;
  message: string;
}

export async function requestPasswordReset(email: string): Promise<PasswordResetResponse> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) {
    return { success: false, message: 'Enter the email address for your account.' };
  }

  if (!isSupabaseConfigured || !supabase) {
    return { success: false, message: 'Password reset is not available right now.' };
  }

  try {
    // Verify the account exists in Credentials AND in Supabase Auth (confirmed).
    // `resetPasswordForEmail` resolves successfully even for unknown emails, so
    // without this check the form always claims mail was sent when none was.
    try {
      const checkRes = await fetch('/api/auth-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'check_reset_email', email: cleanEmail }),
      });
      if (checkRes.ok) {
        const checkPayload = await checkRes.json().catch(() => ({} as any));
        if (!checkPayload?.exists) {
          return {
            success: false,
            message: 'No verified account exists with this email address.',
          };
        }
      } else {
        const checkPayload = await checkRes.json().catch(() => ({} as any));
        if (checkRes.status === 404) {
          return {
            success: false,
            message: checkPayload?.error || 'No verified account exists with this email address.',
          };
        }
      }
      // Network errors fall through in offline dev; deployment errors surface a
      // generic failure only when resetPasswordForEmail itself fails.
    } catch {
      // Only fall through if API endpoint itself is unreachable in offline dev.
    }

    const redirectTo =
      typeof window !== 'undefined' ? `${window.location.origin}/reset-password` : undefined;
    const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
      ...(redirectTo ? { redirectTo } : {}),
    });

    if (error) {
      const code = String((error as any)?.code || '');
      const status = Number((error as any)?.status || 0);
      const rawMessage = String(error.message || '');
      const message = rawMessage.toLowerCase();

      // Supabase rate-limits recovery emails per address. Surface this clearly
      // instead of silently failing (the browser console stays clean because
      // supabase-js returns this as a result, not a thrown error).
      console.warn('[PasswordReset] resetPasswordForEmail failed:', { code, status, message: rawMessage });

      if (
        code === 'over_email_send_rate_limit' ||
        status === 429 ||
        message.includes('rate limit') ||
        message.includes('only request this after')
      ) {
        const seconds = Number(message.match(/after\s+(\d+)\s+second/i)?.[1] || 60);
        return {
          success: false,
          message: `Too many reset requests. Please wait about ${seconds} seconds, then try again. Also check your spam folder.`,
        };
      }
      if (message.includes('not found') || message.includes('no user')) {
        return {
          success: false,
          message: 'No verified account exists with this email address.',
        };
      }
      return {
        success: false,
        message: rawMessage || 'Unable to send the reset link right now. Please try again.',
      };
    }

    return {
      success: true,
      message: `Password reset link sent to ${cleanEmail}. Please check your inbox and spam folder.`,
    };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Unable to reach the account service. Please check your connection.',
    };
  }
}

/**
 * Ensures the browser has a valid Supabase Auth recovery session when landing on
 * /reset-password (supporting PKCE ?code=..., ?token_hash=&type=recovery, or #access_token=...).
 */
export async function prepareRecoverySession(): Promise<{ ready: boolean; error?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ready: false, error: 'The account service is not available right now.' };
  }

  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const code = String(params.get('code') || '').trim();
    const tokenHash = String(params.get('token_hash') || '').trim();
    const type = String(params.get('type') || '').trim();
    const urlError = params.get('error_description') || params.get('error');

    if (urlError) {
      return { ready: false, error: urlError };
    }

    if (code) {
      const { error } = await supabase.auth.exchangeCodeForSession(code).catch((e: any) => ({
        error: e,
      }));
      if (error) {
        // detectSessionInUrl may have already exchanged this PKCE code.
        const existing = await supabase.auth.getSession().catch(() => null);
        if (!existing?.data?.session?.user) {
          return {
            ready: false,
            error: error.message || 'Recovery link is invalid or has expired.',
          };
        }
      }
    } else if (tokenHash && type === 'recovery') {
      const { error } = await supabase.auth
        .verifyOtp({ token_hash: tokenHash, type: 'recovery' })
        .catch((e: any) => ({ error: e }));
      if (error) {
        // detectSessionInUrl may have already verified this token.
        const existing = await supabase.auth.getSession().catch(() => null);
        if (!existing?.data?.session?.user) {
          return {
            ready: false,
            error: error.message || 'Recovery link is invalid or has expired.',
          };
        }
      }
    }
  }

  // `getUser()` re-validates against Supabase Auth; `getSession()` alone can
  // return a stale session left over from a different tab.
  const { data, error } = await supabase.auth.getUser();
  if (error || !data?.user) {
    const fallback = await supabase.auth.getSession().catch(() => null);
    if (!fallback?.data?.session?.user) {
      return {
        ready: false,
        error:
          error?.message || 'Recovery session expired or missing. Please request a new reset link.',
      };
    }
  }

  return { ready: true };
}

export async function confirmPasswordReset(password: string): Promise<PasswordResetResponse> {
  if (!isSupabaseConfigured || !supabase) {
    return { success: false, message: 'The account service is not available right now.' };
  }
  if (!password || password.length < 8) {
    return { success: false, message: 'Password must be at least 8 characters.' };
  }

  try {
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      return {
        success: false,
        message: error.message || 'Unable to update your password. Request a fresh reset link.',
      };
    }

    // Mark the password change in Credentials so other tabs/devices are forced to
    // re-authenticate. Uses the server (service role) to bypass browser RLS.
    try {
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token;
      if (token) {
        await fetch('/api/auth-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'finalize_password_reset', access_token: token }),
        }).catch(() => {});
      }
    } catch {
      // Non-fatal: the password itself has already been updated in Supabase Auth.
    }

    // Clear active session so the user signs in cleanly with their new password.
    await signOutUser();
    return {
      success: true,
      message: 'Your password has been updated. Please log in with your new password.',
    };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Unable to reset your password right now.',
    };
  }
}

export async function changeAccountPassword(params: {
  email: string;
  customer_uid?: string;
  currentPassword: string;
  newPassword: string;
}): Promise<PasswordResetResponse> {
  if (!isSupabaseConfigured || !supabase) {
    return { success: false, message: 'The account service is not available right now.' };
  }

  const cleanEmail = String(params.email || '').trim().toLowerCase();
  if (!cleanEmail || !params.currentPassword || params.newPassword.length < 8) {
    return { success: false, message: 'Enter your current password and an 8+ character new password.' };
  }

  try {
    const { error: verifyError } = await supabase.auth.signInWithPassword({
      email: cleanEmail,
      password: params.currentPassword,
    });
    if (verifyError) {
      return { success: false, message: 'Current password is incorrect.' };
    }

    const { error: updateError } = await supabase.auth.updateUser({
      password: params.newPassword,
    });
    if (updateError) {
      return {
        success: false,
        message: updateError.message || 'Unable to update password right now.',
      };
    }

    // Stamp the change so other sessions are invalidated on next sync.
    try {
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token;
      if (token) {
        await fetch('/api/auth-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'finalize_password_reset', access_token: token }),
        }).catch(() => {});
      }
    } catch {
      // Non-fatal.
    }

    return {
      success: true,
      message: 'Your password has been updated.',
    };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Unable to reach the account service. Please check your connection.',
    };
  }
}
