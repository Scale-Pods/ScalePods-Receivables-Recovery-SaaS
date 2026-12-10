import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BellOff,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileCheck2,
  Loader2,
  Mail,
  Moon,
  Paperclip,
  PhoneCall,
  ShieldCheck,
  Sun,
  Upload,
} from 'lucide-react';
import WhatsAppLogo from './WhatsAppLogo';
import {
  fetchCustomerPortal,
  submitCustomerPortalAction,
  type PortalChannel,
  type PortalInvoice,
  type PortalVendor,
  type ProofAttachmentPayload,
} from '../lib/customerPortal';
import { formatMoney } from '../dashboard/utils/formatters';

interface CustomerPortalPageProps {
  isDark: boolean;
  onToggleTheme: () => void;
}

type PortalActionTab = 'report_paid' | 'will_pay' | 'upload_proof' | 'raise_dispute';

const MAX_PROOF_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

function initialsOf(name: string): string {
  return (name || 'SP')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w.charAt(0).toUpperCase())
    .join('');
}

function readFileAsBase64(file: File): Promise<ProofAttachmentPayload> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve({
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        base64,
      });
    };
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}

function formatExpiryCountdown(expiresAt?: string): string {
  if (!expiresAt) return 'Valid 24 hours';
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  if (Number.isNaN(diffMs) || diffMs <= 0) return 'Expired';
  const hours = Math.floor(diffMs / (1000 * 60 * 60));
  const mins = Math.max(1, Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60)));
  if (hours >= 1) return `Expires in ${hours}h ${mins}m`;
  return `Expires in ${mins}m`;
}

export const CustomerPortalPage: React.FC<CustomerPortalPageProps> = ({
  isDark,
  onToggleTheme,
}) => {
  const token = useMemo(() => {
    try {
      const fromUrl = new URLSearchParams(window.location.search).get('token') || '';
      if (fromUrl) {
        try {
          sessionStorage.setItem('scalepods_portal_token', fromUrl);
          window.history.replaceState({}, '', window.location.pathname);
        } catch {}
        return fromUrl;
      }
      return sessionStorage.getItem('scalepods_portal_token') || '';
    } catch {
      return '';
    }
  }, []);

  const [loading, setLoading] = useState(true);
  const [fatalError, setFatalError] = useState('');
  const [vendor, setVendor] = useState<PortalVendor | null>(null);
  const [expiresAt, setExpiresAt] = useState<string>('');
  const [invoices, setInvoices] = useState<PortalInvoice[]>([]);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<string>('');
  const [optedOutChannels, setOptedOutChannels] = useState<PortalChannel[]>([]);

  // Per-action form state
  const [activeTab, setActiveTab] = useState<PortalActionTab>('report_paid');
  const [paymentScope, setPaymentScope] = useState<'full' | 'partial'>('full');
  const [partialAmount, setPartialAmount] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('Bank Transfer (NEFT/RTGS)');
  const [reference, setReference] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [promisedDate, setPromisedDate] = useState<string>(() => {
    const dt = new Date();
    dt.setDate(dt.getDate() + 5);
    return dt.toISOString().slice(0, 10);
  });
  const [disputeReason, setDisputeReason] = useState<string>('');
  const [proofAttachment, setProofAttachment] = useState<ProofAttachmentPayload | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null
  );

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!token.trim()) {
        setFatalError(
          'No secure customer portal token was found in this link. Please open the exact link from your reminder.'
        );
        setLoading(false);
        return;
      }

      setLoading(true);
      const res = await fetchCustomerPortal(token);
      if (cancelled) return;

      if (!res.success) {
        setFatalError(res.message || 'This customer link is invalid or has expired.');
        setLoading(false);
        return;
      }

      const list = res.invoices || [];
      setVendor(res.vendor || null);
      setExpiresAt(res.expiresAt || '');
      setInvoices(list);
      setOptedOutChannels(res.optedOutChannels || []);
      const firstId = res.primaryInvoiceId || list[0]?.id || '';
      setSelectedInvoiceId(firstId);
      const firstInv = list.find((i) => i.id === firstId) || list[0];
      if (firstInv) {
        setPartialAmount(String(Math.round((firstInv.amount / 2 + Number.EPSILON) * 100) / 100));
      }
      setLoading(false);
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const selectedInvoice = useMemo(
    () => invoices.find((inv) => inv.id === selectedInvoiceId) || invoices[0] || null,
    [invoices, selectedInvoiceId]
  );

  const selectInvoice = (inv: PortalInvoice) => {
    setSelectedInvoiceId(inv.id);
    setPaymentScope('full');
    setPartialAmount(String(Math.round((inv.amount / 2 + Number.EPSILON) * 100) / 100));
    setProofAttachment(null);
    setReference('');
    setNote('');
    setDisputeReason('');
    setFeedback(null);
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    if (!ALLOWED_MIME_TYPES.has(file.type.toLowerCase())) {
      setFeedback({
        type: 'error',
        message: 'Unsupported file format. Upload a PDF, PNG, JPG, or WEBP screenshot.',
      });
      return;
    }
    if (file.size > MAX_PROOF_BYTES) {
      setFeedback({
        type: 'error',
        message: 'Proof file must be 5 MB or smaller.',
      });
      return;
    }

    try {
      const payload = await readFileAsBase64(file);
      setProofAttachment(payload);
      setFeedback(null);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Could not read that file.',
      });
    }
  };

  const handleActionSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedInvoice) return;
    setFeedback(null);

    const parsedPartial = Number(partialAmount);
    if ((activeTab === 'report_paid' || activeTab === 'will_pay') && paymentScope === 'partial') {
      if (!Number.isFinite(parsedPartial) || parsedPartial <= 0 || parsedPartial > selectedInvoice.amount) {
        setFeedback({
          type: 'error',
          message: `Enter a valid amount between 1 and ${formatMoney(selectedInvoice.amount, selectedInvoice.currency)}.`,
        });
        return;
      }
    }

    if (activeTab === 'upload_proof' && !proofAttachment) {
      setFeedback({
        type: 'error',
        message: 'Please attach your payment receipt or UTR screenshot first.',
      });
      return;
    }

    if (activeTab === 'raise_dispute' && disputeReason.trim().length < 4) {
      setFeedback({
        type: 'error',
        message: 'Please describe the issue (at least 4 characters).',
      });
      return;
    }

    setSubmitting(true);
    const res = await submitCustomerPortalAction({
      token,
      action: activeTab,
      invoiceId: selectedInvoice.id,
      ...(activeTab === 'report_paid' || activeTab === 'will_pay'
        ? {
            paymentScope,
            amount: paymentScope === 'partial' ? parsedPartial : selectedInvoice.amount,
          }
        : {}),
      ...(activeTab === 'report_paid' ? { paymentMethod } : {}),
      ...(reference.trim() ? { reference: reference.trim() } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(activeTab === 'will_pay' ? { promisedDate } : {}),
      ...(activeTab === 'raise_dispute' ? { reason: disputeReason.trim() } : {}),
      ...(proofAttachment ? { proofFile: proofAttachment } : {}),
    });
    setSubmitting(false);

    if (!res.success) {
      setFeedback({ type: 'error', message: res.message });
      if (res.code === 'PORTAL_EXPIRED') {
        setFatalError(res.message);
      }
      return;
    }

    if (res.invoice) {
      setInvoices((prev) =>
        prev.map((inv) => (inv.id === res.invoice!.id ? res.invoice! : inv))
      );
    }
    setProofAttachment(null);
    setReference('');
    setNote('');
    setDisputeReason('');
    setFeedback({ type: 'success', message: res.message });
  };

  const toggleChannelOptOut = (channel: PortalChannel) => {
    setOptedOutChannels((prev) =>
      prev.includes(channel) ? prev.filter((c) => c !== channel) : [...prev, channel]
    );
  };

  const handleSaveChannelPreferences = async () => {
    setFeedback(null);
    setSavingPrefs(true);
    const res = await submitCustomerPortalAction({
      token,
      action: 'opt_out_channel',
      optedOutChannels,
    });
    setSavingPrefs(false);

    if (!res.success) {
      setFeedback({ type: 'error', message: res.message });
      return;
    }
    setFeedback({ type: 'success', message: res.message });
  };

  const todayIso = new Date().toISOString().slice(0, 10);

  return (
    <div className="min-h-screen bg-[#F8F9FD] dark:bg-[#07080D] text-zinc-900 dark:text-zinc-100 flex flex-col font-sans transition-colors duration-200 antialiased">
      {/* Independent Vendor Header (Zero SaaS Dashboard links) */}
      <header className="sticky top-0 z-20 border-b border-slate-200 dark:border-zinc-800/80 bg-white/90 dark:bg-[#090A10]/90 backdrop-blur-md">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 flex items-center justify-center overflow-hidden shrink-0">
              {vendor?.companyLogo ? (
                <img
                  src={vendor.companyLogo}
                  alt={vendor.companyName}
                  className="w-full h-full object-contain p-1"
                />
              ) : (
                <span className="text-xs font-bold font-mono text-purple-600 dark:text-purple-300">
                  {initialsOf(vendor?.companyName || 'Billing')}
                </span>
              )}
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-zinc-900 dark:text-white truncate">
                {vendor?.companyName || 'Invoice Settlement Portal'}
              </div>
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                <span>Secure Customer Reconciliation</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {expiresAt && !fatalError && (
              <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-purple-500/20 bg-purple-500/10 text-[11px] font-mono text-purple-700 dark:text-purple-300">
                <Clock className="w-3 h-3" />
                <span>{formatExpiryCountdown(expiresAt)}</span>
              </span>
            )}
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle theme"
              className="p-2 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-800 cursor-pointer"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
        {loading ? (
          <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#0D0E15] p-12 text-center space-y-3">
            <Loader2 className="w-8 h-8 animate-spin text-purple-600 dark:text-purple-400 mx-auto" />
            <p className="text-sm font-medium text-zinc-600 dark:text-zinc-300">
              Verifying secure customer link…
            </p>
          </div>
        ) : fatalError ? (
          <div className="rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-white dark:bg-[#0D0E15] p-8 sm:p-10 text-center space-y-3 max-w-xl mx-auto">
            <AlertCircle className="w-10 h-10 text-rose-500 mx-auto" />
            <h1 className="text-lg font-bold text-zinc-900 dark:text-white">
              Secure Link Unavailable
            </h1>
            <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
              {fatalError}
            </p>
            {vendor?.supportEmail && (
              <p className="text-xs text-zinc-500 dark:text-zinc-400 pt-2">
                Need a new 24-hour link? Reply to your reminder email or contact{' '}
                <a
                  href={`mailto:${vendor.supportEmail}`}
                  className="text-purple-600 dark:text-purple-400 font-semibold hover:underline"
                >
                  {vendor.supportEmail}
                </a>
                .
              </p>
            )}
          </div>
        ) : invoices.length === 0 ? (
          <div className="rounded-2xl border border-emerald-200 dark:border-emerald-500/30 bg-white dark:bg-[#0D0E15] p-10 text-center space-y-3">
            <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
            <h1 className="text-lg font-bold text-zinc-900 dark:text-white">
              All Invoices Settled
            </h1>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              There are currently no open invoices pending payment on your account.
            </p>
          </div>
        ) : (
          <>
            {/* Multi-Invoice Switcher when debtor has 2+ open invoices */}
            {invoices.length > 1 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                    Open Invoices Yet To Be Paid ({invoices.length})
                  </h2>
                  <span className="text-xs font-mono text-zinc-500 dark:text-zinc-400">
                    Total Open:{' '}
                    <strong className="text-zinc-900 dark:text-white">
                      {formatMoney(
                        invoices.reduce((acc, inv) => acc + inv.amount, 0),
                        invoices[0].currency
                      )}
                    </strong>
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {invoices.map((inv) => {
                    const isSelected = selectedInvoice?.id === inv.id;
                    return (
                      <button
                        key={inv.id}
                        type="button"
                        onClick={() => selectInvoice(inv)}
                        className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
                          isSelected
                            ? 'border-purple-500 bg-purple-50/70 dark:bg-purple-500/10 shadow-xs'
                            : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#0D0E15] hover:border-purple-300 dark:hover:border-zinc-700'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-mono font-bold text-zinc-900 dark:text-white">
                            #{inv.invoiceNumber}
                          </span>
                          {inv.isPrimary && (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-700 dark:text-purple-300">
                              Reminder
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-base font-bold font-mono text-zinc-900 dark:text-white tabular-nums">
                          {formatMoney(inv.amount, inv.currency)}
                        </div>
                        <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center justify-between">
                          <span>{inv.daysOverdue > 0 ? `${inv.daysOverdue}d overdue` : `Due ${inv.dueDate}`}</span>
                          <span className="capitalize">{inv.status}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Selected Invoice Workspace */}
            {selectedInvoice && (
              <section className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#0D0E15] shadow-sm overflow-hidden">
                {/* Summary Header */}
                <div className="p-5 sm:p-6 border-b border-slate-200 dark:border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50/60 dark:bg-zinc-950/40">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-mono font-bold text-zinc-900 dark:text-white">
                        Invoice #{selectedInvoice.invoiceNumber}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold uppercase ${
                          selectedInvoice.status === 'disputed'
                            ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            : selectedInvoice.status === 'promise'
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              : selectedInvoice.status === 'paused'
                                ? 'bg-zinc-500/15 text-zinc-700 dark:text-zinc-300'
                                : 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                        }`}
                      >
                        {selectedInvoice.status === 'paused'
                          ? 'Verification Hold'
                          : selectedInvoice.status === 'promise'
                            ? 'Promised'
                            : selectedInvoice.status}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                      Billed to <strong className="text-zinc-800 dark:text-zinc-200">{selectedInvoice.customerCompany}</strong>
                      {selectedInvoice.dueDate ? ` · Due ${selectedInvoice.dueDate}` : ''}
                      {selectedInvoice.daysOverdue > 0 ? ` · ${selectedInvoice.daysOverdue}d overdue` : ''}
                    </p>
                    {selectedInvoice.hasProofFile && selectedInvoice.proofName && (
                      <div className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-lg">
                        <FileCheck2 className="w-3.5 h-3.5" />
                        <span>Proof attached: {selectedInvoice.proofName}</span>
                      </div>
                    )}
                  </div>

                  <div className="sm:text-right">
                    <div className="text-[11px] font-mono uppercase text-zinc-500 dark:text-zinc-400">
                      Open Balance
                    </div>
                    <div className="text-2xl font-bold font-mono text-zinc-900 dark:text-white tabular-nums">
                      {formatMoney(selectedInvoice.amount, selectedInvoice.currency)}
                    </div>
                    {selectedInvoice.paidAmount > 0 && (
                      <div className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400">
                        Paid so far: {formatMoney(selectedInvoice.paidAmount, selectedInvoice.currency)}
                      </div>
                    )}
                  </div>
                </div>

                {/* Action Mode Tabs */}
                <div className="flex border-b border-slate-200 dark:border-zinc-800 px-4 sm:px-6 overflow-x-auto bg-white dark:bg-[#0D0E15]">
                  {[
                    { id: 'report_paid', label: 'I Have Paid' },
                    { id: 'will_pay', label: 'I Will Pay (Schedule)' },
                    { id: 'upload_proof', label: 'Attach Proof' },
                    { id: 'raise_dispute', label: 'Raise an Issue' },
                  ].map((tab) => {
                    const isActive = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          setActiveTab(tab.id as PortalActionTab);
                          setFeedback(null);
                        }}
                        className={`py-3 px-3.5 text-xs font-semibold border-b-2 whitespace-nowrap transition-colors cursor-pointer ${
                          isActive
                            ? 'border-purple-600 text-purple-700 dark:text-purple-300'
                            : 'border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                {/* Active Form Panel */}
                <form onSubmit={handleActionSubmit} className="p-5 sm:p-6 space-y-5">
                  {feedback && (
                    <div
                      className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
                        feedback.type === 'success'
                          ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
                          : 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {feedback.type === 'success' ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                      ) : (
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      )}
                      <span>{feedback.message}</span>
                    </div>
                  )}

                  {/* Full vs Half / Partial Payment Selector */}
                  {(activeTab === 'report_paid' || activeTab === 'will_pay') && (
                    <div className="space-y-3">
                      <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                        {activeTab === 'report_paid' ? 'How much did you pay?' : 'How much will you pay?'}
                      </label>
                      <div className="grid grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          onClick={() => setPaymentScope('full')}
                          className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                            paymentScope === 'full'
                              ? 'border-purple-500 bg-purple-50 dark:bg-purple-500/10'
                              : 'border-slate-200 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-900/40'
                          }`}
                        >
                          <div className="text-xs font-bold text-zinc-900 dark:text-white">
                            Full Amount
                          </div>
                          <div className="text-xs font-mono text-zinc-500 dark:text-zinc-400 mt-0.5">
                            {formatMoney(selectedInvoice.amount, selectedInvoice.currency)}
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setPaymentScope('partial');
                            if (!partialAmount || Number(partialAmount) >= selectedInvoice.amount) {
                              setPartialAmount(
                                String(Math.round((selectedInvoice.amount / 2 + Number.EPSILON) * 100) / 100)
                              );
                            }
                          }}
                          className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                            paymentScope === 'partial'
                              ? 'border-purple-500 bg-purple-50 dark:bg-purple-500/10'
                              : 'border-slate-200 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-900/40'
                          }`}
                        >
                          <div className="text-xs font-bold text-zinc-900 dark:text-white">
                            Half / Partial Amount
                          </div>
                          <div className="text-xs font-mono text-zinc-500 dark:text-zinc-400 mt-0.5">
                            Default 50% ({formatMoney(selectedInvoice.amount / 2, selectedInvoice.currency)})
                          </div>
                        </button>
                      </div>

                      {paymentScope === 'partial' && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <div className="flex-1 min-w-[180px]">
                            <label className="block text-[11px] font-medium text-zinc-500 dark:text-zinc-400 mb-1">
                              Amount ({selectedInvoice.currency})
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min="1"
                              max={selectedInvoice.amount}
                              value={partialAmount}
                              onChange={(e) => setPartialAmount(e.target.value)}
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm font-mono text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setPartialAmount(
                                String(Math.round((selectedInvoice.amount / 2 + Number.EPSILON) * 100) / 100)
                              )
                            }
                            className="mt-5 px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 text-xs font-mono font-semibold text-zinc-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-800 cursor-pointer"
                          >
                            Set 50%
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {activeTab === 'report_paid' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <label className="block space-y-1.5">
                        <span className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                          Payment Mode
                        </span>
                        <select
                          value={paymentMethod}
                          onChange={(e) => setPaymentMethod(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500"
                        >
                          <option value="Bank Transfer (NEFT/RTGS)">Bank Transfer (NEFT / RTGS / IMPS)</option>
                          <option value="UPI">UPI</option>
                          <option value="Cheque">Cheque</option>
                          <option value="Card">Card</option>
                        </select>
                      </label>

                      <label className="block space-y-1.5">
                        <span className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                          UTR / Transaction Reference (Optional)
                        </span>
                        <input
                          type="text"
                          value={reference}
                          onChange={(e) => setReference(e.target.value)}
                          placeholder="e.g. HDFC5291088412"
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500"
                        />
                      </label>
                    </div>
                  )}

                  {activeTab === 'will_pay' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <label className="block space-y-1.5">
                        <span className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5">
                          <CalendarClock className="w-3.5 h-3.5 text-purple-500" />
                          <span>Scheduled / Promised Payment Date</span>
                        </span>
                        <input
                          type="date"
                          required
                          min={todayIso}
                          value={promisedDate}
                          onChange={(e) => setPromisedDate(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm font-mono text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500"
                        />
                      </label>

                      <label className="block space-y-1.5">
                        <span className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                          Note for Accounts Team (Optional)
                        </span>
                        <input
                          type="text"
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          placeholder="e.g. Approved for Friday AP batch"
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500"
                        />
                      </label>
                    </div>
                  )}

                  {activeTab === 'upload_proof' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <label className="block space-y-1.5">
                        <span className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                          UTR / Bank Reference (Optional)
                        </span>
                        <input
                          type="text"
                          value={reference}
                          onChange={(e) => setReference(e.target.value)}
                          placeholder="e.g. RTGS-88412"
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500"
                        />
                      </label>
                      <label className="block space-y-1.5">
                        <span className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                          Note (Optional)
                        </span>
                        <input
                          type="text"
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          placeholder="Any details about this transfer"
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500"
                        />
                      </label>
                    </div>
                  )}

                  {activeTab === 'raise_dispute' && (
                    <label className="block space-y-1.5">
                      <span className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                        Describe the Issue / Discrepancy
                      </span>
                      <textarea
                        rows={3}
                        required
                        value={disputeReason}
                        onChange={(e) => setDisputeReason(e.target.value)}
                        placeholder="e.g. Missing PO reference, quantity mismatch on line item 2, or waiting on credit note..."
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500"
                      />
                    </label>
                  )}

                  {activeTab === 'report_paid' && (
                    <label className="block space-y-1.5">
                      <span className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                        Note (Optional)
                      </span>
                      <input
                        type="text"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="e.g. Paid via HDFC corporate NEFT"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500"
                      />
                    </label>
                  )}

                  {/* File Attachment Dropzone (available on all tabs; required on Upload Proof) */}
                  <div className="space-y-1.5">
                    <span className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5">
                      <Paperclip className="w-3.5 h-3.5 text-zinc-400" />
                      <span>
                        {activeTab === 'upload_proof'
                          ? 'Upload Payment Proof (PDF, PNG, JPG · max 5 MB)'
                          : 'Attach Proof / Supporting Document (Optional · PDF, PNG, JPG · max 5 MB)'}
                      </span>
                    </span>
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-dashed border-slate-300 dark:border-zinc-700 text-xs font-semibold text-zinc-700 dark:text-zinc-300 hover:border-purple-500 hover:text-purple-600 dark:hover:text-purple-300 transition-colors cursor-pointer bg-slate-50/50 dark:bg-zinc-900/40">
                        <Upload className="w-4 h-4" />
                        <span>{proofAttachment ? 'Replace file' : 'Choose file'}</span>
                        <input
                          type="file"
                          accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                          onChange={handleFileChange}
                          className="hidden"
                        />
                      </label>
                      {proofAttachment && (
                        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-700 dark:text-emerald-300">
                          <FileCheck2 className="w-3.5 h-3.5" />
                          <span className="truncate max-w-[220px]">{proofAttachment.fileName}</span>
                          <button
                            type="button"
                            onClick={() => setProofAttachment(null)}
                            className="text-zinc-500 hover:text-rose-500 ml-1 cursor-pointer"
                          >
                            Remove
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 dark:border-zinc-800">
                    <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      {activeTab === 'report_paid'
                        ? 'Submitting pauses automated reminders for 3 days while bank credit is confirmed.'
                        : activeTab === 'will_pay'
                          ? 'Automated nudges adjust to your committed payment date.'
                          : activeTab === 'raise_dispute'
                            ? 'Outreach pauses immediately until the issue is reviewed.'
                            : 'Reminders pause for 3 days once your proof is attached.'}
                    </span>

                    <button
                      type="submit"
                      disabled={submitting}
                      className="px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold text-white bg-gradient-to-r from-purple-600 to-indigo-600 hover:opacity-95 shadow-md shadow-purple-600/25 transition-all cursor-pointer disabled:opacity-50 inline-flex items-center gap-2"
                    >
                      {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>
                        {activeTab === 'report_paid'
                          ? 'Confirm I Have Paid'
                          : activeTab === 'will_pay'
                            ? 'Save Payment Commitment'
                            : activeTab === 'upload_proof'
                              ? 'Upload Payment Proof'
                              : 'Submit Issue & Pause Reminders'}
                      </span>
                    </button>
                  </div>
                </form>
              </section>
            )}

            {/* Channel Opt-Out Preferences */}
            <section className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#0D0E15] p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-zinc-900 dark:text-white flex items-center gap-2">
                    <BellOff className="w-4 h-4 text-purple-500" />
                    <span>Communication Channel Preferences</span>
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                    Choose which reminder channels you want to opt out of across your open invoices with{' '}
                    {vendor?.companyName || 'this vendor'}.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleSaveChannelPreferences}
                  disabled={savingPrefs}
                  className="px-4 py-2 rounded-xl text-xs font-semibold border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200 hover:border-purple-500 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                >
                  {savingPrefs ? 'Saving…' : 'Save Preferences'}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  {
                    id: 'email' as PortalChannel,
                    label: 'Email Reminders',
                    icon: Mail,
                  },
                  {
                    id: 'whatsapp' as PortalChannel,
                    label: 'WhatsApp Messages',
                    icon: WhatsAppLogo,
                  },
                  {
                    id: 'voice' as PortalChannel,
                    label: 'Automated Voice Calls',
                    icon: PhoneCall,
                  },
                ].map(({ id, label, icon: Icon }) => {
                  const isOptedOut = optedOutChannels.includes(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => toggleChannelOptOut(id)}
                      className={`p-3.5 rounded-xl border text-left flex items-center justify-between gap-3 transition-all cursor-pointer ${
                        isOptedOut
                          ? 'border-amber-400/60 bg-amber-50/70 dark:bg-amber-500/10'
                          : 'border-slate-200 dark:border-zinc-800 bg-slate-50/40 dark:bg-zinc-900/40'
                      }`}
                    >
                      <span className="flex items-center gap-2 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{label}</span>
                      </span>
                      <span
                        className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full ${
                          isOptedOut
                            ? 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
                            : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        }`}
                      >
                        {isOptedOut ? 'Opted Out' : 'Enabled'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
};
