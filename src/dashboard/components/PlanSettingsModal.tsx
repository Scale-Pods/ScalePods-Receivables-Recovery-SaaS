import React, { useMemo, useState } from 'react';
import { 
  X, 
  SlidersHorizontal
} from 'lucide-react';
import { ChannelType, Invoice, PlanTier } from '../types/dashboard';
import { QuotaUsage } from '../utils/quota';
import { EmailIntegrationCard } from './EmailIntegrationCard';

interface PlanSettingsModalProps {
  currentTier?: PlanTier;
  quota?: QuotaUsage;
  invoices?: Invoice[];
  onUpdateChannelOptOut?: (invoiceId: string, nextChannels: ChannelType[]) => void;
  onOpenUpgrade?: () => void;
  onSelectTier?: (tier: PlanTier) => void;
  onClose: () => void;
  customerUid?: string;
  onToast?: (type: 'success' | 'warning' | 'info', title: string, message?: string) => void;
}

export const PlanSettingsModal: React.FC<PlanSettingsModalProps> = ({
  invoices = [],
  onUpdateChannelOptOut,
  onClose,
  customerUid = 'local_user',
  onToast,
}) => {
  const [activeTab, setActiveTab] = useState<'mailbox' | 'calling_hours' | 'safety'>('mailbox');
  const [optOutSearch, setOptOutSearch] = useState('');
  const [optOutFilter, setOptOutFilter] = useState<'all' | 'opted_out'>('all');

  // Calling Hours State
  const [callStartHour, setCallStartHour] = useState('09:00');
  const [callEndHour, setCallEndHour] = useState('19:00');
  const [suppressSundays, setSuppressSundays] = useState(true);
  const [suppressHolidays, setSuppressHolidays] = useState(true);

  const openOptOutRows = useMemo(() => {
    const query = optOutSearch.trim().toLowerCase();
    return invoices
      .filter((inv) => inv.status !== 'paid')
      .filter((inv) => {
        if (optOutFilter === 'opted_out' && (!inv.optedOutChannels || inv.optedOutChannels.length === 0)) {
          return false;
        }
        if (!query) return true;
        return (
          inv.customerName.toLowerCase().includes(query) ||
          inv.customerCompany.toLowerCase().includes(query) ||
          inv.invoiceNumber.toLowerCase().includes(query) ||
          (inv.customerEmail || '').toLowerCase().includes(query)
        );
      })
      .sort((a, b) => (b.optedOutChannels?.length || 0) - (a.optedOutChannels?.length || 0));
  }, [invoices, optOutFilter, optOutSearch]);

  const totalOptedOutCount = useMemo(
    () => invoices.filter((inv) => inv.status !== 'paid' && (inv.optedOutChannels?.length || 0) > 0).length,
    [invoices]
  );

  const toggleChannelOptOut = (inv: Invoice, channel: ChannelType) => {
    if (!onUpdateChannelOptOut) return;
    const current = inv.optedOutChannels || [];
    const isOptedOut = current.includes(channel);
    const next = isOptedOut ? current.filter((c) => c !== channel) : [...current, channel];
    onUpdateChannelOptOut(inv.id, next);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-md overflow-y-auto animate-in fade-in duration-200">
      <div className="relative w-full max-w-4xl bg-white dark:bg-[#090A10] border border-zinc-200 dark:border-purple-500/30 rounded-2xl shadow-2xl text-zinc-900 dark:text-zinc-100 overflow-hidden my-auto">
        
        {/* Header */}
        <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#0D0E16] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-purple-600 to-indigo-600 flex items-center justify-center text-white">
              <SlidersHorizontal className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-sm text-zinc-900 dark:text-white">Platform Settings & Outreach Rules</h3>
            </div>
          </div>

          <button onClick={onClose} className="p-1 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Navigation Tabs */}
        <div className="flex border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-[#0A0B10] px-6 text-xs overflow-x-auto">
          {[
            { id: 'mailbox', label: 'Connected Mailbox (Google Workspace)' },
            { id: 'calling_hours', label: 'Calling Hours (9am–7pm IST)' },
            { id: 'safety', label: 'Consent & Opt-Out Registry' },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`py-3 px-3 font-medium border-b-2 transition-colors cursor-pointer ${
                activeTab === tab.id
                  ? 'border-purple-500 text-purple-600 dark:text-purple-300 font-bold'
                  : 'border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* TAB 1: CONNECTED MAILBOX (OAUTH 2.0) */}
        {activeTab === 'mailbox' && (
          <div className="p-6 space-y-4">
            <EmailIntegrationCard
              customerUid={customerUid}
              onToast={onToast}
            />
          </div>
        )}

        {/* TAB 3: CALLING HOURS ENFORCEMENT */}
        {activeTab === 'calling_hours' && (
          <div className="p-6 space-y-6">
            <div>
              <h4 className="text-sm font-bold text-zinc-900 dark:text-white mb-1">Calling-Hour Rules (IST)</h4>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Voice outreach respects debtor Indian Standard Time (IST) business hours (9:00 AM – 7:00 PM) as per TRAI regulations.
              </p>
            </div>

            <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#0E0F16] space-y-4 max-w-xl text-xs">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-zinc-500 dark:text-zinc-400 font-mono mb-1">Earliest Call Time (IST)</label>
                  <input
                    type="time"
                    value={callStartHour}
                    onChange={(e) => setCallStartHour(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-zinc-500 dark:text-zinc-400 font-mono mb-1">Latest Call Time (IST)</label>
                  <input
                    type="time"
                    value={callEndHour}
                    onChange={(e) => setCallEndHour(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-white font-mono"
                  />
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={suppressSundays}
                    onChange={(e) => setSuppressSundays(e.target.checked)}
                    className="rounded accent-purple-500"
                  />
                  <span>Suppress calls & WhatsApp on Sundays (Strict quiet day)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={suppressHolidays}
                    onChange={(e) => setSuppressHolidays(e.target.checked)}
                    className="rounded accent-purple-500"
                  />
                  <span>Suppress national gazetted Indian public holidays automatically</span>
                </label>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: CONSENT & OPT-OUT REGISTRY */}
        {activeTab === 'safety' && (
          <div className="p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-bold text-zinc-900 dark:text-white mb-1">Opt-Out & Channel Consent</h4>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Live channel preferences synced with the Customer Portal (`opted_out_channels`). Click a channel pill to opt a debtor out or restore outreach.
                </p>
              </div>
              <span className="shrink-0 self-start sm:self-auto px-2.5 py-1 rounded-full text-[11px] font-mono font-semibold bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700">
                {totalOptedOutCount} opted-out invoice{totalOptedOutCount === 1 ? '' : 's'}
              </span>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={optOutSearch}
                onChange={(e) => setOptOutSearch(e.target.value)}
                placeholder="Search customer, invoice #, or email..."
                className="flex-1 px-3 py-1.5 rounded-lg text-xs border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0E0F16] text-zinc-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-zinc-900/20 dark:focus:ring-white/20"
              />
              <div className="inline-flex rounded-lg border border-zinc-200 dark:border-zinc-700 p-0.5 bg-zinc-50 dark:bg-[#0E0F16] shrink-0">
                <button
                  type="button"
                  onClick={() => setOptOutFilter('all')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                    optOutFilter === 'all'
                      ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-900'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                  }`}
                >
                  All Open
                </button>
                <button
                  type="button"
                  onClick={() => setOptOutFilter('opted_out')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                    optOutFilter === 'opted_out'
                      ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-900'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                  }`}
                >
                  Opted Out ({totalOptedOutCount})
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#0E0F16] divide-y divide-zinc-200 dark:divide-zinc-800 text-xs max-h-64 overflow-y-auto">
              {openOptOutRows.length === 0 ? (
                <div className="p-6 text-center text-zinc-500 dark:text-zinc-400">
                  {optOutFilter === 'opted_out'
                    ? 'No customers have opted out of any outreach channel yet.'
                    : 'No open invoices found matching your search.'}
                </div>
              ) : (
                openOptOutRows.map((inv) => {
                  const optedOut = inv.optedOutChannels || [];
                  const channels: { id: ChannelType; label: string }[] = [
                    { id: 'email', label: 'Email' },
                    { id: 'whatsapp', label: 'WhatsApp' },
                    { id: 'voice', label: 'Voice' },
                  ];
                  return (
                    <div key={inv.id} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="min-w-0">
                        <div className="font-bold text-zinc-900 dark:text-white truncate">
                          {inv.customerName} {inv.customerCompany && inv.customerCompany !== inv.customerName ? `(${inv.customerCompany})` : ''}
                        </div>
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono truncate">
                          {inv.invoiceNumber} {inv.customerEmail ? `• ${inv.customerEmail}` : ''}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {channels.map((ch) => {
                          const isBlocked = optedOut.includes(ch.id);
                          return (
                            <button
                              key={ch.id}
                              type="button"
                              onClick={() => toggleChannelOptOut(inv, ch.id)}
                              disabled={!onUpdateChannelOptOut}
                              title={isBlocked ? `Restore ${ch.label} reminders` : `Opt out of ${ch.label} reminders`}
                              className={`px-2 py-0.5 rounded text-[10px] font-mono border transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-default ${
                                isBlocked
                                  ? 'bg-rose-500/10 text-rose-600 dark:text-rose-300 border-rose-500/30 hover:bg-rose-500/20'
                                  : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25 hover:bg-emerald-500/20'
                              }`}
                            >
                              {ch.label}: {isBlocked ? 'Opted Out' : 'Active'}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="px-6 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#0D0E16] flex justify-end">
          <button onClick={onClose} className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 hover:opacity-90 transition-opacity cursor-pointer">
            <span>Done</span>
          </button>
        </div>

      </div>
    </div>
  );
};
