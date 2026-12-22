import React, { useEffect, useRef, useState } from 'react';
import { Sparkles, LogOut, UserRound, Building2, Mail, ChevronDown, ArrowUpRight, Menu } from 'lucide-react';
import { PlanTier, BusinessEntity } from '../types/dashboard';
import { ActiveTab } from './Sidebar';
import { formatPlanName } from '../../lib/planLimits';
import { UserAccount } from '../../types/auth';

interface TopNavbarProps {
  activeTab: ActiveTab;
  planTier?: PlanTier;
  setPlanTier?: (tier: PlanTier) => void;
  selectedEntity?: BusinessEntity;
  setSelectedEntity?: (entity: BusinessEntity) => void;
  entities?: BusinessEntity[];
  pendingActionsCount?: number;
  currentUser?: UserAccount | null;
  onOpenPlanSettings?: () => void;
  onSwitchToLanding?: () => void;
  onSignOut?: () => void;
  onOpenUpgrade?: () => void;
  onOpenAccount?: () => void;
  onOpenMobileMenu?: () => void;
}

export const TopNavbar: React.FC<TopNavbarProps> = ({
  onOpenUpgrade,
  onOpenPlanSettings,
  onSignOut,
  onOpenAccount,
  onOpenMobileMenu,
  currentUser,
}) => {
  const [isAccountMenuOpen, setIsAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement>(null);

  // Close the account card on outside click or Escape.
  useEffect(() => {
    if (!isAccountMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(event.target as Node)) {
        setIsAccountMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsAccountMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isAccountMenuOpen]);

  const handleUpgradeClick = () => {
    if (onOpenUpgrade) {
      onOpenUpgrade();
    } else if (onOpenPlanSettings) {
      onOpenPlanSettings();
    }
  };

  return (
    <header className="sticky top-2.5 sm:top-3 z-40 mx-3 mt-2.5 sm:mx-6 sm:mt-3 h-[58px] sm:h-[62px] shrink-0 box-border rounded-full border border-white/80 bg-[linear-gradient(145deg,#fbfbff_0%,#f1f3fa_100%)] px-3 sm:px-6 flex items-center justify-between gap-2 shadow-[10px_10px_22px_rgba(166,171,189,0.22),-10px_-10px_22px_rgba(255,255,255,0.9),inset_2px_2px_4px_rgba(255,255,255,0.85)] dark:border-white/10 dark:bg-[linear-gradient(160deg,rgba(24,26,40,0.55)_0%,rgba(12,14,24,0.38)_100%)] dark:backdrop-blur-xl dark:backdrop-saturate-150 dark:shadow-[0_18px_40px_-26px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.12)]">
      {/* Mobile Sidebar Trigger */}
      {onOpenMobileMenu && (
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="md:hidden inline-flex items-center justify-center p-2 rounded-full text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer shrink-0"
        >
          <Menu className="w-5 h-5" />
        </button>
      )}

      {/* Right Controls: Upgrade, then My Account in the old Sign Out slot */}
      <div className="ml-auto flex items-center gap-1.5 sm:gap-3 min-w-0">
        <button
          onClick={handleUpgradeClick}
          className="flex items-center gap-1.5 px-3 py-1.5 sm:px-4 sm:py-2 rounded-full text-xs sm:text-sm font-semibold text-white bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 shadow-md shadow-purple-600/35 hover:shadow-purple-600/50 transition-all cursor-pointer shrink-0"
          title="Upgrade Plan Tier"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>Upgrade</span>
        </button>

        {currentUser && (
          <div className="relative" ref={accountMenuRef}>
            <button
              type="button"
              onClick={() => setIsAccountMenuOpen((open) => !open)}
              title="My Account"
              aria-label="My Account"
              aria-expanded={isAccountMenuOpen}
              className={`group flex items-center gap-1.5 sm:gap-2 rounded-full px-2 sm:px-2.5 py-1.5 text-left transition-colors cursor-pointer min-w-0 ${
                isAccountMenuOpen
                  ? 'bg-purple-50 dark:bg-purple-500/10'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800/60'
              }`}
            >
              {currentUser.companyLogo ? (
                <img
                  src={currentUser.companyLogo}
                  alt={currentUser.companyName}
                  className="w-7 h-7 rounded-lg object-contain bg-white dark:bg-black/40 border border-zinc-200 dark:border-zinc-700 p-0.5 shrink-0"
                />
              ) : (
                <span className="w-7 h-7 rounded-lg bg-purple-100 dark:bg-purple-500/20 text-purple-700 dark:text-purple-300 font-bold text-[10px] font-mono flex items-center justify-center border border-purple-200 dark:border-purple-500/30 shrink-0">
                  {(currentUser.companyName || '?')
                    .split(' ')
                    .map((word) => word[0])
                    .slice(0, 2)
                    .join('')
                    .toUpperCase()}
                </span>
              )}
              <span className="hidden sm:block text-xs font-medium leading-tight">
                <span className="flex items-center gap-1.5">
                  <UserRound className="w-3.5 h-3.5 text-purple-500 shrink-0" />
                  My Account
                </span>
                <span className="block text-[10px] text-zinc-500 dark:text-zinc-400 font-mono truncate max-w-[140px] mt-0.5">
                  {currentUser.companyName}
                </span>
              </span>
              <ChevronDown
                className={`w-4 h-4 text-zinc-400 group-hover:text-purple-500 transition-transform shrink-0 ${
                  isAccountMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {isAccountMenuOpen && (
              <div className="absolute right-0 top-[calc(100%+10px)] z-50 w-[min(20rem,calc(100vw-1.5rem))] rounded-2xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0C12] shadow-2xl shadow-zinc-900/20 p-2 animate-in fade-in duration-150">
                {/* Account details card */}
                <div className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/80 dark:bg-zinc-900/70 p-3 space-y-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-sm font-bold text-zinc-900 dark:text-white truncate">
                      {currentUser.name || 'Your profile'}
                    </span>
                    <span className="ml-auto text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-full bg-purple-100 dark:bg-purple-500/15 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-500/30 shrink-0">
                      {formatPlanName(currentUser.planTier)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-300 min-w-0">
                    <Building2 className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    <span className="truncate">{currentUser.companyName}</span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-300 min-w-0">
                    <Mail className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    <span className="truncate font-mono">{currentUser.email}</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setIsAccountMenuOpen(false);
                    onOpenAccount?.();
                  }}
                  className="mt-2 w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-500/10 transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <UserRound className="w-4 h-4" />
                    View full account details
                  </span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>

                <div className="my-1 border-t border-zinc-200 dark:border-zinc-800" />

                {/* Sign Out under the account card */}
                {onSignOut && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsAccountMenuOpen(false);
                      onSignOut();
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    Sign Out
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
};
