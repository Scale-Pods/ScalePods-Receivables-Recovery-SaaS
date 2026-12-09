import React, { useRef, useState } from 'react';
import {
  Building2,
  CalendarClock,
  CalendarDays,
  Check,
  ChevronRight,
  Coins,
  Eye,
  EyeOff,
  Fingerprint,
  Globe2,
  KeyRound,
  Mail,
  MailCheck,
  Pencil,
  RefreshCw,
  Save,
  Sparkles,
  Upload,
  UserRound,
  X,
} from 'lucide-react';
import { STORAGE_KEY_USER, UserAccount } from '../../types/auth';
import { updateUserProfileInSupabase } from '../../lib/supabase';
import { changeAccountPassword } from '../../lib/passwordReset';
import { nextPlanExpiry } from '../../lib/planExpiry';
import { formatPlanName } from '../../lib/planLimits';
import { getCurrencyCode, getCurrencyInfo } from '../../lib/currency';
import { CurrencySelect } from '../../components/CurrencySelect';

interface AccountProfileViewProps {
  user: UserAccount | null;
  onSaved: (account: UserAccount) => void | Promise<void>;
  onToast?: (type: 'success' | 'warning' | 'info', title: string, message?: string) => void;
}

const initialsOf = (value: string) =>
  (value || '?')
    .split(' ')
    .map((word) => word[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

const formatDate = (value?: string) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
};

/**
 * Dedicated account details page. Everything the signed-in user has entered
 * (name, company, logo, email) is visible in one place, with the editable
 * fields persisted back to the authoritative Credentials table.
 */
export const AccountProfileView: React.FC<AccountProfileViewProps> = ({
  user,
  onSaved,
  onToast,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [name, setName] = useState(user?.name || '');
  const [companyName, setCompanyName] = useState(user?.companyName || '');
  const [companyLogo, setCompanyLogo] = useState<string | null>(user?.companyLogo || null);
  const [currency, setCurrency] = useState<string>(getCurrencyCode(user?.currency, 'INR'));
  const [isCurrencyValid, setIsCurrencyValid] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [isSavingPassword, setIsSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');

  if (!user) {
    return (
      <div className="dashboard-card p-8 max-w-2xl text-center space-y-2">
        <UserRound className="w-8 h-8 mx-auto text-zinc-400" />
        <h2 className="text-base font-bold text-zinc-900 dark:text-white">No account details available</h2>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Sign in to view your profile, company and contact information.
        </p>
      </div>
    );
  }

  const startEditing = () => {
    setName(user.name || '');
    setCompanyName(user.companyName || '');
    setCompanyLogo(user.companyLogo || null);
    setCurrency(getCurrencyCode(user.currency, 'INR'));
    setIsCurrencyValid(true);
    setError('');
    setIsEditing(true);
  };

  const handleLogoUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please choose an image file for your company logo.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Company logo must be smaller than 2 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setCompanyLogo(String(reader.result || ''));
      setError('');
    };
    reader.onerror = () => setError('Could not read that image. Please try another file.');
    reader.readAsDataURL(file);
    event.target.value = '';
  };

  const handleSave = async () => {
    if (!name.trim() || !companyName.trim()) {
      setError('Full name and company name are required.');
      return;
    }
    if (!isCurrencyValid) {
      setError('Please enter a valid 3-letter ISO currency code (e.g. NZD, BRL, ZAR).');
      return;
    }
    setIsSaving(true);
    setError('');
    try {
      const result = await updateUserProfileInSupabase(user, {
        name,
        companyName,
        companyLogo,
        currency,
      });
      if (result.error) {
        setError(result.error);
        onToast?.('warning', 'Profile not saved', result.error);
        return;
      }
      await onSaved(result.account);
      setIsEditing(false);
      onToast?.('success', 'Profile updated', 'Your account details have been saved.');
    } catch (err: any) {
      const message = err?.message || 'Unexpected error while saving your profile.';
      setError(message);
      onToast?.('warning', 'Profile not saved', message);
    } finally {
      setIsSaving(false);
    }
  };

  const resetPasswordForm = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShowCurrentPassword(false);
    setShowNewPassword(false);
    setPasswordError('');
    setIsChangingPassword(false);
  };

  const handleChangePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setPasswordError('');

    if (!currentPassword) {
      setPasswordError('Enter your current password.');
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('New passwords do not match.');
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordError('New password must be different from your current password.');
      return;
    }

    setIsSavingPassword(true);
    try {
      const result = await changeAccountPassword({
        email: user.email,
        customer_uid: user.customer_uid || user.uid || user.id,
        currentPassword,
        newPassword,
      });

      if (!result.success) {
        const message = result.message || 'Unable to change password right now.';
        setPasswordError(message);
        onToast?.('warning', 'Password not changed', message);
        return;
      }

      const nextAuthenticatedAt = result.passwordChangedAt || new Date().toISOString();
      const updatedAccount: UserAccount = {
        ...user,
        authenticatedAt: nextAuthenticatedAt,
      };
      try {
        localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updatedAccount));
      } catch {}
      await onSaved(updatedAccount);

      resetPasswordForm();
      onToast?.(
        'success',
        'Password updated',
        'Your new password is saved and older sessions have been signed out.'
      );
    } catch (err: any) {
      const message = err?.message || 'Unexpected error while updating your password.';
      setPasswordError(message);
      onToast?.('warning', 'Password not changed', message);
    } finally {
      setIsSavingPassword(false);
    }
  };

  const isFreePlan = (user.planTier || 'free') === 'free';
  const planExpiry =
    user.planExpiresAt || nextPlanExpiry(user.createdAt, user.billingCycle || 'monthly');
  const isPlanExpired =
    !isFreePlan &&
    !Number.isNaN(new Date(planExpiry).getTime()) &&
    new Date(planExpiry).getTime() < Date.now();

  const activeCurrencyCode = getCurrencyCode(user.currency, 'INR');
  const activeCurrencyInfo = getCurrencyInfo(activeCurrencyCode);

  const details = [
    {
      icon: UserRound,
      label: 'Full Name',
      value: user.name || '—',
    },
    {
      icon: Building2,
      label: 'Company Name',
      value: user.companyName || '—',
    },
    {
      icon: Coins,
      label: 'Default Currency',
      value: activeCurrencyInfo
        ? `${activeCurrencyInfo.symbol} · ${activeCurrencyInfo.label}`
        : activeCurrencyCode,
    },
    {
      icon: Mail,
      label: 'Work Email',
      value: user.email || '—',
    },
    {
      icon: MailCheck,
      label: 'Connected Mailbox',
      value: user.connected_email || 'Not connected',
    },
    {
      icon: Sparkles,
      label: 'Plan Tier',
      value: `${formatPlanName(user.planTier)} · ${user.billingCycle || 'monthly'}`,
    },
    {
      icon: CalendarClock,
      label: 'Plan Expires On',
      value: isFreePlan
        ? 'No expiry · Free plan'
        : `${formatDate(planExpiry)}${isPlanExpired ? ' · expired' : ''}`,
    },
    {
      icon: Globe2,
      label: 'Work Domain',
      value: user.domain || '—',
    },
    {
      icon: Fingerprint,
      label: 'Account ID',
      value: user.customer_uid || user.uid || user.id || '—',
    },
    {
      icon: CalendarDays,
      label: 'Member Since',
      value: formatDate(user.createdAt),
    },
  ];

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Profile header */}
      <div className="dashboard-card p-5 sm:p-6 flex flex-col sm:flex-row items-start sm:items-center gap-4">
        <div className="w-16 h-16 rounded-2xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-sm flex items-center justify-center overflow-hidden shrink-0">
          {companyLogo || user.companyLogo ? (
            <img
              src={companyLogo || user.companyLogo}
              alt={user.companyName || 'Company logo'}
              className="w-full h-full object-contain p-1.5"
            />
          ) : (
            <span className="text-lg font-bold font-mono text-purple-600 dark:text-purple-300">
              {initialsOf(user.companyName)}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-zinc-900 dark:text-white truncate">
              {user.name || 'Your profile'}
            </h1>
            <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-purple-100 dark:bg-purple-500/15 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-500/30">
              {formatPlanName(user.planTier)} Plan
            </span>
          </div>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="flex items-center gap-1.5">
              <Building2 className="w-4 h-4" />
              {user.companyName}
            </span>
            <span className="flex items-center gap-1.5">
              <Mail className="w-4 h-4" />
              {user.email}
            </span>
          </p>
        </div>
        {!isEditing && (
          <button
            type="button"
            onClick={startEditing}
            className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold text-purple-700 dark:text-purple-300 bg-purple-50 dark:bg-purple-500/10 border border-purple-200 dark:border-purple-500/30 hover:bg-purple-100 dark:hover:bg-purple-500/20 transition-colors cursor-pointer shrink-0"
          >
            <Pencil className="w-4 h-4" />
            Edit profile
          </button>
        )}
      </div>

      {/* Editable fields */}
      {isEditing && (
        <div className="dashboard-card p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-bold text-zinc-900 dark:text-white flex items-center gap-2">
              <Pencil className="w-4 h-4 text-purple-500" />
              Edit account details
            </h2>
            <button
              type="button"
              onClick={() => {
                setIsEditing(false);
                setError('');
              }}
              className="p-1 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              title="Cancel editing"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300">Full Name</span>
              <input
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-sm text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500 transition-all"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300">Company Name</span>
              <input
                type="text"
                value={companyName}
                onChange={(event) => setCompanyName(event.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-sm text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500 transition-all"
              />
            </label>
            <div className="space-y-1.5 sm:col-span-2">
              <span className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300">Default Currency</span>
              <div className="sm:max-w-xs">
                <CurrencySelect
                  ariaLabel="Default currency"
                  value={currency}
                  onChange={setCurrency}
                  onValidityChange={(valid) => setIsCurrencyValid(valid)}
                  selectClassName="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-sm text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500 transition-all cursor-pointer"
                  inputClassName="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-sm text-zinc-900 dark:text-white uppercase font-mono focus:outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500 transition-all"
                  optionClassName="bg-white dark:bg-zinc-900 text-zinc-900 dark:text-white"
                  helperClassName="text-zinc-500 dark:text-zinc-400"
                />
              </div>
              {currency !== activeCurrencyCode && isCurrencyValid && (
                <p className="text-[11px] text-purple-600 dark:text-purple-300 font-medium">
                  Existing invoices in other currencies and dashboard totals will convert from {activeCurrencyCode} to {currency} using live exchange rates when you save.
                </p>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300">Company Logo</span>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/svg+xml,image/webp"
              onChange={handleLogoUpload}
              className="hidden"
            />
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold border border-dashed border-zinc-300 dark:border-zinc-600 text-zinc-600 dark:text-zinc-300 hover:border-purple-500 hover:text-purple-600 dark:hover:text-purple-300 transition-colors cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                Upload new logo
              </button>
              {companyLogo && (
                <button
                  type="button"
                  onClick={() => setCompanyLogo(null)}
                  className="text-xs text-zinc-500 dark:text-zinc-400 hover:text-rose-500 cursor-pointer"
                >
                  Remove logo
                </button>
              )}
              <span className="text-[11px] text-zinc-400">PNG, JPG, SVG or WebP · up to 2 MB</span>
            </div>
          </div>

          {error && (
            <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 rounded-lg px-3 py-2">
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold text-white bg-gradient-to-r from-purple-600 to-indigo-600 hover:opacity-95 shadow-md shadow-purple-600/25 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-wait"
            >
              {isSaving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              {isSaving ? 'Saving…' : 'Save changes'}
            </button>
            <button
              type="button"
              onClick={() => {
                setIsEditing(false);
                setError('');
              }}
              className="px-4 py-2 rounded-xl text-sm font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* All account details in one place */}
      <div className="dashboard-card overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-zinc-900 dark:text-white">Account Details</h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Your profile, company and contact information.
            </p>
          </div>
          <span className="hidden sm:flex items-center gap-1 text-[11px] font-mono text-emerald-600 dark:text-emerald-400">
            <Check className="w-3.5 h-3.5" />
            Verified account
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-px bg-zinc-200 dark:bg-zinc-800">
          {details.map(({ icon: Icon, label, value }) => (
            <div
              key={label}
              className="bg-white dark:bg-[#0B0C12] px-5 sm:px-6 py-4 min-w-0"
            >
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                <Icon className="w-3.5 h-3.5 shrink-0" />
                {label}
              </div>
              <div
                className="mt-1.5 text-sm font-medium text-zinc-900 dark:text-zinc-100 break-words font-mono"
                title={String(value)}
              >
                {value}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Security & Password */}
      <div className="dashboard-card p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-zinc-900 dark:text-white flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-purple-500" />
              Security &amp; Password
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Update your sign-in password. Updating it keeps this browser signed in and signs out older sessions.
            </p>
          </div>
          {!isChangingPassword && (
            <button
              type="button"
              onClick={() => {
                setPasswordError('');
                setIsChangingPassword(true);
              }}
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold text-zinc-800 dark:text-zinc-200 bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 hover:border-purple-500/50 hover:text-purple-700 dark:hover:text-purple-300 transition-colors cursor-pointer shrink-0"
            >
              <KeyRound className="w-3.5 h-3.5" />
              Change password
            </button>
          )}
        </div>

        {isChangingPassword && (
          <form onSubmit={handleChangePassword} className="space-y-4 pt-2 border-t border-zinc-200 dark:border-zinc-800">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <label className="block space-y-1.5">
                <span className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                  Current Password
                </span>
                <div className="relative">
                  <input
                    type={showCurrentPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                    placeholder="Enter current password"
                    className="w-full pl-3 pr-9 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-sm text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500 transition-all"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPassword((prev) => !prev)}
                    aria-label={showCurrentPassword ? 'Hide current password' : 'Show current password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                  >
                    {showCurrentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </label>

              <label className="block space-y-1.5">
                <span className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                  New Password
                </span>
                <div className="relative">
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                    placeholder="At least 8 characters"
                    className="w-full pl-3 pr-9 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-sm text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500 transition-all"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((prev) => !prev)}
                    aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                  >
                    {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </label>

              <label className="block space-y-1.5">
                <span className="block text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                  Confirm New Password
                </span>
                <input
                  type={showNewPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder="Re-enter new password"
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-sm text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500 transition-all"
                />
              </label>
            </div>

            {passwordError && (
              <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 rounded-lg px-3 py-2">
                {passwordError}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={isSavingPassword}
                  className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold text-white bg-gradient-to-r from-purple-600 to-indigo-600 hover:opacity-95 shadow-md shadow-purple-600/25 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-wait"
                >
                  {isSavingPassword ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  {isSavingPassword ? 'Updating…' : 'Update password'}
                </button>
                <button
                  type="button"
                  onClick={resetPasswordForm}
                  className="px-4 py-2 rounded-xl text-sm font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
              </div>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Signed up with Google without a password? Sign out and use Forgot Password to set one.
              </span>
            </div>
          </form>
        )}
      </div>

      {/* Supporting note */}
      <div className="dashboard-card px-5 sm:px-6 py-4 flex items-start gap-3">
        <ChevronRight className="w-4 h-4 text-purple-500 mt-0.5 shrink-0 rotate-90" />
        <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
          Your work email is your sign-in identity and is used to scope invoices, recovery
          outreach and team seats, so it cannot be changed here. Your connected mailbox is managed
          from <strong className="font-semibold text-zinc-700 dark:text-zinc-200">Settings → Connected Mailbox</strong>.
          Changes to your name, company name and logo are saved to your account immediately.
        </p>
      </div>
    </div>
  );
};
