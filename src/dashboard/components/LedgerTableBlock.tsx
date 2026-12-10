import React, { useState } from 'react';
import { 
  Search, 
  ArrowUpDown, 
  CheckCircle2, 
  Clock, 
  AlertTriangle, 
  PhoneCall, 
  Mail, 
  ChevronDown,
  ChevronRight,
  Download,
  Lock,
  HelpCircle
} from 'lucide-react';
import { 
  Invoice, 
  AgeingBucketId, 
  InvoiceStatus, 
  PlanTier,
  PaymentRecord
} from '../types/dashboard';
import { InfoHint } from '@/components/ui/info-hint';
import { formatMoney } from '../utils/formatters';
import { getCurrencyCode } from '../../lib/currency';
import { CompanyAvatar } from './CompanyAvatar';
import { CustomerRiskExplainerModal } from './CustomerRiskExplainerModal';
import WhatsAppLogo from '../../components/WhatsAppLogo';
import { getInvoiceSequenceType, LEDGER_SEQUENCE_LABELS, type LedgerSequenceType } from '../../lib/sequenceType';
import { buildLedgerCsv, buildLedgerExportFilename } from '../../lib/ledgerExport.mjs';

interface LedgerTableBlockProps {
  invoices: Invoice[];
  selectedBucket: AgeingBucketId;
  onSelectBucket: (b: AgeingBucketId) => void;
  planTier: PlanTier;
  onRowClick: (invoice: Invoice) => void;
  onMarkPaid: (invoice: Invoice) => void;
  onViewProof: (invoice: Invoice) => void;
  onPauseResume: (invoice: Invoice) => void;
  onResendNotice: (invoice: Invoice) => void;
  onChangeBucket: (invoice: Invoice) => void;
  onAnswerTicket: (invoice: Invoice) => void;
  onInspectRisk: (invoice: Invoice) => void;
  payments?: PaymentRecord[];
}

export const LedgerTableBlock: React.FC<LedgerTableBlockProps> = ({
  invoices,
  selectedBucket,
  onSelectBucket,
  onRowClick,
  onMarkPaid,
  onViewProof,
  onInspectRisk,
  payments = [],
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [viewTab, setViewTab] = useState<'active' | 'settled'>('active');
  const [statusFilter, setStatusFilter] = useState<'all' | InvoiceStatus>('all');
  const [sortField, setSortField] = useState<'dueDate' | 'amount' | 'riskScore'>('dueDate');
  const [sortAsc, setSortAsc] = useState(false);
  const [showRiskExplainer, setShowRiskExplainer] = useState(false);
  const [expandedCardId, setExpandedCardId] = useState<string | null>(null);
  const [justExported, setJustExported] = useState(false);

  const activeInvoices = invoices.filter((i) => i.status !== 'paid' && i.currentStage !== 'Done');
  const settledInvoices = invoices.filter((i) => i.status === 'paid' || i.currentStage === 'Done');

  // Filter invoices
  const filtered = invoices.filter((inv) => {
    const isPaid = inv.status === 'paid' || inv.currentStage === 'Done';
    if (viewTab === 'active' && isPaid) return false;
    if (viewTab === 'settled' && !isPaid) return false;

    if (selectedBucket !== 'all' && inv.bucket !== selectedBucket) return false;
    if (statusFilter !== 'all' && inv.status !== statusFilter) return false;
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      const match =
        inv.customerName.toLowerCase().includes(q) ||
        inv.customerCompany.toLowerCase().includes(q) ||
        inv.invoiceNumber.toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });

  // Sort
  const sorted = [...filtered].sort((a, b) => {
    let diff = 0;
    if (sortField === 'amount') {
      diff = a.amount - b.amount;
    } else if (sortField === 'riskScore') {
      diff = a.riskScore - b.riskScore;
    } else {
      diff = a.daysOverdue - b.daysOverdue;
    }
    return sortAsc ? diff : -diff;
  });

  // Color applied ONLY to Ageing Bucket badge
  const getBucketBadge = (bucket: Invoice['bucket']) => {
    switch (bucket) {
      case 'early':
        return (
          <span className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-mono font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/20">
            Early
          </span>
        );
      case '15+':
        return (
          <span className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-mono font-semibold text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20">
            15+
          </span>
        );
      case '30+':
        return (
          <span className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-mono font-semibold text-zinc-700 dark:text-zinc-300 bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700">
            30+
          </span>
        );
      case '60+':
        return (
          <span className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-mono font-semibold text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/20">
            60+
          </span>
        );
    }
  };

  // Sequence preset badge: Light / Standard / Extreme / Custom
  const getSequenceBadge = (inv: Invoice) => {
    const type = getInvoiceSequenceType(inv);
    if (!type) return <span className="text-xs font-mono text-zinc-400">—</span>;

    const styles: Record<LedgerSequenceType, string> = {
      light:
        'text-violet-700 dark:text-violet-300 bg-violet-50 dark:bg-violet-500/10 border-violet-200 dark:border-violet-500/20',
      standard:
        'text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-500/10 border-indigo-200 dark:border-indigo-500/20',
      intensive:
        'text-orange-700 dark:text-orange-300 bg-orange-50 dark:bg-orange-500/10 border-orange-200 dark:border-orange-500/20',
      custom:
        'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/20',
    };

    return (
      <span
        className={`inline-flex items-center px-2.5 py-1 rounded-md text-xs font-mono font-semibold border ${styles[type]}`}
        title={`${LEDGER_SEQUENCE_LABELS[type]} sequence`}
      >
        {LEDGER_SEQUENCE_LABELS[type]}
      </span>
    );
  };

  // Color applied ONLY to Risk Tier badge - showing score
  const getRiskScoreBadge = (inv: Invoice) => {
    let colorClass = 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/20';
    let label = 'Reliable';
    if (inv.riskTier === 'high_risk') {
      colorClass = 'text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/20';
      label = 'High Risk';
    } else if (inv.riskTier === 'watch') {
      colorClass = 'text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/20';
      label = 'Watch';
    }

    return (
      <div className="flex max-w-[200px] flex-col items-start gap-1">
        <span
          className={`text-xs font-mono font-semibold px-2.5 py-1 rounded-md border ${colorClass} flex items-center gap-1`}
          title={`Score: ${inv.riskScore} (${label})`}
        >
          <span>{inv.riskScore}</span>
          {inv.isLockedByOwner && <Lock className="w-3 h-3 ml-0.5 text-amber-500" />}
        </span>
        {inv.riskReason && (
          <span
            className="line-clamp-2 text-[10px] leading-4 text-zinc-500 dark:text-zinc-400"
            title={inv.riskReason}
          >
            {inv.riskReason}
          </span>
        )}
      </div>
    );
  };

  // Clean Neutral Status Badge with semantic dot indicator
  const getStatusBadge = (status: InvoiceStatus, currentStage: Invoice['currentStage']) => {
    if (status === 'paid' || currentStage === 'Done') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300 font-medium">
          <span className="w-2 h-2 rounded-full bg-emerald-500" />
          <span>Settled</span>
        </span>
      );
    }
    if (status === 'disputed') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300 font-medium">
          <span className="w-2 h-2 rounded-full bg-rose-500" />
          <span>Disputed</span>
        </span>
      );
    }
    if (status === 'promise') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300 font-medium">
          <span className="w-2 h-2 rounded-full bg-amber-500" />
          <span>Promised</span>
        </span>
      );
    }
    if (status === 'paused') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300 font-medium">
          <span className="w-2 h-2 rounded-full bg-zinc-400" />
          <span>Paused</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300 font-medium">
        <span className="w-2 h-2 rounded-full bg-blue-500" />
        <span>Active</span>
      </span>
    );
  };

  const formatLedgerDate = (value?: string | null) => {
    if (!value) return '—';
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (!match) return value;
    const [, y, m, d] = match;
    const date = new Date(Number(y), Number(m) - 1, Number(d));
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
  };

  const getChannelIcon = (ch: Invoice['lastTouch']['channel']) => {
    switch (ch) {
      case 'whatsapp':
        return <WhatsAppLogo className="w-4 h-4 flex-shrink-0" />;
      case 'voice':
        return <PhoneCall className="w-4 h-4 text-zinc-400 dark:text-zinc-500 flex-shrink-0" />;
      case 'email':
      default:
        return <Mail className="w-4 h-4 text-zinc-400 dark:text-zinc-500 flex-shrink-0" />;
    }
  };

  const renderOutreachOrSettlement = (inv: Invoice) => {
    const isPaid = inv.status === 'paid' || inv.currentStage === 'Done';

    if (isPaid) {
      const invPayments = payments.filter(
        (p) => p.invoiceId === inv.id || p.invoiceNumber === inv.invoiceNumber
      );
      const distinctMethods = Array.from(
        new Set(invPayments.map((p) => p.paymentMethod).filter(Boolean))
      );
      const methodLabel =
        distinctMethods.length > 0
          ? `${distinctMethods.join(', ')}${invPayments.length > 1 ? ` (${invPayments.length}x)` : ''}`
          : 'Bank Wire (RTGS)';
      const latestRef = invPayments[0]?.bankReference || 'Confirmed & Cleared';
      const combinedNotes = invPayments
        .map((p) =>
          p.paymentNote
            ? invPayments.length > 1
              ? `${p.paymentMethod}: ${p.paymentNote}`
              : p.paymentNote
            : ''
        )
        .filter(Boolean)
        .join(' | ');

      return (
        <div>
          <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span className="break-words">{methodLabel}</span>
          </div>
          <div className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono mt-0.5 break-all">
            Ref: {latestRef}
          </div>
          {combinedNotes && (
            <div
              className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5 break-words"
              title={combinedNotes}
            >
              Note: {combinedNotes}
            </div>
          )}
        </div>
      );
    }

    return (
      <div>
        <div className="flex items-center gap-2 text-zinc-700 dark:text-zinc-300">
          {getChannelIcon(inv.lastTouch.channel)}
          <span className="truncate max-w-[150px] text-xs font-medium" title={inv.lastTouch.action}>
            {inv.lastTouch.action}
          </span>
        </div>
        <div className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono font-medium mt-0.5">
          {inv.lastTouch.timestamp}
        </div>
      </div>
    );
  };

  const handleExportCsv = () => {
    if (sorted.length === 0) return;
    const csv = buildLedgerCsv(sorted, payments, {
      getCurrencyCode: (raw) => getCurrencyCode(raw, 'INR'),
      getSequenceLabel: (inv) => {
        const type = getInvoiceSequenceType(inv);
        return type ? LEDGER_SEQUENCE_LABELS[type] : '';
      },
    });
    const filename = buildLedgerExportFilename({ viewTab, selectedBucket });
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setJustExported(true);
    setTimeout(() => setJustExported(false), 2000);
  };

  return (
    <section className="space-y-4">
      {/* View Switcher: Active Receivables vs Settled & Paid History */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex w-full flex-col sm:inline-flex sm:w-auto sm:flex-row p-1 rounded-xl bg-slate-100 dark:bg-[#0D0E15] border border-slate-200 dark:border-zinc-800 shadow-xs">
          <button
            onClick={() => {
              setViewTab('active');
              setStatusFilter('all');
            }}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center justify-center sm:justify-start gap-2 ${
              viewTab === 'active'
                ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white shadow-[0_1px_3px_rgba(0,0,0,0.06)]'
                : 'text-zinc-600 dark:text-zinc-500 hover:text-zinc-900 dark:hover:text-white'
            }`}
          >
            <span className="w-2 h-2 rounded-full bg-blue-500" />
            <span>Active Receivables (Pending)</span>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-zinc-700 text-zinc-700 dark:text-zinc-300">
              {activeInvoices.length}
            </span>
          </button>

          <button
            onClick={() => {
              setViewTab('settled');
              setStatusFilter('all');
            }}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center justify-center sm:justify-start gap-2 ${
              viewTab === 'settled'
                ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white shadow-[0_1px_3px_rgba(0,0,0,0.06)]'
                : 'text-zinc-600 dark:text-zinc-500 hover:text-zinc-900 dark:hover:text-white'
            }`}
          >
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
            <span>Settled & Paid Archive</span>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-zinc-700 text-zinc-700 dark:text-zinc-300">
              {settledInvoices.length}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={sorted.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 hover:border-purple-400 dark:hover:border-zinc-600 transition-all shadow-xs cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            title={
              sorted.length === 0
                ? 'No matching rows to export'
                : `Export ${sorted.length} visible row${sorted.length === 1 ? '' : 's'} as CSV`
            }
          >
            {justExported ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
            ) : (
              <Download className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
            )}
            <span>{justExported ? 'Exported CSV' : `Export CSV (${sorted.length})`}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowRiskExplainer(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-purple-300/80 dark:border-purple-500/40 bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 hover:bg-purple-100 dark:hover:bg-purple-900/60 hover:border-purple-400 dark:hover:border-purple-500 transition-all shadow-xs cursor-pointer"
            title="See how customer risk score is calculated"
          >
            <HelpCircle className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
            <span>How are risk scores calculated?</span>
          </button>
        </div>
      </div>

      {/* Top Filter & Search Bar */}
      <div className="dashboard-card flex flex-col md:flex-row md:items-center justify-between gap-3 p-3.5">
        
        {/* Bucket filter buttons */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
          {(['all', 'early', '15+', '30+', '60+'] as AgeingBucketId[]).map((b) => {
            const currentScopeInvoices = viewTab === 'active' ? activeInvoices : settledInvoices;
            const count = b === 'all' 
              ? currentScopeInvoices.length 
              : currentScopeInvoices.filter(i => i.bucket === b).length;

            return (
              <button
                key={b}
                onClick={() => onSelectBucket(b)}
                className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                  selectedBucket === b
                    ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 shadow-sm'
                    : 'bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white border border-slate-200 dark:border-zinc-800 hover:border-slate-300 dark:hover:border-zinc-700 shadow-xs'
                }`}
              >
                <span>{b === 'all' ? (viewTab === 'active' ? 'All Active' : 'All Settled') : b}</span>
                <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 dark:bg-white/20 dark:text-current border border-slate-200/60 dark:border-transparent">
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Search & Status Filter */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-60 sm:flex-none">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500 dark:text-zinc-400" />
            <input
              type="text"
              placeholder="Search customer, invoice..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 rounded-lg text-xs sm:text-sm bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-zinc-900 dark:text-white placeholder-zinc-400 dark:placeholder-zinc-500 focus:outline-none focus:border-purple-500 dark:focus:border-zinc-600 shadow-xs"
            />
          </div>

          {viewTab === 'active' ? (
            <select
              aria-label="Filter status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-300 focus:outline-none cursor-pointer shadow-xs flex-1 sm:flex-none"
            >
              <option value="all">All Active States</option>
              <option value="active">Active</option>
              <option value="paused">Paused / Hold</option>
              <option value="disputed">Disputed</option>
              <option value="promise">Promised</option>
            </select>
          ) : (
            <div className="px-2.5 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/20 rounded-lg whitespace-nowrap shadow-xs">
              Settled Archive
            </div>
          )}

          <select
            aria-label="Sort ledger"
            value={sortField}
            onChange={(e) => setSortField(e.target.value as any)}
            className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-300 focus:outline-none cursor-pointer hidden sm:block shadow-xs"
          >
            <option value="dueDate">Overdue Days</option>
            <option value="amount">Amount</option>
            <option value="riskScore">Risk Score</option>
          </select>

          <button
            onClick={() => setSortAsc(!sortAsc)}
            className="p-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-zinc-600 hover:text-zinc-900 dark:hover:text-white shadow-xs"
            title="Sort Order"
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
          </button>

          <InfoHint text="Source: rows are pulled from the logged-in account's invoice ledger. Counts above reflect the current active/settled view and selected ageing bucket." />
        </div>

      </div>

      {/* Mobile / Tablet Card View */}
      <div className="lg:hidden space-y-3">
        {sorted.length === 0 ? (
          <div className="dashboard-card p-8 text-center text-zinc-500 dark:text-zinc-400 text-sm">
            {viewTab === 'settled'
              ? 'No settled payments found in this filter.'
              : 'No active overdue invoices found in this view.'}
          </div>
        ) : (
          sorted.map((inv) => {
            const isPaid = inv.status === 'paid' || inv.currentStage === 'Done';
            const isExpanded = expandedCardId === inv.id;

            return (
              <div
                key={inv.id}
                className={`dashboard-card overflow-hidden transition-all ${
                  isExpanded
                    ? 'ring-1 ring-purple-300/70 dark:ring-purple-500/40'
                    : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() => setExpandedCardId(isExpanded ? null : inv.id)}
                  aria-expanded={isExpanded}
                  className="w-full text-left p-4 cursor-pointer"
                >
                  <div className="flex items-start gap-3">
                    <CompanyAvatar name={inv.customerCompany} logoUrl={inv.avatarUrl} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-semibold text-zinc-900 dark:text-white text-sm truncate">
                            {inv.customerCompany}
                          </div>
                          <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 truncate">
                            {inv.customerName}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="font-mono font-bold text-base text-zinc-900 dark:text-white tabular-nums">
                            {formatMoney(inv.amount, inv.currency)}
                          </div>
                          {!isPaid && (inv.paidAmount ?? 0) > 0 && (
                            <div className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5">
                              Paid: {formatMoney(inv.paidAmount || 0, inv.currency)}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                        {getStatusBadge(inv.status, inv.currentStage)}
                        {getBucketBadge(inv.bucket)}
                        <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                          {inv.invoiceNumber}
                        </span>
                        <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                          · Due {formatLedgerDate(inv.dueDate)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                    <span>{isExpanded ? 'Hide details' : 'Tap to view details'}</span>
                    <ChevronDown
                      className={`w-4 h-4 transition-transform duration-200 ${
                        isExpanded ? 'rotate-180' : ''
                      }`}
                    />
                  </div>
                </button>

                {isExpanded && (
                  <div className="border-t border-slate-200/70 dark:border-zinc-800/60 px-4 py-3.5 space-y-3.5 bg-slate-50/70 dark:bg-zinc-900/40">
                    <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                      <div className="col-span-2">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                          Sequence
                        </div>
                        <div className="mt-1">{getSequenceBadge(inv)}</div>
                      </div>

                      {inv.originalAmount !== undefined &&
                        inv.originalCurrencyCode &&
                        getCurrencyCode(inv.currency) !== inv.originalCurrencyCode && (
                          <div className="col-span-2">
                            <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                              Billed Amount
                            </div>
                            <div className="mt-0.5 text-xs font-mono text-zinc-800 dark:text-zinc-200 tabular-nums">
                              {formatMoney(inv.originalAmount, inv.originalCurrencyCode)}
                            </div>
                          </div>
                        )}

                      <div className="col-span-2">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                          Risk Tier
                        </div>
                        <div className="mt-1">{getRiskScoreBadge(inv)}</div>
                      </div>

                      {!isPaid && (inv.promisedDate || (inv.status === 'paused' && (inv.pauseUntil || inv.pauseReason)) || (inv.status === 'disputed' && inv.disputeReason)) && (
                        <div className="col-span-2">
                          <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                            Follow-up State
                          </div>
                          <div className="mt-0.5 space-y-0.5">
                            {inv.promisedDate && (
                              <div className="text-xs font-mono text-amber-600 dark:text-amber-400">
                                Promised: {formatLedgerDate(inv.promisedDate)}
                              </div>
                            )}
                            {inv.status === 'paused' && (inv.pauseUntil || inv.pauseReason) && (
                              <div
                                className="text-xs font-mono text-zinc-600 dark:text-zinc-400"
                                title={inv.pauseReason}
                              >
                                {inv.pauseUntil ? `Paused until: ${formatLedgerDate(inv.pauseUntil)}` : inv.pauseReason}
                              </div>
                            )}
                            {inv.status === 'disputed' && inv.disputeReason && (
                              <div
                                className="text-xs font-mono text-rose-600 dark:text-rose-400 truncate"
                                title={inv.disputeReason}
                              >
                                Dispute: {inv.disputeReason}
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="col-span-2">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                          {isPaid ? 'Settlement / Payment Ref' : 'Last Outreach'}
                        </div>
                        <div className="mt-1">{renderOutreachOrSettlement(inv)}</div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {inv.hasProofFile && (
                        <button
                          onClick={() => onViewProof(inv)}
                          className="px-3 py-2 rounded-lg text-xs font-semibold bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border border-slate-200 dark:border-zinc-700 hover:bg-slate-50 dark:hover:bg-zinc-700 transition-colors shadow-2xs cursor-pointer"
                        >
                          Proof
                        </button>
                      )}

                      {!isPaid ? (
                        <button
                          onClick={() => onMarkPaid(inv)}
                          className="flex-1 px-3 py-2 rounded-lg text-xs font-bold bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 hover:opacity-90 transition-opacity shadow-xs cursor-pointer"
                        >
                          Mark Paid
                        </button>
                      ) : (
                        <span className="flex-1 text-center text-xs text-zinc-500 dark:text-zinc-400 font-mono font-bold">
                          Done ✓
                        </span>
                      )}

                      <button
                        onClick={() => onRowClick(inv)}
                        className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border border-slate-200 dark:border-zinc-700 hover:bg-slate-50 dark:hover:bg-zinc-700 transition-colors shadow-2xs cursor-pointer"
                        title="Open timeline"
                      >
                        Timeline
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Structured Customer Ledger Table (desktop) */}
      <div className="dashboard-card overflow-hidden hidden lg:block">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50/90 dark:bg-[#12131C] text-slate-700 dark:text-zinc-400 font-mono text-xs uppercase tracking-wider divide-x divide-slate-200 dark:divide-zinc-800/80">
                <th className="py-3.5 px-4 font-semibold min-w-[220px]">Customer / Company</th>
                <th className="py-3.5 px-4 font-semibold min-w-[140px]">Invoice Ref</th>
                <th className="py-3.5 px-4 font-semibold min-w-[120px]">Due Date</th>
                <th className="py-3.5 px-4 font-semibold text-right min-w-[130px]">Amount</th>
                <th className="py-3.5 px-4 font-semibold min-w-[130px]">Ageing Bucket</th>
                <th className="py-3.5 px-4 font-semibold min-w-[120px]">Sequence</th>
                <th className="py-3.5 px-4 font-semibold min-w-[140px]">
                  <div className="flex items-center gap-1.5">
                    <span>Risk Tier</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowRiskExplainer(true);
                      }}
                      className="p-1 rounded-md bg-purple-100/70 dark:bg-purple-950/60 text-purple-600 dark:text-purple-400 border border-purple-200 dark:border-purple-800/60 hover:bg-purple-200 dark:hover:bg-purple-900/80 transition-colors cursor-pointer"
                      title="How are risk scores calculated?"
                      aria-label="How are risk scores calculated?"
                    >
                      <HelpCircle className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </th>
                <th className="py-3.5 px-4 font-semibold min-w-[130px]">Status</th>
                <th className="py-3.5 px-4 font-semibold min-w-[180px]">
                  {viewTab === 'settled' ? 'Settlement / Payment Ref' : 'Last Outreach'}
                </th>
                <th className="py-3.5 px-4 font-semibold text-right min-w-[140px]">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-zinc-800/60 text-sm">
              {sorted.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-zinc-500 text-sm">
                    {viewTab === 'settled'
                      ? 'No settled payments found in this filter.'
                      : 'No active overdue invoices found in this view.'}
                  </td>
                </tr>
              ) : (
                sorted.map((inv, idx) => {
                  const isPaid = inv.status === 'paid' || inv.currentStage === 'Done';

                  return (
                    <tr
                      key={inv.id}
                      onClick={() => onRowClick(inv)}
                      className="hover:bg-purple-50/40 dark:hover:bg-zinc-800/40 transition-colors cursor-pointer divide-x divide-slate-200/70 dark:divide-zinc-800/60"
                    >
                      {/* Customer / Company - Monogram avatar + details */}
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-3">
                          <CompanyAvatar name={inv.customerCompany} logoUrl={inv.avatarUrl} size="md" />
                          <div className="min-w-0">
                            <div className="font-semibold text-zinc-900 dark:text-white text-sm truncate">
                              {inv.customerCompany}
                            </div>
                            <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 truncate">
                              {inv.customerName}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Invoice Ref - Neutral styling without days overdue */}
                      <td className="py-3.5 px-4 font-mono">
                        <span className="font-semibold text-zinc-800 dark:text-zinc-200 text-sm">
                          {inv.invoiceNumber}
                        </span>
                      </td>

                      {/* Due Date */}
                      <td className="py-3.5 px-4">
                        <span className="font-mono text-xs text-zinc-700 dark:text-zinc-300">
                          {formatLedgerDate(inv.dueDate)}
                        </span>
                      </td>

                      {/* Amount - Dashboard currency + optional billed reminder currency */}
                      <td className="py-3.5 px-4 text-right">
                        <div className="font-mono font-bold text-sm sm:text-base text-zinc-900 dark:text-white tabular-nums">
                          {formatMoney(inv.amount, inv.currency)}
                        </div>
                        {!isPaid && (inv.paidAmount ?? 0) > 0 && (
                          <div className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5">
                            Paid: {formatMoney(inv.paidAmount || 0, inv.currency)}
                          </div>
                        )}
                        {inv.originalAmount !== undefined &&
                          inv.originalCurrencyCode &&
                          getCurrencyCode(inv.currency) !== inv.originalCurrencyCode && (
                            <div className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums mt-0.5">
                              Billed: {formatMoney(inv.originalAmount, inv.originalCurrencyCode)}
                            </div>
                          )}
                      </td>

                      {/* Ageing Bucket - Colored badge ONLY */}
                      <td className="py-3.5 px-4">
                        {getBucketBadge(inv.bucket)}
                      </td>

                      {/* Chosen sequence preset */}
                      <td className="py-3.5 px-4">
                        {getSequenceBadge(inv)}
                      </td>

                      {/* Risk Tier - Colored badge ONLY */}
                      <td className="py-3.5 px-4">
                        {getRiskScoreBadge(inv)}
                      </td>

                      {/* Recovery State - Clean neutral text + indicator dot */}
                      <td className="py-3.5 px-4">
                        <div>
                          {getStatusBadge(inv.status, inv.currentStage)}
                          {!isPaid && inv.promisedDate && (
                            <div className="text-[10px] font-mono text-amber-600 dark:text-amber-400 mt-0.5">
                              Promised: {formatLedgerDate(inv.promisedDate)}
                            </div>
                          )}
                          {!isPaid && inv.status === 'paused' && (inv.pauseUntil || inv.pauseReason) && (
                            <div
                              className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400 mt-0.5 max-w-[170px] truncate"
                              title={inv.pauseReason}
                            >
                              {inv.pauseUntil ? `Until: ${formatLedgerDate(inv.pauseUntil)}` : inv.pauseReason}
                            </div>
                          )}
                          {!isPaid && inv.status === 'disputed' && inv.disputeReason && (
                            <div
                              className="text-[10px] font-mono text-rose-600 dark:text-rose-400 mt-0.5 max-w-[170px] truncate"
                              title={inv.disputeReason}
                            >
                              Dispute: {inv.disputeReason}
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Last Touch or Payment Settlement Record */}
                      <td className="py-3.5 px-4">
                        {renderOutreachOrSettlement(inv)}
                      </td>

                      {/* Actions */}
                      <td className="py-3.5 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-2">
                          {inv.hasProofFile && (
                            <button
                              onClick={() => onViewProof(inv)}
                              className="px-2.5 py-1 rounded-md text-xs font-semibold bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border border-slate-200 dark:border-zinc-700 hover:bg-slate-50 dark:hover:bg-zinc-700 transition-colors shadow-2xs cursor-pointer"
                            >
                              Proof
                            </button>
                          )}

                          {!isPaid ? (
                            <button
                              onClick={() => onMarkPaid(inv)}
                              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 hover:opacity-90 transition-opacity shadow-xs cursor-pointer"
                            >
                              Mark Paid
                            </button>
                          ) : (
                            <span className="text-xs text-zinc-500 dark:text-zinc-400 font-mono font-bold">
                              Done ✓
                            </span>
                          )}

                          <button
                            onClick={() => onRowClick(inv)}
                            className="p-1 rounded text-zinc-500 hover:text-zinc-900 hover:bg-slate-100 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-zinc-800 transition-colors"
                            title="Timeline"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      </td>

                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Customer Risk Score Calculation Explainer Modal */}
      <CustomerRiskExplainerModal
        isOpen={showRiskExplainer}
        onClose={() => setShowRiskExplainer(false)}
      />
    </section>
  );
};
