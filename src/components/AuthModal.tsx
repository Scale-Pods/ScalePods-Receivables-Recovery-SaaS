import React, { useState, useRef } from 'react';
import { 
  X, 
  Upload, 
  Building2, 
  User, 
  Mail, 
  Lock, 
  Eye, 
  EyeOff, 
  Sparkles, 
  CheckCircle2, 
  Image as ImageIcon,
  Loader2,
  Coins
} from 'lucide-react';
import confetti from 'canvas-confetti';
import { UserAccount, STORAGE_KEY_ROLE } from '../types/auth';
import {
  signUpUser,
  signInUser,
  startGoogleSignIn,
  resendVerificationEmail,
  checkAccountExists,
} from '../lib/supabase';
import { requestPasswordReset } from '../lib/passwordReset';
import { validateWorkEmail, hasUnlimitedDomainSeats } from '../lib/workEmailValidator';
import { validateEmailFormat } from '../lib/contactValidation.mjs';
import { CurrencySelect } from './CurrencySelect';

type AuthMode = 'signup' | 'signin' | 'forgot';

const AUTH_LABEL_CLASS = 'block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1';
const AUTH_INPUT_BASE =
  'w-full py-2 rounded-xl bg-slate-50 dark:bg-zinc-900 border text-xs text-zinc-900 dark:text-white placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none transition-all';
const AUTH_INPUT_DEFAULT = `${AUTH_INPUT_BASE} border-slate-200 dark:border-zinc-800 focus:border-purple-500 focus:ring-1 focus:ring-purple-500`;
const AUTH_ICON_CLASS = 'w-4 h-4 text-zinc-400 dark:text-zinc-500 absolute left-3 top-3 pointer-events-none';

const GoogleIcon: React.FC = () => (
  <svg viewBox="0 0 48 48" className="w-4 h-4" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);

interface AuthModalProps {
  isOpen: boolean;
  initialMode?: AuthMode;
  onClose: () => void;
  onSuccess: (user: UserAccount) => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  initialMode = 'signup',
  onClose,
  onSuccess,
}) => {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [showPassword, setShowPassword] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Form states
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [companyLogo, setCompanyLogo] = useState<string>('');
  const [currency, setCurrency] = useState('INR');
  const [isCurrencyValid, setIsCurrencyValid] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState('');
  const [isResendingVerification, setIsResendingVerification] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleStarting, setIsGoogleStarting] = useState(false);
  // Supabase rate-limits reset emails per address; block repeat clicks so users
  // don't keep hitting `over_email_send_rate_limit`.
  const [resetCooldown, setResetCooldown] = useState(0);

  // Live Work Email Validation feedback (for sign up mode)
  const workEmailFeedback = React.useMemo(() => {
    if (mode !== 'signup' || !email.includes('@')) return null;
    return validateWorkEmail(email);
  }, [mode, email]);

  const emailFormatFeedback = React.useMemo(() => {
    if (mode === 'signup' || !email.includes('@')) return null;
    return validateEmailFormat(email);
  }, [mode, email]);

  // Reset or initialize on open
  React.useEffect(() => {
    setMode(initialMode);
    setCurrency('INR');
    setIsCurrencyValid(true);
    setErrorMsg('');
    setSuccessMsg('');
    setPendingVerificationEmail('');
    setResetCooldown(0);
  }, [initialMode, isOpen]);

  // Countdown after a reset email is sent.
  React.useEffect(() => {
    if (resetCooldown <= 0) return;
    const timer = window.setTimeout(() => setResetCooldown((n) => Math.max(0, n - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resetCooldown]);

  if (!isOpen) return null;

  // Handle Logo Upload via FileReader -> Base64
  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 2 * 1024 * 1024) {
      setErrorMsg('Image size must be under 2MB.');
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      if (typeof event.target?.result === 'string') {
        setCompanyLogo(event.target.result);
        setErrorMsg('');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleRemoveLogo = () => {
    setCompanyLogo('');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleForgotPassword = async () => {
    setErrorMsg('');
    setSuccessMsg('');
    setPendingVerificationEmail('');

    if (resetCooldown > 0) {
      setErrorMsg(`Please wait ${resetCooldown} seconds before requesting another reset link.`);
      return;
    }

    if (!email.trim()) {
      setErrorMsg('Enter the email address for your account.');
      return;
    }

    const emailCheck = validateEmailFormat(email);
    if (!emailCheck.isValid) {
      setErrorMsg(emailCheck.error || 'Enter a valid email address.');
      return;
    }

    setIsSubmitting(true);
    const result = await requestPasswordReset(email.trim());
    setIsSubmitting(false);

    if (!result.success) {
      setErrorMsg(result.message || 'Unable to send the reset link. Please try again.');
      return;
    }

    setSuccessMsg(result.message);
    setResetCooldown(60);
  };

  const handleResendVerification = async () => {
    if (!pendingVerificationEmail) return;
    setErrorMsg('');
    setIsResendingVerification(true);
    const { error } = await resendVerificationEmail(pendingVerificationEmail);
    setIsResendingVerification(false);
    if (error) {
      setErrorMsg(error);
      return;
    }
    setSuccessMsg(`Verification email re-sent to ${pendingVerificationEmail}. Check your inbox.`);
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg('');
    setIsGoogleStarting(true);
    const { error } = await startGoogleSignIn();

    if (error) {
      setErrorMsg(error);
      setIsGoogleStarting(false);
    }
    // On success the browser redirects, so no state cleanup is needed.
  };

  // Submit Handler using Supabase Auth (with bcrypt password encryption)
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');

    if (mode === 'forgot') {
      await handleForgotPassword();
      return;
    }

    if (mode === 'signup') {
      if (!name.trim() || !email.trim() || !password || !companyName.trim()) {
        setErrorMsg('Please fill in all required fields.');
        return;
      }
      // Phase 1: Work Email Validation check
      const emailVal = validateWorkEmail(email);
      if (!emailVal.isValid) {
        setErrorMsg(emailVal.error || "Please sign up using your company's work email address.");
        return;
      }
      if (!companyLogo) {
        setErrorMsg('Please upload your company logo.');
        return;
      }
      if (!isCurrencyValid) {
        setErrorMsg('Please enter a valid 3-letter ISO currency code (e.g. NZD, BRL, ZAR).');
        return;
      }
      if (password.length < 6) {
        setErrorMsg('Password must be at least 6 characters.');
        return;
      }

      setIsSubmitting(true);

      const { account, error, requiresEmailConfirmation } = await signUpUser({
        email: email.trim().toLowerCase(),
        password,
        fullName: name.trim(),
        companyName: companyName.trim(),
        companyLogo: companyLogo || null,
        currency,
      });

      setIsSubmitting(false);

      if (error) {
        setErrorMsg(error);
        return;
      }

      if (requiresEmailConfirmation) {
        const normalized = email.trim().toLowerCase();
        setPendingVerificationEmail(normalized);
        setSuccessMsg(
          `Verification link sent to ${normalized}. Open your email to confirm and activate your account.`
        );
        return;
      }

      if (!account) {
        setErrorMsg('Failed to sign up.');
        return;
      }

      // Persist active role
      try {
        localStorage.setItem(STORAGE_KEY_ROLE, account.role || 'client');
      } catch (e) {
        console.warn('Role storage warning', e);
      }

      // Confetti celebration
      confetti({
        particleCount: 80,
        spread: 70,
        origin: { y: 0.6 }
      });

      onSuccess(account);
      onClose();

    } else {
      // Sign In mode
      if (!email.trim() || !password) {
        setErrorMsg('Please enter both email and password.');
        return;
      }

      const emailCheck = validateEmailFormat(email);
      if (!emailCheck.isValid) {
        setErrorMsg(emailCheck.error || 'Enter a valid email address.');
        return;
      }

      setIsSubmitting(true);

      const { account, error, emailNotConfirmed } = await signInUser({
        email: email.trim().toLowerCase(),
        password,
      });

      setIsSubmitting(false);

      if (error || !account) {
        if (emailNotConfirmed) {
          setPendingVerificationEmail(email.trim().toLowerCase());
          setErrorMsg(error || 'Please confirm your email address first.');
          return;
        }

        // A brand-new user typing credentials into "Log In" should not hit a
        // dead end: if the email has no account, move them into account creation
        // with email/password prefilled and ask for the remaining signup fields.
        const msg = String(error || '').toLowerCase();
        const looksUnknown =
          msg.includes('invalid email or password') ||
          msg.includes('invalid login credentials') ||
          msg.includes('no account found') ||
          msg.includes('no account exists');
        if (looksUnknown) {
          const exists = await checkAccountExists(email.trim().toLowerCase());
          if (exists === false) {
            setMode('signup');
            setErrorMsg('');
            setSuccessMsg(
              `No account found for ${email.trim().toLowerCase()}. Add your details below to create one.`
            );
            return;
          }
        }

        setErrorMsg(error || 'Invalid email or password.');
        return;
      }

      onSuccess(account);
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto bg-slate-900/50 dark:bg-black/85 backdrop-blur-md animate-in fade-in duration-200">
      <div 
        className="w-full max-w-md my-auto max-h-[92vh] overflow-y-auto overflow-x-hidden rounded-2xl border border-slate-200 dark:border-purple-500/30 p-6 sm:p-7 text-zinc-900 dark:text-white shadow-2xl relative bg-white dark:bg-[#0C0D18]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Decorative Neon Accent */}
        <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-purple-500 via-indigo-500 to-purple-600" />

        {/* Close Button */}
        <button
          onClick={onClose}
          className="absolute top-4 right-4 p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800/60 transition-colors cursor-pointer"
          aria-label="Close auth modal"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Modal Header */}
        <div className="mb-5">
          <div className="flex items-center gap-2 mb-2">
            <img
              src="/scalepods-logo-dark.png"
              alt="ScalePods"
              className="h-5 w-auto object-contain dark:hidden"
            />
            <img
              src="/scalepods-logo-white.png"
              alt="ScalePods"
              className="h-5 w-auto object-contain hidden dark:block"
            />
          </div>
          <h2 className="text-xl font-bold text-zinc-900 dark:text-white tracking-tight">
            {mode === 'signup' ? 'Create Account' : mode === 'forgot' ? 'Reset Password' : 'Log In'}
          </h2>
          {mode === 'forgot' && (
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Enter your account email and we'll send you a secure link to create a new password.
            </p>
          )}
        </div>

        {/* Tab Switcher: Create Account vs Log In */}
        {mode !== 'forgot' && (
          <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-100 dark:bg-zinc-900/80 border border-slate-200 dark:border-zinc-800 mb-5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => { setMode('signup'); setErrorMsg(''); setSuccessMsg(''); }}
              className={`py-2 rounded-lg transition-all cursor-pointer ${
                mode === 'signup'
                  ? 'bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow-md shadow-purple-600/30'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white'
              }`}
            >
              Create Account
            </button>
            <button
              type="button"
              onClick={() => { setMode('signin'); setErrorMsg(''); setSuccessMsg(''); }}
              className={`py-2 rounded-lg transition-all cursor-pointer ${
                mode === 'signin'
                  ? 'bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow-md shadow-purple-600/30'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white'
              }`}
            >
              Log In
            </button>
          </div>
        )}

        {/* Error Notification */}
        {errorMsg && (
          <div className="mb-4 p-2.5 rounded-lg bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-rose-500 dark:bg-rose-400 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Success Notification */}
        {successMsg && (
          <div className="mb-4 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
            {mode === 'forgot' && (
              <p className="mt-1.5 pl-6 text-[11px] leading-relaxed text-emerald-700/85 dark:text-emerald-200/80">
                Didn&apos;t see it? Check your Spam or Junk folder, or wait 60 seconds to send another link.
              </p>
            )}
            {pendingVerificationEmail && (
              <button
                type="button"
                onClick={handleResendVerification}
                disabled={isResendingVerification}
                className="mt-2 ml-6 text-[11px] font-semibold text-purple-600 hover:text-purple-700 dark:text-purple-300 dark:hover:text-purple-200 underline underline-offset-2 cursor-pointer disabled:opacity-60"
              >
                {isResendingVerification ? 'Resending...' : 'Resend verification email'}
              </button>
            )}
          </div>
        )}

        {errorMsg && pendingVerificationEmail && !successMsg && (
          <div className="mb-4 flex justify-end">
            <button
              type="button"
              onClick={handleResendVerification}
              disabled={isResendingVerification}
              className="text-xs font-semibold text-purple-600 hover:text-purple-700 dark:text-purple-300 underline underline-offset-2 cursor-pointer disabled:opacity-60"
            >
              {isResendingVerification ? 'Resending verification email...' : 'Resend verification email'}
            </button>
          </div>
        )}

        {/* Form Container */}
        <form onSubmit={handleSubmit} className="space-y-4">
          
          {mode === 'signup' && (
            <>
              {/* Full Name */}
              <div>
                <label className={AUTH_LABEL_CLASS}>
                  Full Name <span className="text-purple-600 dark:text-purple-400">*</span>
                </label>
                <div className="relative">
                  <User className={AUTH_ICON_CLASS} />
                  <input
                    type="text"
                    required
                    placeholder="Marcus Sterling"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className={`pl-9 pr-3 ${AUTH_INPUT_DEFAULT}`}
                  />
                </div>
              </div>

              {/* Company Name */}
              <div>
                <label className={AUTH_LABEL_CLASS}>
                  Company Name <span className="text-purple-600 dark:text-purple-400">*</span>
                </label>
                <div className="relative">
                  <Building2 className={AUTH_ICON_CLASS} />
                  <input
                    type="text"
                    required
                    placeholder="Sterling Global Logistics"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    className={`pl-9 pr-3 ${AUTH_INPUT_DEFAULT}`}
                  />
                </div>
              </div>

              {/* Default Currency */}
              <div>
                <label className={AUTH_LABEL_CLASS}>
                  Currency <span className="text-purple-600 dark:text-purple-400">*</span>
                </label>
                <div className="relative">
                  <Coins className="w-4 h-4 text-zinc-400 dark:text-zinc-500 absolute left-3 top-2.5 pointer-events-none z-10" />
                  <CurrencySelect
                    ariaLabel="Account currency"
                    value={currency}
                    onChange={setCurrency}
                    onValidityChange={(valid) => setIsCurrencyValid(valid)}
                    selectClassName={`pl-9 pr-3 cursor-pointer ${AUTH_INPUT_DEFAULT}`}
                    inputClassName={`px-3 uppercase font-mono ${AUTH_INPUT_DEFAULT}`}
                    optionClassName="bg-white text-zinc-900 dark:bg-zinc-900 dark:text-white"
                    helperClassName="text-zinc-500 dark:text-zinc-400"
                  />
                </div>
              </div>

              {/* Company Logo Upload with Live Preview */}
              <div>
                <label className={AUTH_LABEL_CLASS}>
                  Company Logo <span className="text-purple-600 dark:text-purple-400">*</span>
                </label>
                
                <input
                  type="file"
                  ref={fileInputRef}
                  accept="image/png,image/jpeg,image/svg+xml,image/webp"
                  onChange={handleLogoUpload}
                  className="hidden"
                />

                {companyLogo ? (
                  <div className="flex items-center justify-between p-2 rounded-xl bg-slate-50 dark:bg-zinc-900/80 border border-purple-200 dark:border-purple-500/30">
                    <div className="flex items-center gap-2.5">
                      <img 
                        src={companyLogo} 
                        alt="Company Logo Preview" 
                        className="w-9 h-9 rounded-lg object-contain bg-white dark:bg-black/40 border border-slate-200 dark:border-zinc-700 p-0.5"
                      />
                      <div className="text-[11px] font-mono text-zinc-700 dark:text-zinc-300">
                        <span>Logo attached</span>
                        <span className="block text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold">✓ Ready to display</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleRemoveLogo}
                      className="text-xs text-zinc-500 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400 px-2 py-1 transition-colors cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full py-2.5 px-3 rounded-xl border border-dashed border-slate-300 dark:border-zinc-700 hover:border-purple-500/60 bg-slate-50/80 dark:bg-zinc-900/40 text-xs text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white flex items-center justify-center gap-2 transition-all cursor-pointer group"
                  >
                    <Upload className="w-4 h-4 text-zinc-400 dark:text-zinc-500 group-hover:text-purple-500 dark:group-hover:text-purple-400 transition-colors" />
                    <span>Click to upload logo (PNG, JPG, SVG)</span>
                  </button>
                )}
              </div>
            </>
          )}

          {/* Work Email */}
          <div>
            <label className={AUTH_LABEL_CLASS}>
              {mode === 'forgot' ? 'Account Email' : 'Work Email'} <span className="text-purple-600 dark:text-purple-400">*</span>
            </label>
            <div className="relative">
              <Mail className={AUTH_ICON_CLASS} />
              <input
                type="email"
                required
                placeholder="marcus@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={`pl-9 pr-3 ${AUTH_INPUT_BASE} ${
                  mode === 'signup' && email.includes('@') && workEmailFeedback && !workEmailFeedback.isValid
                    ? 'border-rose-500/80 focus:border-rose-500 focus:ring-1 focus:ring-rose-500'
                    : mode === 'signup' && email.includes('@') && workEmailFeedback?.isValid
                    ? 'border-emerald-500/80 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500'
                    : mode !== 'signup' && email.includes('@') && emailFormatFeedback && !emailFormatFeedback.isValid
                    ? 'border-rose-500/80 focus:border-rose-500 focus:ring-1 focus:ring-rose-500'
                    : 'border-slate-200 dark:border-zinc-800 focus:border-purple-500 focus:ring-1 focus:ring-purple-500'
                }`}
              />
            </div>
            {mode !== 'signup' && email.includes('@') && emailFormatFeedback && !emailFormatFeedback.isValid && (
              <p className="mt-1.5 text-[11px] text-rose-600 dark:text-rose-400 font-medium leading-tight">
                {emailFormatFeedback.error}
              </p>
            )}
            {mode === 'signup' && email.includes('@') && workEmailFeedback && (
              <div className="mt-1.5 transition-all">
                {!workEmailFeedback.isValid ? (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400 flex items-start gap-1 font-medium leading-tight">
                    <span className="shrink-0">⚠️</span>
                    <span>{workEmailFeedback.error}</span>
                  </p>
                ) : (
                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 font-medium">
                    <span>✓</span>
                    <span>Corporate domain: @{workEmailFeedback.domain}</span>
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Password */}
          {mode !== 'forgot' && (
            <div>
              <label className={AUTH_LABEL_CLASS}>
                Password <span className="text-purple-600 dark:text-purple-400">*</span>
              </label>
              <div className="relative">
                <Lock className={AUTH_ICON_CLASS} />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  placeholder="••••••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={`pl-9 pr-10 ${AUTH_INPUT_DEFAULT}`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-2.5 text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-300 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {mode === 'signin' && (
                <div className="mt-1.5 text-right">
                  <button
                    type="button"
                    onClick={() => { setMode('forgot'); setErrorMsg(''); setSuccessMsg(''); }}
                    className="text-[11px] text-purple-600 hover:text-purple-700 dark:text-purple-400 dark:hover:text-purple-300 font-semibold cursor-pointer underline underline-offset-2"
                  >
                    Forgot password?
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Domain seat reminder badge */}
          {mode === 'signup' && (
            <div className="p-2.5 rounded-xl bg-purple-50 dark:bg-purple-950/20 border border-purple-200 dark:border-purple-500/20 flex flex-col gap-1 text-[11px] font-mono">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-zinc-700 dark:text-zinc-300">
                  <Sparkles className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400 shrink-0" />
                  <span>New domains start on the <strong className="text-zinc-900 dark:text-white">Free Tier</strong></span>
                </div>
                <span className="text-emerald-600 dark:text-emerald-400 font-bold">₹0 / month</span>
              </div>
              <span className="text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                {workEmailFeedback && hasUnlimitedDomainSeats(workEmailFeedback.rootDomain)
                  ? 'Test workspace: this domain has unlimited team seats.'
                  : 'Each person keeps their own plan. Shared domain seats use the highest plan: Free/Basic 3 · Growth 5 · Enterprise 10.'}
              </span>
            </div>
          )}

          {/* Submit Button */}
          <button
            type="submit"
            disabled={isSubmitting || (mode === 'forgot' && resetCooldown > 0)}
            className="w-full py-3 rounded-xl font-bold text-sm text-white bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 shadow-lg shadow-purple-600/30 transition-all cursor-pointer flex items-center justify-center gap-2 mt-2 disabled:opacity-60"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-white" />
                <span>
                  {mode === 'forgot'
                    ? 'Sending Link...'
                    : mode === 'signup'
                    ? 'Creating Account...'
                    : 'Logging In...'}
                </span>
              </>
            ) : (
              <span>
                {mode === 'forgot'
                  ? resetCooldown > 0
                    ? `Resend available in ${resetCooldown}s`
                    : 'Send Reset Link'
                  : mode === 'signup'
                  ? 'Create Account'
                  : 'Log In'}
              </span>
            )}
          </button>

          {/* Quick Switch Link between Create Account, Log In & Forgot Password */}
          <div className="pt-2 text-center text-xs text-zinc-500 dark:text-zinc-400">
            {mode === 'forgot' ? (
              <span>
                Remembered your password?{' '}
                <button
                  type="button"
                  onClick={() => { setMode('signin'); setErrorMsg(''); setSuccessMsg(''); }}
                  className="text-purple-600 hover:text-purple-700 dark:text-purple-400 dark:hover:text-purple-300 font-semibold cursor-pointer underline underline-offset-2 ml-1"
                >
                  Back to Log In
                </button>
              </span>
            ) : mode === 'signup' ? (
              <span>
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => { setMode('signin'); setErrorMsg(''); setSuccessMsg(''); }}
                  className="text-purple-600 hover:text-purple-700 dark:text-purple-400 dark:hover:text-purple-300 font-semibold cursor-pointer underline underline-offset-2 ml-1"
                >
                  Log In
                </button>
              </span>
            ) : (
              <span>
                Don't have an account?{' '}
                <button
                  type="button"
                  onClick={() => { setMode('signup'); setErrorMsg(''); setSuccessMsg(''); }}
                  className="text-purple-600 hover:text-purple-700 dark:text-purple-400 dark:hover:text-purple-300 font-semibold cursor-pointer underline underline-offset-2 ml-1"
                >
                  Create Account
                </button>
              </span>
            )}
          </div>

        </form>

        {/* Google sign-in/up shares the same Credentials account model. */}
        {mode !== 'forgot' && (
          <>
            <div className="my-4 flex items-center gap-3 text-[10px] uppercase tracking-widest text-zinc-400 dark:text-zinc-600">
              <span className="h-px flex-1 bg-slate-200 dark:bg-zinc-800" />
              <span>or continue with</span>
              <span className="h-px flex-1 bg-slate-200 dark:bg-zinc-800" />
            </div>
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={isGoogleStarting}
              className="w-full py-2.5 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900/70 text-xs font-semibold text-zinc-800 dark:text-white hover:border-purple-500/60 hover:bg-slate-50 dark:hover:bg-zinc-900 shadow-xs transition-all cursor-pointer flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {isGoogleStarting ? (
                <Loader2 className="w-4 h-4 animate-spin text-purple-600 dark:text-purple-400" />
              ) : (
                <GoogleIcon />
              )}
              {mode === 'signup' ? 'Sign up with Google' : 'Sign in with Google'}
            </button>
          </>
        )}

      </div>
    </div>
  );
};
