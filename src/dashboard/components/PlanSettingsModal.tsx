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

  // Calling Hours State
  const [callStartHour, setCallStartHour] = useState('09:00');
  const [callEndHour, setCallEndHour] = useState('19:00');
  const [suppressSundays, setSuppressSundays] = useState(true);
  const [suppressHolidays, setSuppressHolidays] = useState(true);

  const optedOutRows = useMemo(() => {
    const query = optOutSearch.trim().toLowerCase();
    return invoices
      .filter((inv) => inv.status !== 'paid' && (inv.optedOutChannels?.length || 0) > 0)
      .filter((inv) => {
        if (!query) return true;
        return (
          inv.customerName.toLowerCase().includes(query) ||
          inv.customerCompany.toLowerCase().includes(query) ||
          inv.invoiceNumber.toLowerCase().includes(query) ||
          (inv.customerEmail || '').toLowerCase().includes(query)
        );
      });
  }, [invoices, optOutSearch]);

  const totalOptedOutCount = useMemo(
    () => invoices.filter((inv) => inv.status !== 'paid' && (inv.optedOutChannels?.length || 0) > 0).length,
    [invoices]
  );

  const restoreChannel = (inv: Invoice, channel: ChannelType) => {
    if (!onUpdateChannelOptOut) return;
    const next = (inv.optedOutChannels || []).filter((c) => c !== channel);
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
                <h4 className="text-sm font-bold text-zinc-900 dark:text-white mb-1">Opt-Out Registry</h4>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Customers who opted out of specific reminder channels from the Customer Portal. Click an opted-out badge to re-enable it.
                </p>
              </div>
              <span className="shrink-0 self-start sm:self-auto px-2.5 py-1 rounded-full text-[11px] font-mono font-semibold bg-rose-500/10 text-rose-600 dark:text-rose-300 border border-rose-500/20">
                {totalOptedOutCount} opted-out invoice{totalOptedOutCount === 1 ? '' : 's'}
              </span>
            </div>

            {totalOptedOutCount > 0 && (
              <input
                type="text"
                value={optOutSearch}
                onChange={(e) => setOptOutSearch(e.target.value)}
                placeholder="Search opted-out customer, invoice #, or email..."
                className="w-full px-3 py-1.5 rounded-lg text-xs border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0E0F16] text-zinc-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-zinc-900/20 dark:focus:ring-white/20"
              />
            )}

            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#0E0F16] divide-y divide-zinc-200 dark:divide-zinc-800 text-xs max-h-64 overflow-y-auto">
              {optedOutRows.length === 0 ? (
                <div className="p-6 text-center text-zinc-500 dark:text-zinc-400">
                  No customers have opted out of any outreach channel yet.
                </div>
              ) : (
                optedOutRows.map((inv) => {
                  const optedOut = inv.optedOutChannels || [];
                  const labels: Record<ChannelType, string> = {
                    email: 'Email',
                    whatsapp: 'WhatsApp',
                    voice: 'Voice Calls',
                  };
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
                        {optedOut.map((ch) => (
                          <button
                            key={ch}
                            type="button"
                            onClick={() => restoreChannel(inv, ch)}
                            disabled={!onUpdateChannelOptOut}
                            title={`Re-enable ${labels[ch] || ch} reminders`}
                            className="px-2.5 py-0.5 rounded text-[10px] font-mono border bg-rose-500/10 text-rose-600 dark:text-rose-300 border-rose-500/30 hover:bg-rose-500/20 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-default"
                          >
                            {labels[ch] || ch}: Opted Out
                          </button>
                        ))}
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
