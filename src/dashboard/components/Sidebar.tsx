import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { 
  LayoutDashboard, 
  Cpu, 
  TrendingUp, 
  CreditCard, 
  ChevronLeft, 
  ChevronRight, 
  Plus, 
  Moon, 
  Sun, 
  Settings,
  CheckCircle2,
  SlidersHorizontal,
  X
} from 'lucide-react';
import { PlanTier, BusinessEntity } from '../types/dashboard';
import { formatPlanName } from '../../lib/planLimits';
import type { SequenceCapabilities } from '../../lib/sequencePresets';
import { QuotaUsage } from '../utils/quota';
import type { ChannelTelemetryMap } from '../utils/pipelineAnalytics.mjs';
import {
  buildChannelUsageStats,
  enabledChannelStats,
  formatChannelLabels,
} from '../utils/channelStats';
import { ChannelSetupModal } from './ChannelSetupModal';

export type ActiveTab = 
  | 'overview' 
  | 'focus'
  | 'ledger' 
  | 'intake' 
  | 'sequence' 
  | 'forecast'
  | 'account';

interface SidebarProps {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  planTier: PlanTier;
  setPlanTier: (tier: PlanTier) => void;
  isDark: boolean;
  setIsDark: (dark: boolean) => void;
  selectedEntity: BusinessEntity;
  setSelectedEntity: (entity: BusinessEntity) => void;
  entities: BusinessEntity[];
  pendingActionsCount: number;
  onOpenPlanSettings: () => void;
  onOpenChannelSetup?: () => void;
  quota?: QuotaUsage;
  channelTelemetry?: ChannelTelemetryMap | null;
  channelCapabilities?: SequenceCapabilities | null;
  isMobileOpen?: boolean;
  onCloseMobile?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  setActiveTab,
  planTier,
  isDark,
  setIsDark,
  pendingActionsCount,
  onOpenPlanSettings,
  onOpenChannelSetup,
  quota,
  channelTelemetry = null,
  channelCapabilities = null,
  isMobileOpen = false,
  onCloseMobile,
}) => {
  const [isCollapsed, setIsCollapsed] = useState(() => {
    if (typeof window !== 'undefined') {
      return window.innerWidth < 1024;
    }
    return false;
  });
  const showExpanded = !isCollapsed || isMobileOpen;

  const activeChannelStats = React.useMemo(
    () => enabledChannelStats(buildChannelUsageStats(channelTelemetry, planTier, channelCapabilities)),
    [channelTelemetry, planTier, channelCapabilities]
  );
  const enabledChannelLabel =
    activeChannelStats.length > 0 ? formatChannelLabels(activeChannelStats) : 'Email';
  const totalChannelSends = activeChannelStats.reduce((total, stat) => total + stat.sent, 0);

  // Keep the setup modal working even if the parent has not re-rendered with
  // the onOpenChannelSetup prop yet (e.g. a stale HMR boundary).
  const [isLocalChannelSetupOpen, setIsLocalChannelSetupOpen] = useState(false);
  const channelCustomerUid = React.useMemo(() => {
    try {
      const stored = localStorage.getItem('recovr_user_account');
      if (stored) {
        const account = JSON.parse(stored);
        return account?.customer_uid || account?.uid || account?.id || 'local_user';
      }
    } catch {}
    return 'local_user';
  }, []);

  const channelCustomerEmail = React.useMemo(() => {
    try {
      const stored = localStorage.getItem('recovr_user_account');
      if (stored) {
        const account = JSON.parse(stored);
        return account?.email || '';
      }
    } catch {}
    return '';
  }, []);

  const handleOpenChannelSetup = () => {
    onCloseMobile?.();
    if (onOpenChannelSetup) {
      onOpenChannelSetup();
    } else {
      setIsLocalChannelSetupOpen(true);
    }
  };

  useEffect(() => {
    if (!isMobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseMobile?.();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isMobileOpen, onCloseMobile]);

  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth < 1024) {
        setIsCollapsed(true);
      }
      if (window.innerWidth >= 768) {
        onCloseMobile?.();
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [onCloseMobile]);

  const navItems = [
    { id: 'overview' as ActiveTab, label: 'Dashboard', icon: LayoutDashboard },
    { id: 'focus' as ActiveTab, label: 'Approvals', icon: CheckCircle2, badge: pendingActionsCount > 0 ? pendingActionsCount : undefined },
    { id: 'ledger' as ActiveTab, label: 'Ledger', icon: CreditCard },
    { id: 'sequence' as ActiveTab, label: 'Sequence', icon: Cpu },
    { id: 'forecast' as ActiveTab, label: 'Cash Forecast', icon: TrendingUp },
  ];

  return (
    <>
      {isMobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-xs md:hidden"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}
      <aside 
        className={`dashboard-card sidebar-card fixed inset-y-0 left-0 z-50 m-2 flex h-[calc(100dvh-1rem)] w-[min(17.5rem,calc(100vw-1.5rem))] shrink-0 select-none flex-col transition-all duration-200 md:sticky md:top-3 md:z-30 md:m-3 md:h-[calc(100dvh-1.5rem)] md:translate-x-0 md:opacity-100 md:pointer-events-auto ${
          isMobileOpen
            ? 'translate-x-0 opacity-100 pointer-events-auto'
            : '-translate-x-[120%] opacity-0 pointer-events-none'
        } ${isCollapsed ? 'md:w-16' : 'md:w-64'}`}
      >
        {/* Brand Header */}
        <div className={`relative h-[88px] md:h-[118px] shrink-0 box-border border-b border-slate-200/90 dark:border-zinc-800/80 flex flex-col items-center justify-center ${
          showExpanded ? 'px-4' : 'px-2'
        }`}>
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation menu"
              className="md:hidden absolute right-3 top-3 p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
          {showExpanded ? (
            <div 
              onClick={() => setActiveTab('overview')}
              className="flex items-center cursor-pointer select-none"
            >
              <img
                src={isDark ? '/scalepods-logo-white.png' : '/scalepods-logo-dark.png'}
                alt="ScalePods"
                className="h-6 w-auto object-contain"
              />
            </div>
          ) : (
            <button
              onClick={() => setActiveTab('overview')}
              className="w-9 h-9 rounded-xl flex items-center justify-center font-bold text-xs font-mono text-zinc-900 dark:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0 border border-zinc-200 dark:border-zinc-800"
              title="ScalePods Dashboard"
              aria-label="ScalePods Dashboard"
            >
              SP
            </button>
          )}
        </div>

        {/* Retract control, centred on the right edge (tablet/desktop) */}
        <button
          onClick={() => setIsCollapsed((value) => !value)}
          className={`hidden md:inline-flex absolute -right-2.5 top-1/2 z-40 -translate-y-1/2 rounded-full border border-slate-200 bg-white/95 p-1.5 text-zinc-400 shadow-[0_8px_20px_-8px_rgba(15,23,42,0.5)] backdrop-blur-md transition-colors hover:text-zinc-900 hover:bg-white dark:border-zinc-700 dark:bg-[#111218]/95 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-[#15161d] cursor-pointer ${
            isCollapsed ? 'p-1' : ''
          }`}
          title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
        </button>

        {/* Quick Action */}
        <div className="p-3 border-b border-slate-200/90 dark:border-zinc-800/60">
          <button
            onClick={() => setActiveTab('intake')}
            className={`w-full py-2 px-3.5 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 shadow-md shadow-purple-600/30 hover:shadow-purple-600/40 transition-all flex items-center justify-center gap-2 cursor-pointer ${
              !showExpanded ? 'px-1' : ''
            }`}
            title="Add Invoice"
          >
            <Plus className="w-4 h-4 flex-shrink-0" />
            {showExpanded && <span>Add Invoice</span>}
          </button>
        </div>

        {/* Nav List */}
        <nav className={`flex-1 space-y-3 overflow-y-auto py-4 ${
          !showExpanded ? 'px-1.5' : 'px-3'
        }`}>
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            const Icon = item.icon;

            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                data-accent="violet"
                className={`dashboard-card flex w-full items-center gap-3 px-3 py-3 text-sm ${
                  isActive
                    ? 'is-selected font-bold text-purple-700 dark:text-purple-300'
                    : 'font-medium text-zinc-600 hover:bg-zinc-100/80 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100'
                }`}
                title={item.label}
              >
                <Icon className={`w-[18px] h-[18px] flex-shrink-0 ${isActive ? 'text-purple-600 dark:text-purple-400' : 'text-zinc-400'}`} />
                
                {showExpanded && (
                  <div className="flex items-center justify-between flex-1 min-w-0">
                    <span className="truncate">{item.label}</span>
                    {item.badge && (
                      <span className="px-2 py-0.5 rounded-full text-xs font-mono bg-amber-500/15 text-amber-700 dark:text-amber-400 font-bold border border-amber-500/20">
                        {item.badge}
                      </span>
                    )}
                  </div>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Controls */}
        <div className="border-t border-slate-200/90 dark:border-zinc-800/80 p-3 space-y-2">
          {/* Channel Configuration */}
          <button
            type="button"
            onClick={handleOpenChannelSetup}
            className={`group flex w-full items-center gap-2.5 rounded-xl border border-zinc-200/90 bg-white px-2.5 py-2 text-left transition-colors hover:border-purple-300 hover:bg-purple-50/60 dark:border-zinc-800 dark:bg-[#0B0C12] dark:hover:border-purple-500/40 dark:hover:bg-purple-500/[0.07] cursor-pointer ${
              !showExpanded ? 'justify-center px-1.5' : ''
            }`}
            title="Configure AI, Call, Email & WhatsApp"
            aria-label="Configure outreach channels"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-purple-200/70 bg-gradient-to-tr from-purple-500/10 to-indigo-500/10 text-purple-600 dark:border-purple-800/60 dark:text-purple-400">
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </span>

            {showExpanded && (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[11px] font-bold text-zinc-800 group-hover:text-purple-700 dark:text-zinc-200 dark:group-hover:text-purple-300">
                    Configure Channels
                  </span>
                  <span className="block truncate text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                    {enabledChannelLabel}
                  </span>
                </span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-300 transition-transform group-hover:translate-x-0.5 group-hover:text-purple-500 dark:text-zinc-600" />
              </>
            )}
          </button>

          {/* Monthly Quota Mini Card */}
          {showExpanded && quota && (
          <div className="dashboard-card space-y-2 p-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[11px] text-zinc-500 dark:text-zinc-400">Monthly Quota</span>
            </div>

            {/* Invoices Meter */}
            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-zinc-600 dark:text-zinc-300">Invoices</span>
                <span className="font-mono font-medium text-zinc-900 dark:text-zinc-100">
                  {quota.invoicesUsed} / {quota.isCustom ? '∞' : quota.invoiceLimit}
                </span>
              </div>
              <div className="w-full bg-zinc-200 dark:bg-zinc-800 h-1.5 rounded-full overflow-hidden">
                <div 
                  className={`h-1.5 rounded-full transition-all duration-300 ${
                    quota.isInvoiceLimitReached ? 'bg-rose-500' : quota.invoicePercent > 80 ? 'bg-amber-500' : 'bg-purple-500'
                  }`}
                  style={{ width: `${quota.invoicePercent}%` }}
                />
              </div>
            </div>

            {/* AI Voice Calls Meter */}
            {quota.voiceCallsLimit > 0 ? (
              <div className="space-y-1 pt-1 border-t border-zinc-200/60 dark:border-zinc-800/60">
                <div className="flex justify-between text-[11px]">
                  <span className="text-zinc-600 dark:text-zinc-300">AI Calls</span>
                  <span className="font-mono font-medium text-zinc-900 dark:text-zinc-100">
                    {quota.voiceCallsUsed} / {quota.isCustom ? `${quota.voiceCallsLimit.toLocaleString('en-IN')}+` : quota.voiceCallsLimit}
                  </span>
                </div>
                <div className="w-full bg-zinc-200 dark:bg-zinc-800 h-1.5 rounded-full overflow-hidden">
                  <div
                    className={`h-1.5 rounded-full transition-all duration-300 ${
                      quota.isVoiceLimitReached ? 'bg-rose-500' : quota.voicePercent > 80 ? 'bg-amber-500' : 'bg-indigo-500'
                    }`}
                    style={{ width: `${quota.voicePercent}%` }}
                  />
                </div>
                {quota.preDueVoiceCallsLimit > 0 && (
                  <div className="flex justify-between text-[10px] text-zinc-400">
                    <span>Pre-due cap (25%)</span>
                    <span className="font-mono">
                      {quota.preDueVoiceCallsUsed}/{quota.isCustom ? `${quota.preDueVoiceCallsLimit}+` : quota.preDueVoiceCallsLimit}
                    </span>
                  </div>
                )}
              </div>
            ) : null}

            <div className="space-y-1 pt-1 border-t border-zinc-200/60 dark:border-zinc-800/60">
              <div className="flex items-center justify-between text-[10px] text-zinc-500 dark:text-zinc-400">
                <span>Channel activity</span>
                <span className="font-mono">{totalChannelSends} sent</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {activeChannelStats.map((stat) => (
                  <span
                    key={stat.key}
                    title={`${stat.label}: ${stat.sent} sent, ${stat.delivered} delivered`}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-200/70 dark:border-zinc-700/70 bg-zinc-50 dark:bg-zinc-800/60 px-1.5 py-0.5 text-[10px] font-mono text-zinc-600 dark:text-zinc-300"
                  >
                    <span className="font-medium">{stat.label}</span>
                    <span className="text-zinc-900 dark:text-zinc-100 font-semibold">{stat.sent}</span>
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}

        {showExpanded ? (
          <div className="pt-2.5 border-t border-zinc-200 dark:border-zinc-800/60 flex items-center justify-between px-1.5">
            <span className="text-xs font-mono text-zinc-500 dark:text-zinc-400 font-semibold tracking-wider">
              {formatPlanName(planTier)}
            </span>

            <div className="flex items-center gap-1">
              <button
                onClick={() => {
                  onCloseMobile?.();
                  onOpenPlanSettings();
                }}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                title="Settings & Connected Mailbox"
              >
                <Settings className="w-4 h-4" />
              </button>

              <button
                onClick={() => setIsDark(!isDark)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                title="Toggle theme"
              >
                {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1.5 pt-1.5">
            <button
              onClick={() => {
                onCloseMobile?.();
                onOpenPlanSettings();
              }}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
              title="Settings & Connected Mailbox"
            >
              <Settings className="w-4 h-4" />
            </button>
            <button
              onClick={() => setIsDark(!isDark)}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
              title="Toggle theme"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        )}
      </div>

      {/* Local fallback so the button never becomes a no-op if the parent
          has not wired the handler (rendered on body to escape the sidebar's
          backdrop-filter containing block). */}
      {isLocalChannelSetupOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <ChannelSetupModal
            customerUid={channelCustomerUid}
            customerEmail={channelCustomerEmail}
            onClose={() => setIsLocalChannelSetupOpen(false)}
          />,
          document.body
        )}
      </aside>
    </>
  );
};
