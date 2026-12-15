import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, Eye, EyeOff, Loader2, Lock } from 'lucide-react';
import { confirmPasswordReset, prepareRecoverySession } from '../lib/passwordReset';

const PASSWORD_MIN_LENGTH = 8;

interface ResetPasswordPageProps {
  onDone: () => void;
}

export const ResetPasswordPage: React.FC<ResetPasswordPageProps> = ({ onDone }) => {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [isCheckingLink, setIsCheckingLink] = useState(true);
  const [isRecoveryReady, setIsRecoveryReady] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const result = await prepareRecoverySession();
      if (!active) return;
      if (window.location.search || window.location.hash) {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
      setIsRecoveryReady(result.ready);
      if (!result.ready) {
        setErrorMsg(
          result.error || 'This reset link is invalid or has expired. Request a new one from the login page.'
        );
      }
      setIsCheckingLink(false);
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setErrorMsg('');

    if (!isRecoveryReady) {
      setErrorMsg('This reset link is invalid or has expired. Request a new one from the login page.');
      return;
    }
    if (password.length < PASSWORD_MIN_LENGTH) {
      setErrorMsg(`Password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    const result = await confirmPasswordReset(password);
    setIsSubmitting(false);

    if (!result.success) {
      setErrorMsg(result.message || 'Unable to reset your password. Please try again.');
      return;
    }

    setSuccessMsg(result.message || 'Password updated. You can now log in.');
  };

  return (
    <div className="min-h-screen bg-[#F8F9FD] dark:bg-[#07080D] text-zinc-900 dark:text-white flex items-center justify-center p-4 font-sans">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-purple-500/30 bg-white dark:bg-[#0C0D18] p-7 shadow-2xl">
        <img
          src="/scalepods-logo-dark.png"
          alt="ScalePods"
          className="h-5 w-auto object-contain mb-6 dark:hidden"
        />
        <img
          src="/scalepods-logo-white.png"
          alt="ScalePods"
          className="h-5 w-auto object-contain mb-6 hidden dark:block"
        />

        {isCheckingLink ? (
          <div className="py-6 text-center">
            <Loader2 className="w-8 h-8 mx-auto text-purple-500 animate-spin" />
            <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
              Verifying your password reset link...
            </p>
          </div>
        ) : successMsg ? (
          <>
            <CheckCircle2 className="w-11 h-11 text-emerald-500 dark:text-emerald-400" />
            <h1 className="mt-5 text-xl font-bold text-zinc-900 dark:text-white">Password updated</h1>
            <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">{successMsg}</p>
            <button
              type="button"
              onClick={onDone}
              className="mt-6 w-full py-3 rounded-xl font-bold text-sm text-white bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 shadow-lg shadow-purple-600/30 transition-all cursor-pointer flex items-center justify-center gap-2"
            >
              Go to Log In <ArrowRight className="w-4 h-4" />
            </button>
          </>
        ) : (
          <>
            <h1 className="text-xl font-bold text-zinc-900 dark:text-white">Create a new password</h1>
            <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
              Choose a password of at least 8 characters for your ScalePods account.
            </p>

            {errorMsg && (
              <div className="mt-5 p-2.5 rounded-lg bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">New Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-zinc-400 dark:text-zinc-500 absolute left-3 top-3 pointer-events-none" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={PASSWORD_MIN_LENGTH}
                    placeholder="••••••••••••"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    className="w-full pl-9 pr-10 py-2 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-xs text-zinc-900 dark:text-white placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500 transition-all"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-3 top-2.5 text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-300 cursor-pointer"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">Confirm Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-zinc-400 dark:text-zinc-500 absolute left-3 top-3 pointer-events-none" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    placeholder="••••••••••••"
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-xs text-zinc-900 dark:text-white placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500 transition-all"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-3 rounded-xl font-bold text-sm text-white bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 shadow-lg shadow-purple-600/30 transition-all cursor-pointer flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Updating Password...</span>
                  </>
                ) : (
                  'Update Password'
                )}
              </button>
            </form>

            <button
              type="button"
              onClick={onDone}
              className="mt-4 w-full text-center text-xs text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white cursor-pointer"
            >
              Back to Log In
            </button>
          </>
        )}
      </div>
    </div>
  );
};
