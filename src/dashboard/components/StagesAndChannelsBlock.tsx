import React, { useMemo } from 'react';
import { 
  Mail, 
  PhoneCall, 
  Lock, 
  ArrowRight, 
  Layers, 
  BarChart3,
  CheckCircle2,
  ArrowUpRight
} from 'lucide-react';
import { ChannelType, Invoice, PaymentRecord, PlanTier } from '../types/dashboard';
import { formatMoney } from '../utils/formatters';
import WhatsAppLogo from '../../components/WhatsAppLogo';
import {
  buildChannelAnalytics,
  buildStageFunnelFromInvoices,
  type ChannelTelemetryMap,
} from '../utils/pipelineAnalytics.mjs';
import type { SequenceCapabilities } from '../../lib/sequencePresets';
import { CHANNEL_LABELS, resolveChannelCapabilities } from '../utils/channelStats';

interface StagesAndChannelsBlockProps {
  invoices: Invoice[];
  payments?: PaymentRecord[];
  channelTelemetry?: ChannelTelemetryMap | null;
  planTier: PlanTier;
  channelCapabilities?: SequenceCapabilities | null;
  voiceLimitReached?: boolean;
  currency?: string;
  onUpgradePrompt: () => void;
  onFilterByStage?: (stage: string) => void;
}

export const StagesAndChannelsBlock: React.FC<StagesAndChannelsBlockProps> = ({
  invoices,
  payments = [],
  channelTelemetry = null,
  planTier,
  channelCapabilities = null,
  voiceLimitReached = false,
  currency = 'INR',
  onUpgradePrompt,
  onFilterByStage,
}) => {
  const isLocked = planTier === 'free';

  const stages = useMemo(() => buildStageFunnelFromInvoices(invoices), [invoices]);
  const { channels } = useMemo(
    () => buildChannelAnalytics(invoices, payments, channelTelemetry),
    [invoices, payments, channelTelemetry]
  );

  const capabilities = useMemo(
    () => resolveChannelCapabilities(planTier, channelCapabilities),
    [planTier, channelCapabilities]
  );
  const visibleChannels = useMemo(
    () => channels.filter((chan) => capabilities.channels[chan.channel]),
    [channels, capabilities]
  );
  const visibleYield = useMemo(
    () => visibleChannels.reduce((total, chan) => total + chan.recoveredAmount, 0),
    [visibleChannels]
  );
  const lockedChannels = useMemo(
    () => (['whatsapp', 'voice'] as ChannelType[]).filter((channel) => !capabilities.channels[channel]),
    [capabilities]
  );
  const channelGridClass =
    visibleChannels.length >= 3
      ? 'md:grid-cols-3'
      : visibleChannels.length === 2
      ? 'md:grid-cols-2'
      : 'grid-cols-1';
  const visibleChannelLabels =
    visibleChannels.map((chan) => CHANNEL_LABELS[chan.channel]).join(' + ') || 'No channels';

  const getChannelIcon = (type: ChannelType) => {
    switch (type) {
      case 'email':
        return <Mail className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />;
      case 'whatsapp':
        return <WhatsAppLogo className="w-4 h-4" />;
      case 'voice':
        return <PhoneCall className="w-4 h-4 text-blue-600 dark:text-blue-400" />;
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Section */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-zinc-200 dark:border-zinc-800/80">
        <div>
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800/80 border border-zinc-200 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200">
              <Layers className="w-4 h-4" />
            </div>
            <h2 className="text-base font-bold text-zinc-900 dark:text-white tracking-tight">
              Recovery Pipeline & Outreach Channels
            </h2>
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
            Where active invoices sit across the recovery funnel and conversion performance by outreach channel.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="px-2.5 py-1 rounded-lg text-xs font-mono font-medium border border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300">
            {visibleChannelLabels}
          </span>
          {isLocked && (
            <button
              onClick={onUpgradePrompt}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-zinc-900 dark:bg-white dark:text-zinc-900 hover:opacity-90 transition-all cursor-pointer shadow-sm flex items-center gap-1.5"
            >
              <span>Unlock Pipeline Analytics</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className={`relative ${isLocked ? 'min-h-[240px]' : ''}`}>
        {/* Upgrade Wall Overlay */}
        {isLocked && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-zinc-900/60 dark:bg-black/75 backdrop-blur-sm rounded-2xl p-6 text-center">
            <div className="w-11 h-11 rounded-2xl bg-zinc-800/90 border border-zinc-700 text-white flex items-center justify-center mb-3 shadow-lg">
              <Lock className="w-5 h-5 text-zinc-300" />
            </div>
            <h3 className="text-sm font-bold text-white mb-1.5">
              Pipeline Stages & Channels included in Basic Plan
            </h3>
            <p className="text-xs text-zinc-300 max-w-md mb-4 leading-relaxed">
              Track invoice progression through friendly notices to executive holds, and compare recovery stats across the channels included in your plan (Email on Free; WhatsApp on Basic; AI Calls on Growth).
            </p>
            <button
              onClick={onUpgradePrompt}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-zinc-900 hover:bg-zinc-100 transition-colors flex items-center gap-2 shadow-md cursor-pointer"
            >
              <span>Preview Basic Tier</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Funnel Pipeline Section */}
        <div className="dashboard-card p-5 mb-6">
          <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-zinc-800">
            <div>
              <h3 className="text-xs font-mono font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
                Invoice Recovery Funnel
              </h3>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                Click any stage to filter active debts in the primary ledger.
              </p>
            </div>
            <span className="text-xs font-mono font-semibold text-zinc-900 dark:text-white">
              5 Stages • {invoices.length} Total {invoices.length === 1 ? 'Invoice' : 'Invoices'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {stages.map((stg) => {
              const isSettled = stg.id === 'Done';

              return (
                <div
                  key={stg.id}
                  onClick={() => onFilterByStage && onFilterByStage(stg.id)}
                  data-accent={isSettled ? 'emerald' : 'violet'}
                  className={`dashboard-card cursor-pointer p-3.5 ${isSettled ? 'is-selected' : ''}`}
                >
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="font-bold text-zinc-900 dark:text-white font-mono text-[11px]">
                        {stg.name}
                      </span>
                      <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded font-semibold ${
                        isSettled
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                          : 'bg-zinc-200/60 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300'
                      }`}>
                        {stg.count} inv
                      </span>
                    </div>

                    <div className="text-base font-bold text-zinc-900 dark:text-white font-mono tabular-nums">
                      {formatMoney(stg.amount, currency)}
                    </div>

                    <p className="text-[10px] text-zinc-500 dark:text-zinc-400 mt-1 line-clamp-2 leading-relaxed">
                      {stg.description}
                    </p>
                  </div>

                  {/* Micro Progress Bar */}
                  <div className="mt-3 pt-2 border-t border-zinc-200/50 dark:border-zinc-800">
                    <div className="w-full h-1.5 bg-zinc-200/70 dark:bg-zinc-800 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          isSettled ? 'bg-emerald-500' : 'bg-zinc-900 dark:bg-white'
                        }`}
                        style={{ width: `${stg.activePercent}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Outreach Channels Side-by-Side */}
        <div className="dashboard-card p-5">
          <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-zinc-800">
            <div>
              <div className="flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-zinc-500" />
                <h3 className="text-xs font-mono font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
                  Channel Conversion & Recovery Yield
                </h3>
              </div>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                Delivery rate, engagement, and direct cash yield for each outreach channel.
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap justify-end">
              {lockedChannels.length > 0 && (
                <span className="text-[10px] font-mono text-zinc-400 dark:text-zinc-500">
                  {lockedChannels.map((channel) => CHANNEL_LABELS[channel]).join(' / ')} locked by tier
                </span>
              )}
              <span className="text-xs font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                Total Yield: {formatMoney(visibleYield, currency)}
              </span>
            </div>
          </div>

          <div className={`grid grid-cols-1 ${channelGridClass} gap-4`}>
            {visibleChannels.map((chan) => (
              <div
                key={chan.channel}
                className="dashboard-card flex flex-col justify-between p-4"
              >
                <div>
                  {/* Channel Header */}
                  <div className="flex items-center justify-between mb-3 pb-2.5 border-b border-zinc-100 dark:border-zinc-800">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700">
                        {getChannelIcon(chan.channel)}
                      </div>
                      <div>
                        <h4 className="text-xs font-bold text-zinc-900 dark:text-white">
                          {chan.name.replace('Smart Cadence', 'Smart Outreach')}
                        </h4>
                        <span className="text-[10px] font-mono text-zinc-500">
                          {chan.activeWorkflows} active {chan.activeWorkflows === 1 ? 'workflow' : 'workflows'}
                          {chan.channel === 'voice' && voiceLimitReached ? ' • quota reached' : ''}
                        </span>
                      </div>
                    </div>

                    <span className="text-xs font-bold font-mono text-emerald-600 dark:text-emerald-400 tabular-nums">
                      {formatMoney(chan.recoveredAmount, currency)}
                    </span>
                  </div>

                  {/* 3 Metric Columns */}
                  <div className="grid grid-cols-3 gap-2 py-2 text-center text-xs">
                    <div className="p-2 rounded-lg bg-zinc-50 dark:bg-zinc-900/50 border border-zinc-100 dark:border-zinc-800/80">
                      <div className="text-[10px] text-zinc-500 uppercase font-mono">Touches</div>
                      <div className="font-mono font-bold text-zinc-800 dark:text-zinc-200 mt-0.5">
                        {chan.touchesSent}
                      </div>
                    </div>

                    <div className="p-2 rounded-lg bg-zinc-50 dark:bg-zinc-900/50 border border-zinc-100 dark:border-zinc-800/80">
                      <div className="text-[10px] text-zinc-500 uppercase font-mono">
                        {chan.channel === 'voice' ? 'Connected' : 'Opened'}
                      </div>
                      <div className="font-mono font-bold text-zinc-800 dark:text-zinc-200 mt-0.5">
                        {chan.openOrReadPct}%
                      </div>
                    </div>

                    <div className="p-2 rounded-lg bg-zinc-50 dark:bg-zinc-900/50 border border-zinc-100 dark:border-zinc-800/80">
                      <div className="text-[10px] text-emerald-600 dark:text-emerald-400 uppercase font-mono">
                        {chan.channel === 'voice' ? 'Promise' : 'Replied'}
                      </div>
                      <div className="font-mono font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
                        {chan.replyOrAnswerPct}%
                      </div>
                    </div>
                  </div>
                </div>

                {/* Footer Metrics */}
                <div className="flex items-center justify-between text-[11px] text-zinc-500 font-mono pt-3 mt-2 border-t border-zinc-100 dark:border-zinc-800">
                  <span>{chan.scheduledCount} scheduled</span>
                  <span className="text-zinc-700 dark:text-zinc-300 font-medium">{chan.deliveredPct}% delivered</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
