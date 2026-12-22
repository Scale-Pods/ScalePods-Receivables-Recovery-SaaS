import React, { useMemo } from 'react';
import { AlertCircle, CalendarClock, CheckCircle2, Clock3, FileCheck2, Gavel, Handshake } from 'lucide-react';
import type { Invoice, PaymentRecord } from '../types/dashboard';
import { formatMoney } from '../utils/formatters';
import { isClosedInvoice } from '../utils/peakStats';

interface CourseDesignCardsPanelProps {
  invoices: Invoice[];
  payments: PaymentRecord[];
  currency?: string;
}

function parseDate(value?: string | null): Date | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  const date = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatCardDate(value?: string | null): string {
  const date = parseDate(value);
  if (!date) return 'No date set';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
  }).format(date);
}

function firstDate(
  invoices: Invoice[],
  pick: (invoice: Invoice) => string | null | undefined
): string | undefined {
  return invoices
    .map(pick)
    .map((value) => parseDate(value))
    .filter((date): date is Date => date !== null)
    .sort((a, b) => a.getTime() - b.getTime())[0]
    ?.toISOString();
}

function sumAmount(invoices: Invoice[]): number {
  return invoices.reduce((sum, invoice) => sum + (Number(invoice.amount) || 0), 0);
}

type AttentionItem = {
  id: string;
  label: string;
  value: string;
  meta: string;
  icon: React.ReactNode;
  tone: string;
};

export function CourseDesignCardsPanel({ invoices, payments, currency = 'INR' }: CourseDesignCardsPanelProps) {
  const items = useMemo<AttentionItem[]>(() => {
    const activeInvoices = invoices.filter((invoice) => !isClosedInvoice(invoice));

    const promisedInvoices = activeInvoices.filter(
      (invoice) => invoice.status === 'promise' || Boolean(invoice.promisedDate)
    );
    const flaggedInvoices = activeInvoices.filter(
      (invoice) => invoice.hasDispute || invoice.hasTicket
    );

    const pendingPaymentKeys = new Set(
      payments
        .filter((payment) => payment.status === 'pending')
        .flatMap((payment) => [payment.invoiceId, payment.invoiceNumber])
        .filter(Boolean)
    );
    const proofReviewInvoices = activeInvoices.filter(
      (invoice) =>
        invoice.hasProofFile ||
        pendingPaymentKeys.has(invoice.id) ||
        pendingPaymentKeys.has(invoice.invoiceNumber)
    );

    const stageOrder: Invoice['currentStage'][] = [
      'Executive/Legal Hold',
      'Executive Hold',
      'Escalation',
      'Firm',
      'Friendly',
    ];
    const targetStage =
      stageOrder.find((stage) => activeInvoices.some((invoice) => invoice.currentStage === stage)) ??
      'Friendly';
    const stageInvoices = activeInvoices.filter((invoice) => invoice.currentStage === targetStage);

    return [
      {
        id: 'promises',
        label: 'Promises to track',
        value: `${promisedInvoices.length}`,
        meta: `${formatMoney(sumAmount(promisedInvoices), currency, { compact: true })} · ${formatCardDate(firstDate(promisedInvoices, (i) => i.promisedDate))}`,
        icon: <Handshake className="h-4 w-4" />,
        tone: 'text-violet-600 bg-violet-50 dark:text-violet-300 dark:bg-violet-500/10',
      },
      {
        id: 'disputes',
        label: 'Disputes & tickets',
        value: `${flaggedInvoices.length}`,
        meta: `${formatMoney(sumAmount(flaggedInvoices), currency, { compact: true })} flagged`,
        icon: <Gavel className="h-4 w-4" />,
        tone: 'text-amber-600 bg-amber-50 dark:text-amber-300 dark:bg-amber-500/10',
      },
      {
        id: 'proofs',
        label: 'Proofs to review',
        value: `${proofReviewInvoices.length}`,
        meta: `${formatMoney(sumAmount(proofReviewInvoices), currency, { compact: true })} awaiting review`,
        icon: <FileCheck2 className="h-4 w-4" />,
        tone: 'text-blue-600 bg-blue-50 dark:text-blue-300 dark:bg-blue-500/10',
      },
      {
        id: 'stage',
        label: 'Top cadence stage',
        value: `${stageInvoices.length}`,
        meta: `${targetStage} · ${formatMoney(sumAmount(stageInvoices), currency, { compact: true })}`,
        icon: <Clock3 className="h-4 w-4" />,
        tone: 'text-slate-600 bg-slate-100 dark:text-slate-300 dark:bg-white/10',
      },
    ];
  }, [invoices, payments, currency]);

  const activeCount = invoices.filter((invoice) => !isClosedInvoice(invoice)).length;
  const needsAttention = items.reduce((sum, item) => sum + (Number(item.value) || 0), 0);

  return (
    <section aria-label="Needs attention summary" className="dashboard-card p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-amber-700 dark:border-amber-400/20 dark:bg-amber-500/10 dark:text-amber-200">
            <AlertCircle className="h-3.5 w-3.5" />
            Needs attention
          </div>
          <h2 className="mt-2 text-lg font-semibold tracking-tight text-slate-900 dark:text-white sm:text-xl">
            Action summary
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            Key follow-ups from the live ledger.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">
          <span className="font-semibold text-slate-900 dark:text-white">{activeCount}</span> active
        </span>
      </div>

      <div className="mt-4 space-y-3">
        {items.map((item) => (
          <div
            key={item.id}
            className="flex items-center gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-3 dark:border-white/10 dark:bg-white/[0.03]"
          >
            <div className={`flex h-9 w-9 flex-none items-center justify-center rounded-lg ${item.tone}`}>
              {item.icon}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{item.label}</p>
                <span className="text-sm font-semibold tabular-nums text-slate-900 dark:text-white">{item.value}</span>
              </div>
              <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">{item.meta}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-3 py-2.5 text-xs text-emerald-800 dark:border-emerald-400/20 dark:bg-emerald-500/10 dark:text-emerald-200">
        <CheckCircle2 className="h-4 w-4 flex-none" />
        <span>{needsAttention === 0 ? 'No urgent follow-ups right now.' : `${needsAttention} items across follow-up queues.`}</span>
      </div>
    </section>
  );
}

export default CourseDesignCardsPanel;
