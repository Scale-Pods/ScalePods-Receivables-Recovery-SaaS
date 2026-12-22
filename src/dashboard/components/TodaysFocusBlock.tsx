import React from 'react';
import {
  Check,
  Lock,
  ArrowRight,
  CopyCheck,
  Trash2,
} from 'lucide-react';
import { FocusItem, PlanTier } from '../types/dashboard';
import { formatMoney } from '../utils/formatters';
import { CompanyAvatar } from './CompanyAvatar';
import type { DuplicateComparisonSnapshot } from '../../lib/dashboardDb';

interface TodaysFocusBlockProps {
  items: FocusItem[];
  planTier: PlanTier;
  currency?: string;
  resolvingItemId?: string | null;
  onActionClick: (item: FocusItem, actionKey: string) => void;
  onUpgradePrompt: () => void;
  onViewDetails: (item: FocusItem) => void;
}

export const TodaysFocusBlock: React.FC<TodaysFocusBlockProps> = ({
  items,
  planTier,
  currency = 'INR',
  resolvingItemId = null,
  onActionClick,
  onUpgradePrompt,
  onViewDetails,
}) => {
  const isLocked = planTier === 'free' || planTier === 'basic';
  const duplicateItems = items.filter((item) => item.type === 'duplicate_review');
  const isCustomerSubmittedItem = (item: FocusItem) =>
    item.type === 'payment_confirmation' ||
    item.type === 'dispute' ||
    Boolean(item.details?.isCustomerAction);
  const customerItems = items.filter((item) => item.type !== 'duplicate_review' && isCustomerSubmittedItem(item));
  const standardItems = items.filter((item) => item.type !== 'duplicate_review' && !isCustomerSubmittedItem(item));

  const renderStandardOrCustomerRow = (item: FocusItem) => (
    <div
      key={item.id}
      className="py-3.5 first:pt-1 last:pb-1 flex flex-col md:flex-row md:items-center justify-between gap-3"
    >
      {/* Left Info with Company Avatar */}
      <div className="flex items-start gap-3 flex-1 min-w-0">
        <CompanyAvatar name={item.company} size="sm" className="mt-0.5" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <span className={`text-[10px] font-mono font-semibold px-2 py-0.5 rounded border ${getBadgeStyle(item.badgeVariant)}`}>
              {item.badgeText}
            </span>
            <span className="text-xs font-semibold font-mono text-zinc-900 dark:text-white">
              {formatMoney(item.amount, currency)}
            </span>
            <span className="text-zinc-400">•</span>
            <span className="text-xs text-zinc-700 dark:text-zinc-300 font-medium truncate">
              {item.customerName} ({item.company})
            </span>
            <span className="text-zinc-400 font-mono text-[10px] hidden sm:inline">
              • {item.invoiceId}
            </span>
          </div>

          <p className="text-xs text-zinc-600 dark:text-zinc-300 font-normal leading-relaxed">
            {item.description}
          </p>
        </div>
      </div>

      {/* Right Actions */}
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {item.details?.hasProofFile &&
          item.actionPrimary.actionKey !== 'view_wire_slip' &&
          item.actionSecondary?.actionKey !== 'view_wire_slip' && (
            <button
              onClick={() => onActionClick(item, 'view_wire_slip')}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 bg-white dark:bg-transparent transition-colors shadow-xs"
            >
              View Proof
            </button>
          )}

        {item.actionSecondary && (
          <button
            onClick={() => onActionClick(item, item.actionSecondary!.actionKey)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white border border-slate-200 dark:border-zinc-700 bg-white dark:bg-transparent hover:bg-slate-50 dark:hover:bg-zinc-800 transition-colors shadow-xs"
          >
            {item.actionSecondary.label}
          </button>
        )}

        <button
          onClick={() => onActionClick(item, item.actionPrimary.actionKey)}
          className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-100 transition-colors shadow-xs"
        >
          {item.actionPrimary.label}
        </button>

        <button
          onClick={() => onViewDetails(item)}
          className="p-1.5 text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors"
          title="View details"
        >
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );

  const getBadgeStyle = (variant: FocusItem['badgeVariant']) => {
    switch (variant) {
      case 'amber':
        return 'text-amber-800 dark:text-amber-400 bg-amber-50 dark:bg-amber-500/10 border-amber-200/80 dark:border-amber-500/20';
      case 'rose':
        return 'text-rose-800 dark:text-rose-400 bg-rose-50 dark:bg-rose-500/10 border-rose-200/80 dark:border-rose-500/20';
      case 'emerald':
        return 'text-emerald-800 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200/80 dark:border-emerald-500/20';
      case 'purple':
      default:
        return 'text-purple-800 dark:text-zinc-300 bg-purple-50 dark:bg-zinc-800 border-purple-200/80 dark:border-zinc-700';
    }
  };

  const renderSnapshotCard = (
    heading: string,
    snapshot: DuplicateComparisonSnapshot | null | undefined,
    fallbackBadge: string,
    isNew: boolean
  ) => (
    <div
      className={`rounded-xl border p-3.5 ${
        isNew
          ? 'border-amber-300/80 dark:border-amber-500/30 bg-amber-50/50 dark:bg-amber-500/[0.06]'
          : 'border-slate-200/90 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60'
      }`}
    >
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-600 dark:text-zinc-300">
          {heading}
        </span>
        <span
          className={`text-[10px] font-mono font-medium px-2 py-0.5 rounded border ${
            isNew
              ? 'text-amber-800 dark:text-amber-300 bg-amber-100/80 dark:bg-amber-500/15 border-amber-300/80 dark:border-amber-500/30'
              : 'text-zinc-700 dark:text-zinc-300 bg-white dark:bg-zinc-800 border-slate-200 dark:border-zinc-700'
          }`}
        >
          {fallbackBadge}
        </span>
      </div>

      {snapshot ? (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
          <div className="col-span-2">
            <dt className="text-[10px] text-zinc-500 dark:text-zinc-400">Company</dt>
            <dd className="font-medium text-zinc-900 dark:text-white truncate">{snapshot.company}</dd>
          </div>
          <div>
            <dt className="text-[10px] text-zinc-500 dark:text-zinc-400">Invoice #</dt>
            <dd className="font-mono font-semibold text-zinc-900 dark:text-white truncate">
              {snapshot.invoiceNumber}
            </dd>
          </div>
          <div>
            <dt className="text-[10px] text-zinc-500 dark:text-zinc-400">Amount</dt>
            <dd className="font-mono font-semibold text-zinc-900 dark:text-white">
              {formatMoney(snapshot.amount, snapshot.currency || currency)}
            </dd>
          </div>
          <div>
            <dt className="text-[10px] text-zinc-500 dark:text-zinc-400">GSTIN</dt>
            <dd className="font-mono text-zinc-700 dark:text-zinc-300 truncate">
              {snapshot.gstin || '—'}
            </dd>
          </div>
          <div>
            <dt className="text-[10px] text-zinc-500 dark:text-zinc-400">Due Date</dt>
            <dd className="font-mono text-zinc-700 dark:text-zinc-300">
              {snapshot.dueDate || '—'}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-xs text-zinc-500 dark:text-zinc-400 py-2">
          Original matching invoice is no longer in the ledger. You can still keep or remove this uploaded copy.
        </p>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      {duplicateItems.length > 0 && (
        <section id="duplicate-reviews">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-white flex items-center gap-2">
              <CopyCheck className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <span>Duplicate Invoice Reviews</span>
              <span className="text-xs font-mono font-normal text-zinc-500 dark:text-zinc-400">
                ({duplicateItems.length})
              </span>
            </h2>
          </div>

          <div className="space-y-4">
            {duplicateItems.map((item) => {
              const existingSnap = item.details?.existingInvoiceSnapshot as
                | DuplicateComparisonSnapshot
                | null
                | undefined;
              const newSnap = item.details?.newInvoiceSnapshot as
                | DuplicateComparisonSnapshot
                | undefined;
              const hasExisting = Boolean(item.details?.existingInvoiceId || existingSnap?.id);
              const isResolving = resolvingItemId === item.id;

              return (
                <div key={item.id} className="dashboard-card p-4 sm:p-5 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <CompanyAvatar name={item.company} size="sm" className="mt-0.5" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap mb-1">
                          <span
                            className={`text-[10px] font-mono font-semibold px-2 py-0.5 rounded border ${getBadgeStyle(
                              item.badgeVariant
                            )}`}
                          >
                            {item.badgeText}
                          </span>
                          <span className="text-xs font-semibold font-mono text-zinc-900 dark:text-white">
                            {item.invoiceId}
                          </span>
                          <span className="text-zinc-400">•</span>
                          <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 truncate">
                            {item.company}
                          </span>
                        </div>
                        <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
                          {item.description}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onViewDetails(item)}
                      className="p-1.5 text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors shrink-0 cursor-pointer"
                      title="View invoice details"
                    >
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {renderSnapshotCard(
                      'Existing Invoice',
                      existingSnap,
                      existingSnap?.status ? String(existingSnap.status).toUpperCase() : 'EXISTING',
                      false
                    )}
                    {renderSnapshotCard(
                      'Newly Uploaded Invoice',
                      newSnap || {
                        id: item.details?.newInvoiceId,
                        invoiceNumber: item.invoiceId,
                        company: item.company,
                        amount: item.amount,
                        currency,
                      },
                      'PENDING REVIEW',
                      true
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1 border-t border-slate-100 dark:border-zinc-800/80">
                    <button
                      type="button"
                      disabled={isResolving}
                      onClick={() => onActionClick(item, 'duplicate_keep_existing')}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30 bg-rose-50/80 dark:bg-rose-500/10 hover:bg-rose-100 dark:hover:bg-rose-500/20 transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{hasExisting ? 'Keep Existing & Remove New' : 'Remove Uploaded Invoice'}</span>
                    </button>

                    {hasExisting && (
                      <button
                        type="button"
                        disabled={isResolving}
                        onClick={() => onActionClick(item, 'duplicate_keep_new')}
                        className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        Keep New & Remove Existing
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isResolving}
                      onClick={() => onActionClick(item, 'duplicate_keep_both')}
                      className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-100 transition-colors shadow-xs cursor-pointer disabled:opacity-50"
                    >
                      {isResolving ? 'Updating...' : hasExisting ? 'Keep Both Invoices' : 'Keep & Activate Invoice'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {customerItems.length > 0 && (
        <section id="customer-submissions" className="mb-8">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-white flex items-center gap-2">
              <span>Customer Portal Submissions</span>
              <span className="text-xs font-mono font-normal text-zinc-400">
                ({customerItems.length})
              </span>
            </h2>
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Payment proofs, commitments &amp; disputes submitted by buyers
            </span>
          </div>

          <div className="dashboard-card p-4 sm:p-5">
            <div className="divide-y divide-slate-100 dark:divide-zinc-800/80">
              {customerItems.map(renderStandardOrCustomerRow)}
            </div>
          </div>
        </section>
      )}

      <section id="todays-focus" className="mb-8">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-white flex items-center gap-2">
            <span>Today's Focus</span>
            <span className="text-xs font-mono font-normal text-zinc-400">
              ({standardItems.length})
            </span>
          </h2>
        </div>

        <div className={`dashboard-card relative p-4 sm:p-5 ${isLocked ? 'min-h-[240px]' : ''}`}>
          {/* Tier Lock State */}
          {isLocked && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-zinc-900/70 dark:bg-black/80 backdrop-blur-sm p-6 text-center rounded-2xl">
              <div className="w-10 h-10 rounded-xl bg-zinc-800 text-white flex items-center justify-center mb-2.5">
                <Lock className="w-4 h-4" />
              </div>
              <h3 className="text-sm font-semibold text-white mb-1">
                Today's Focus is included in Growth & Enterprise
              </h3>
              <p className="text-xs text-zinc-300 max-w-sm mb-3">
                One-tap clearance stream for payment approvals, dispute holds, and broken promise escalations.
              </p>
              <button
                onClick={onUpgradePrompt}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-white text-zinc-900 hover:bg-zinc-100 transition-colors flex items-center gap-1.5"
              >
                <span>Preview Growth Tier</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {standardItems.length === 0 ? (
            <div className="py-8 text-center text-zinc-500 dark:text-zinc-400 text-xs">
              <Check className="w-5 h-5 mx-auto text-emerald-500 mb-2" />
              <p className="font-medium text-zinc-900 dark:text-white">All caught up</p>
              <p className="mt-0.5">No pending owner approvals or escalations right now.</p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-zinc-800/80">
              {standardItems.map(renderStandardOrCustomerRow)}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
