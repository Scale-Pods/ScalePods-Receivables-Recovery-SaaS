import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, Loader2 } from 'lucide-react';
import { completeGoogleSignIn } from '../lib/supabase';
import { UserAccount } from '../types/auth';

interface GoogleAuthCallbackHandlerProps {
  onComplete: (account: UserAccount) => void;
  onCancel: () => void;
}

export const GoogleAuthCallbackHandler: React.FC<GoogleAuthCallbackHandlerProps> = ({
  onComplete,
  onCancel,
}) => {
  const [status, setStatus] = useState<'processing' | 'success' | 'error'>('processing');
  const [message, setMessage] = useState('Verifying your authentication...');
  const [account, setAccount] = useState<UserAccount | null>(null);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  useEffect(() => {
    let isMounted = true;

    async function finishSignIn() {
      const searchParams = new URLSearchParams(window.location.search);
      const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      const providerError =
        searchParams.get('error_description') ||
        hashParams.get('error_description') ||
        searchParams.get('error') ||
        hashParams.get('error');

      if (providerError) {
        if (isMounted) {
          setStatus('error');
          setMessage(providerError === 'access_denied' ? 'Google sign-in was cancelled.' : providerError);
        }
        return;
      }

      const result = await completeGoogleSignIn();
      if (!isMounted) return;

      if (result.error || !result.account) {
        const raw = result.error || 'Unable to sign in with Google.';
        const isPkceVerifierMissing = raw.toLowerCase().includes('pkce code verifier not found');
        setStatus('error');
        setMessage(
          isPkceVerifierMissing
            ? 'Sign-in could not be completed because the browser session that started Google sign-in was not found. Please start Google sign-in again from this same page (don’t open the callback link in a different browser/device, and make sure the Supabase redirect URL matches this site’s URL).'
            : raw
        );
        return;
      }

      setAccount(result.account);
      setStatus('success');
    }

    void finishSignIn();
    return () => {
      isMounted = false;
    };
  }, []);

  return (
    <div className="min-h-screen bg-[#07080D] text-white flex items-center justify-center p-4 font-sans">
      <div className="w-full max-w-md rounded-2xl border border-purple-500/30 bg-[#0C0D18] p-8 text-center shadow-2xl">
        <img
          src="/scalepods-logo-white.png"
          alt="ScalePods"
          className="h-6 w-auto object-contain mx-auto mb-8"
        />

        {status === 'processing' && (
          <>
            <Loader2 className="w-10 h-10 mx-auto text-purple-400 animate-spin" />
            <h1 className="mt-5 text-lg font-bold">Signing you in</h1>
            <p className="mt-2 text-xs text-zinc-400">{message}</p>
          </>
        )}

        {status === 'success' && (
          <>
            <CheckCircle2 className="w-11 h-11 mx-auto text-emerald-400" />
            <h1 className="mt-5 text-lg font-bold">Sign-in verified</h1>
            <p className="mt-2 text-sm text-zinc-400">
              {account?.email || 'Your account'} is ready. Continue to your dashboard.
            </p>
            <button
              type="button"
              onClick={() => account && onCompleteRef.current(account)}
              className="mt-6 w-full py-3 rounded-xl font-bold text-sm text-white bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 shadow-lg shadow-purple-600/30 transition-all cursor-pointer flex items-center justify-center gap-2"
            >
              Continue to Dashboard <ArrowRight className="w-4 h-4" />
            </button>
          </>
        )}

        {status === 'error' && (
          <>
            <AlertTriangle className="w-11 h-11 mx-auto text-rose-400" />
            <h1 className="mt-5 text-lg font-bold">Authentication failed</h1>
            <p className="mt-2 text-sm text-zinc-400 break-words">{message}</p>
            <button
              type="button"
              onClick={onCancel}
              className="mt-6 w-full py-3 rounded-xl font-bold text-sm text-white bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 transition-all cursor-pointer"
            >
              Back to Home
            </button>
          </>
        )}
      </div>
    </div>
  );
};
