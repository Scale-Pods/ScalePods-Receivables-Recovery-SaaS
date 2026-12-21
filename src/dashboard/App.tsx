import React, { useState, useEffect } from 'react';
import confetti from 'canvas-confetti';
import { 
  mockBusinessEntities, 
  mockKeyMetrics, 
  mockAgeingBuckets
} from './data/mockData';
import { 
  ChannelType,
  PlanTier, 
  AgeingBucketId, 
  Invoice, 
  InvoiceStatus,
  CustomerProfile, 
  CustomerRiskTier,
  CadenceIntensity,
  FocusItem,
  BusinessEntity,
  PaymentRecord,
  PaymentTranche,
  PaymentType,
  MarkPaidConfirmation
} from './types/dashboard';

import { 
  loadDashboardData, 
  recordPaymentInDb, 
  recordPartialPaymentInDb,
  saveInvoiceInDb, 
  addInvoiceToDb, 
  saveCustomerInDb, 
  syncFocusItemsInDb,
  syncInvoicesInLocalCache,
  recoveryRowsToCustomers,
  buildDuplicateFocusItem,
  isDuplicateEscalation,
  findMatchingDuplicateInvoice,
  formatManualDuplicateEscalation
} from '../lib/dashboardDb';

import { Sidebar, ActiveTab } from './components/Sidebar';
import { TopNavbar } from './components/Header';
import { ThreeQuestionsBar } from './components/ThreeQuestionsBar';
import { PeakStatsPanel } from './components/PeakStatsPanel';
import { CourseDesignCardsPanel } from './components/CourseDesignCardsPanel';
import { TodaysFocusBlock } from './components/TodaysFocusBlock';
import { KeyNumbersBlock } from './components/KeyNumbersBlock';
import { AgeingBucketsBlock } from './components/AgeingBucketsBlock';
import { StagesAndChannelsBlock } from './components/StagesAndChannelsBlock';
import { LedgerTableBlock } from './components/LedgerTableBlock';
import { ForecastAndTeamBlock } from './components/ForecastAndTeamBlock';
import { SequenceEngineBlock } from './components/SequenceEngineBlock';
import { InvoiceIntakeBlock } from './components/InvoiceIntakeBlock';
import { PlanSettingsModal } from './components/PlanSettingsModal';
import { fetchProofDownloadUrl } from '../lib/customerPortal';
import { ChannelSetupModal } from './components/ChannelSetupModal';
import { AI_SETUP_EVENT } from '../lib/aiCredentials';
import { calculateQuotaUsage } from './utils/quota';
import { TimelineDrawer } from './components/TimelineDrawer';
import { ProofModal } from './components/ProofModal';
import { PauseModal, ChangeBucketModal, AnswerTicketModal } from './components/ActionModals';
import { MarkPaidModal } from './components/MarkPaidModal';
import { Sun, Moon, LogOut } from 'lucide-react';
import { CustomerRiskModal } from './components/CustomerRiskModal';
import { NotificationToast, ToastMessage } from './components/NotificationToast';
import { formatMoney } from './utils/formatters';
import { getCurrencyCode, getCurrencySymbol } from '../lib/currency';
import { convertCurrencyAmount, fetchLiveExchangeRates, revalueOpenForeignInvoices } from '../lib/fxRates';
import type { ChannelTelemetryMap } from './utils/pipelineAnalytics.mjs';
import { AccountProfileView } from './components/AccountProfileView';
import { UserAccount } from '../types/auth';
import {
  resolveDuplicateInvoice,
  type DuplicateResolutionDecision,
  type InvoiceApprovalResult,
} from '../lib/invoiceWorkflow';
import {
  buildQuotaMap,
  fetchPlanLimits,
  formatPlanName,
  getPlanRow,
  type DynamicPlanQuota,
  type PlanLimitRow,
} from '../lib/planLimits';
import { applyVoiceQuotaToCaps, capabilitiesFromPlanRow } from '../lib/sequencePresets';
import {
  computeDeterministicRisk,
  getRiskTierFromScore,
  recommendSequenceForRiskScore,
} from '../lib/riskScoring.mjs';
import { getInvoiceSequenceType } from '../lib/sequenceType';
import { TAB_ROUTES, tabFromPath } from './routes';
import { MeshDriftShader } from '@/components/ui/mesh-drift-shader';

export interface DashboardViewProps {
  currentUser?: UserAccount | null;
  onUserUpdated?: (account: UserAccount) => void;
  onSignOut?: () => void;
  onSwitchToLanding?: () => void;
  onOpenUpgrade?: () => void;
  isDark?: boolean;
  setIsDark?: (dark: boolean) => void;
}

export function DashboardView({
  currentUser,
  onUserUpdated,
  onSignOut,
  onSwitchToLanding,
  onOpenUpgrade,
  isDark: propIsDark,
  setIsDark: propSetIsDark,
}: DashboardViewProps = {}) {
  // Theme state
  const [internalDark, setInternalDark] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('recovr_theme');
      if (saved) return saved === 'dark';
    } catch {}
    return true;
  });

  const isDark = propIsDark !== undefined ? propIsDark : internalDark;
  const setIsDark = (val: boolean) => {
    if (propSetIsDark) {
      propSetIsDark(val);
    } else {
      setInternalDark(val);
    }
    try {
      localStorage.setItem('recovr_theme', val ? 'dark' : 'light');
    } catch {}
  };

  // Active Tab: 'overview' | 'focus' | 'ledger' | 'intake' | 'sequence' | 'forecast'
  // Flat deep links like /ledger open straight into the matching tab.
  const [activeTab, setActiveTab] = useState<ActiveTab>(() =>
    typeof window === 'undefined' ? 'overview' : tabFromPath(window.location.pathname)
  );

  const navigateToTab = (tab: ActiveTab) => {
    setActiveTab(tab);
    if (typeof window === 'undefined') return;
    const route = TAB_ROUTES[tab];
    if (tabFromPath(window.location.pathname) !== tab) {
      window.history.pushState({ view: 'dashboard', tab }, '', route);
    }
  };

  // Browser back/forward should switch tabs too.
  useEffect(() => {
    const syncTabFromUrl = () => setActiveTab(tabFromPath(window.location.pathname));
    window.addEventListener('popstate', syncTabFromUrl);
    return () => window.removeEventListener('popstate', syncTabFromUrl);
  }, []);

  // Plan Tier simulator (Free, Basic, Growth, Enterprise) — syncs with user account
  const [planTier, setPlanTier] = useState<PlanTier>(
    (currentUser?.planTier as PlanTier) || 'free'
  );
  const accountCurrency = getCurrencyCode(currentUser?.currency, 'INR');
  const accountCurrencySymbol = getCurrencySymbol(accountCurrency, '₹');

  useEffect(() => {
    if (currentUser?.planTier) {
      setPlanTier(currentUser.planTier as PlanTier);
    }
  }, [currentUser?.planTier]);

  const [proofSignedUrl, setProofSignedUrl] = useState<string | null>(null);

  // Plan Settings Modal
  const [isPlanSettingsOpen, setIsPlanSettingsOpen] = useState<boolean>(false);

  // Outreach Channel Setup Modal (AI, Call, Email, WhatsApp)
  const [isChannelSetupOpen, setIsChannelSetupOpen] = useState<boolean>(false);

  // Invoice intake / other screens can request the setup modal (e.g. when AI
  // credentials are missing and the uploader is locked).
  useEffect(() => {
    const openSetup = () => setIsChannelSetupOpen(true);
    window.addEventListener(AI_SETUP_EVENT, openSetup);
    return () => window.removeEventListener(AI_SETUP_EVENT, openSetup);
  }, []);

  // Dynamic entities list customized for user's company
  const entities = React.useMemo(() => {
    if (!currentUser?.companyName) return mockBusinessEntities;
    return [
      {
        id: 'ent-user-company',
        name: `${currentUser.companyName} (Main Ledger)`,
        region: 'India (Consolidated)',
        currency: accountCurrencySymbol,
        totalOutstanding: 4285000,
        recoveredThisMonth: 924000,
        collectionRate: 78.4,
      },
      ...mockBusinessEntities.slice(1),
    ];
  }, [currentUser?.companyName, accountCurrencySymbol]);

  // Business Entity
  const [selectedEntity, setSelectedEntity] = useState<BusinessEntity>(entities[0]);

  useEffect(() => {
    setSelectedEntity(entities[0]);
  }, [entities]);

  // Main data states (populated and persisted exclusively in database)
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [customers, setCustomers] = useState<Record<string, CustomerProfile>>({});
  const [focusItems, setFocusItems] = useState<FocusItem[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [channelTelemetry, setChannelTelemetry] = useState<ChannelTelemetryMap | null>(null);
  const [selectedBucket, setSelectedBucket] = useState<AgeingBucketId>('all');
  const [keyMetrics] = useState(mockKeyMetrics);
  const [isCloudDb, setIsCloudDb] = useState<boolean>(false);
  const [isDbLoading, setIsDbLoading] = useState<boolean>(true);
  const [resolvingDuplicateId, setResolvingDuplicateId] = useState<string | null>(null);

  // Load live data from Database (Supabase Cloud or Local Persistent DB)
  useEffect(() => {
    let isMounted = true;
    async function initDb() {
      setIsDbLoading(true);
      try {
        const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
        const userEmail = currentUser?.email;
        const res = await loadDashboardData(userId, planTier, userEmail, accountCurrency);
        if (isMounted) {
          let loadedInvoices = res.invoices || [];
          const loadedCustomers = { ...(res.customers || {}) };
          let loadedFocus = res.focusItems || [];

          const hasOpenForeignInvoices = loadedInvoices.some((inv: Invoice) => {
            if (inv.status === 'paid' || inv.currentStage === 'Done') return false;
            const displayCode = getCurrencyCode(inv.currency, accountCurrency);
            const origCode = inv.originalCurrencyCode
              ? getCurrencyCode(inv.originalCurrencyCode, displayCode)
              : displayCode;
            return origCode !== accountCurrency || displayCode !== accountCurrency;
          });

          if (hasOpenForeignInvoices) {
            try {
              const snapshot = await fetchLiveExchangeRates();
              const revalued = revalueOpenForeignInvoices(loadedInvoices, accountCurrency, snapshot.rates);
              if (revalued.updatedCount > 0) {
                loadedInvoices = revalued.invoices;
                const amountByInvNo = new Map<string, number>();
                for (const inv of loadedInvoices) {
                  if (inv.status !== 'paid' && inv.currentStage !== 'Done' && inv.invoiceNumber) {
                    amountByInvNo.set(inv.invoiceNumber, inv.amount);
                  }
                }
                loadedFocus = loadedFocus.map((item: FocusItem) =>
                  amountByInvNo.has(item.invoiceId)
                    ? { ...item, amount: amountByInvNo.get(item.invoiceId)! }
                    : item
                );
                for (const [custId, cust] of Object.entries(loadedCustomers)) {
                  const custOpenTotal = loadedInvoices
                    .filter((inv: Invoice) => inv.customerId === custId && inv.status !== 'paid' && inv.currentStage !== 'Done')
                    .reduce((sum: number, inv: Invoice) => sum + Number(inv.amount || 0), 0);
                  const hasCustInvoices = loadedInvoices.some((inv: Invoice) => inv.customerId === custId);
                  if (hasCustInvoices) {
                    loadedCustomers[custId] = {
                      ...cust,
                      totalOutstanding: Math.round((custOpenTotal + Number.EPSILON) * 100) / 100,
                    };
                  }
                }
              }
            } catch (fxErr) {
              console.warn('Daily FX revaluation skipped:', fxErr);
            }
          }

          setInvoices(loadedInvoices);
          setCustomers(loadedCustomers);
          
          // Approvals only contain rows that have a value in recovery_outreach."Escalation"
          const escalationInvoiceNumbers = new Set(
            loadedInvoices.filter((inv: Invoice) => Boolean(inv.escalation)).map((inv: Invoice) => inv.invoiceNumber)
          );
          const escalationInvoiceRowIds = new Set(
            loadedInvoices.filter((inv: Invoice) => Boolean(inv.escalation)).map((inv: Invoice) => String(inv.id))
          );
          const baseFocus = loadedFocus.filter((f: FocusItem) => {
            if (f.type === 'duplicate_review') {
              const targetId = f.details?.newInvoiceId ? String(f.details.newInvoiceId) : null;
              return targetId ? escalationInvoiceRowIds.has(targetId) : escalationInvoiceNumbers.has(f.invoiceId);
            }
            return f.type !== 'approval' || escalationInvoiceNumbers.has(f.invoiceId);
          });
          const existingRowKeys = new Set(
            baseFocus.map((f: FocusItem) =>
              f.details?.newInvoiceId ? `id:${String(f.details.newInvoiceId)}` : `inv:${f.invoiceId}`
            )
          );
          const escalationItems: FocusItem[] = loadedInvoices
            .filter(
              (inv: Invoice) =>
                Boolean(inv.escalation) &&
                !existingRowKeys.has(`id:${String(inv.id)}`) &&
                (!isDuplicateEscalation(inv.escalation) ? !existingRowKeys.has(`inv:${inv.invoiceNumber}`) : true)
            )
            .map((inv: Invoice) =>
              isDuplicateEscalation(inv.escalation)
                ? buildDuplicateFocusItem(inv, loadedInvoices)
                : {
                    id: `foc-esc-${inv.id}`,
                    type: 'approval' as const,
                    title: `Escalation Review: ${inv.customerCompany}`,
                    customerName: inv.customerName,
                    company: inv.customerCompany,
                    invoiceId: inv.invoiceNumber,
                    amount: inv.amount,
                    badgeText: 'Escalation Approval',
                    badgeVariant: 'amber' as const,
                    description: `Escalation flagged: ${inv.escalation}. Requires owner approval before the next recovery step.`,
                    actionPrimary: {
                      label: 'Approve & Send',
                      actionKey: 'human_approval',
                    },
                    actionSecondary: {
                      label: 'Pause Outreach',
                      actionKey: 'pause_invoice',
                    },
                    details: {
                      escalation: inv.escalation,
                    },
                  }
            );

          setFocusItems([...escalationItems, ...baseFocus]);
          setPayments(res.payments);
          setChannelTelemetry(res.channelTelemetry ?? null);
          setIsCloudDb(res.isCloud);
        }
      } catch (err) {
        console.error('Database load error:', err);
      } finally {
        if (isMounted) setIsDbLoading(false);
      }
    }
    initDb();
    return () => {
      isMounted = false;
    };
  }, [currentUser?.customer_uid, currentUser?.uid, currentUser?.id, currentUser?.email, planTier]);

  // Modals & Drawer states
  const [selectedInvoiceForTimeline, setSelectedInvoiceForTimeline] = useState<Invoice | null>(null);
  const [selectedInvoiceForMarkPaid, setSelectedInvoiceForMarkPaid] = useState<Invoice | null>(null);
  const [selectedInvoiceForProof, setSelectedInvoiceForProof] = useState<Invoice | null>(null);
  const [selectedInvoiceForPause, setSelectedInvoiceForPause] = useState<Invoice | null>(null);
  const [selectedInvoiceForBucket, setSelectedInvoiceForBucket] = useState<Invoice | null>(null);
  const [selectedInvoiceForTicket, setSelectedInvoiceForTicket] = useState<Invoice | null>(null);
  const [selectedCustomerForRisk, setSelectedCustomerForRisk] = useState<CustomerProfile | null>(null);

  // Toast notifications
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // Quota state (derived from recovery_plan_limits & live recovery_outreach telemetry)
  const [dynamicQuotas, setDynamicQuotas] = useState<Partial<Record<PlanTier, DynamicPlanQuota>>>({});
  const [planRows, setPlanRows] = useState<PlanLimitRow[]>([]);

  useEffect(() => {
    let cancelled = false;
    fetchPlanLimits(true).then((rows) => {
      if (!cancelled && rows.length) {
        setPlanRows(rows);
        setDynamicQuotas(buildQuotaMap(rows));
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const { voiceCallsUsed, preDueVoiceCallsUsed } = React.useMemo(() => {
    let total = 0;
    let preDue = 0;
    for (const inv of invoices) {
      if (inv.voiceCallsSent !== undefined) {
        total += inv.voiceCallsSent;
        preDue += inv.preDueVoiceCallsSent ?? 0;
        continue;
      }
      if (inv.timeline) {
        for (const t of inv.timeline) {
          if (t.channel === 'voice' || t.type === 'voice_call') total += 1;
        }
      }
    }
    return { voiceCallsUsed: total, preDueVoiceCallsUsed: preDue };
  }, [invoices]);

  const quota = React.useMemo(() => {
    return calculateQuotaUsage(
      planTier,
      invoices.length,
      voiceCallsUsed,
      preDueVoiceCallsUsed,
      dynamicQuotas[planTier]
    );
  }, [planTier, invoices.length, voiceCallsUsed, preDueVoiceCallsUsed, dynamicQuotas]);

  const channelCapabilities = React.useMemo(() => {
    return applyVoiceQuotaToCaps(
      capabilitiesFromPlanRow(getPlanRow(planRows, planTier), planTier),
      quota.isVoiceLimitReached,
    );
  }, [planRows, planTier, quota.isVoiceLimitReached]);

  // Toggle dark class
  useEffect(() => {
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [isDark]);

  const addToast = (type: 'success' | 'info' | 'warning', title: string, message?: string) => {
    const newToast: ToastMessage = {
      id: `toast-${Date.now()}-${Math.random()}`,
      type,
      title,
      message,
    };
    setToasts((prev) => [...prev, newToast]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== newToast.id));
    }, 4000);
  };

  const removeToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  // Celebration Confetti
  const triggerConfetti = () => {
    confetti({
      particleCount: 60,
      spread: 60,
      origin: { y: 0.6 },
      colors: ['#FFFFFF', '#A1A1AA', '#10B981', '#F59E0B'],
    });
  };

  // Totals
  const totalOwed = invoices
    .filter((inv) => inv.status !== 'paid' && inv.currentStage !== 'Done')
    .reduce((sum, inv) => sum + inv.amount, 0);

  const totalOverdue = invoices
    .filter((inv) => inv.status !== 'paid' && inv.currentStage !== 'Done' && inv.daysOverdue > 0)
    .reduce((sum, inv) => sum + inv.amount, 0);

  // Active open invoice IDs/numbers
  const openInvoiceKeys = React.useMemo(() => new Set(
    invoices
      .filter((inv) => inv.status !== 'paid' && inv.currentStage !== 'Done')
      .flatMap((inv) => [inv.id, inv.invoiceNumber])
      .filter(Boolean)
  ), [invoices]);

  // Verified / Collected Payments (keeps explicit partial payments on open invoices, excludes phantom unflagged entries)
  const verifiedPaymentsList = React.useMemo(() => (
    payments.filter(
      (p) =>
        (p.status === 'verified' || !p.status) &&
        (Boolean(p.isPartial) ||
          (!openInvoiceKeys.has(p.invoiceId) && !openInvoiceKeys.has(p.invoiceNumber)))
    )
  ), [payments, openInvoiceKeys]);

  const paymentInvoiceKeys = new Set(
    verifiedPaymentsList.flatMap((p) => [p.invoiceId, p.invoiceNumber]).filter(Boolean)
  );

  const totalRecovered =
    verifiedPaymentsList.reduce((sum, p) => sum + (Number(p.amount) || 0), 0) +
    invoices
      .filter(
        (inv) =>
          (inv.status === 'paid' || inv.currentStage === 'Done') &&
          !paymentInvoiceKeys.has(inv.id) &&
          !paymentInvoiceKeys.has(inv.invoiceNumber)
      )
      .reduce((sum, inv) => sum + (Number(inv.amount) || 0), 0);

  // Active Debtor Accounts: COUNT(DISTINCT customer_company) from active overdue receivables
  const activeAccountsCount = React.useMemo(() => {
    const activeCompanies = new Set(
      invoices
        .filter((inv) => inv.status !== 'paid' && inv.currentStage !== 'Done' && inv.daysOverdue > 0)
        .map((inv) => (inv.customerCompany || inv.customerName || inv.customerId || '').trim().toLowerCase())
        .filter(Boolean)
    );
    return activeCompanies.size;
  }, [invoices]);

  // Today's touches count (scaled to active overdue accounts, 0 when clean)
  const touchesTodayCount = React.useMemo(() => {
    if (activeAccountsCount === 0) return 0;
    return Math.min(activeAccountsCount, 14);
  }, [activeAccountsCount]);

  // Ageing bucket stats recalculated dynamically
  const dynamicAgeingBuckets = mockAgeingBuckets.map((bucket) => {
    const bucketInvoices = invoices.filter(
      (inv) => inv.bucket === bucket.id && inv.status !== 'paid' && inv.currentStage !== 'Done'
    );
    const amount = bucketInvoices.reduce((sum, inv) => sum + inv.amount, 0);
    const count = bucketInvoices.length;
    const percentage = totalOwed > 0 ? Number(((amount / totalOwed) * 100).toFixed(1)) : 0;
    return {
      ...bucket,
      amount,
      customerCount: count,
      percentage,
    };
  });

  // Persists full or partial settlements once the owner confirms in MarkPaidModal.
  const completeMarkPaid = (invoice: Invoice, confirmation: MarkPaidConfirmation) => {
    const previousAmount = Math.max(0, Number(invoice.amount || 0));
    const previousPaid = Math.max(0, Number(invoice.paidAmount || 0));
    const requestedPaidNow = Math.max(0, Math.min(previousAmount, Number(confirmation.paidNow || 0)));
    const isFullSettlement =
      confirmation.mode === 'full' || requestedPaidNow >= previousAmount - 0.005;
    const paidNow = isFullSettlement
      ? previousAmount
      : Math.round((requestedPaidNow + Number.EPSILON) * 100) / 100;
    const remainingBalance = isFullSettlement
      ? 0
      : Math.max(0, Math.round((previousAmount - paidNow + Number.EPSILON) * 100) / 100);
    const cumulativePaid = Math.round((previousPaid + paidNow + Number.EPSILON) * 100) / 100;
    const nextPromisedDate = confirmation.promisedDate?.trim() || undefined;
    const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
    const userEmail = currentUser?.email;
    const settledAt = new Date().toISOString();
    const bankReference = invoice.proofFile?.bankReference || `UTR-${Date.now().toString().slice(-8)}`;
    const paymentId = `pay-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

    const baseHistory: PaymentTranche[] = invoice.paymentHistory?.length
      ? [...invoice.paymentHistory]
      : previousPaid > 0
        ? [
            {
              id: `pay-prior-${invoice.id}`,
              amount: previousPaid,
              paymentMethod: 'Prior Partial Payment',
              settledAt: invoice.dueDate || settledAt,
              isPartial: true,
            },
          ]
        : [];
    const newTranche: PaymentTranche | null =
      paidNow > 0
        ? {
            id: paymentId,
            amount: paidNow,
            paymentMethod: confirmation.paymentType,
            ...(confirmation.note ? { paymentNote: confirmation.note } : {}),
            bankReference,
            settledAt,
            isPartial: !isFullSettlement,
          }
        : null;
    const nextHistory = newTranche ? [...baseHistory, newTranche] : baseHistory;

    let updatedInv: Invoice = { ...invoice };

    if (isFullSettlement) {
      const scaledFullOriginal =
        invoice.originalAmount !== undefined && previousAmount > 0 && previousPaid > 0
          ? Math.round(
              (invoice.originalAmount * (cumulativePaid / previousAmount) + Number.EPSILON) * 100
            ) / 100
          : invoice.originalAmount;

      setInvoices((prev) =>
        prev.map((inv) => {
          if (inv.id !== invoice.id) return inv;
          const desc =
            previousPaid > 0
              ? `Final balance of ${formatMoney(paidNow, inv.currency)} received via ${confirmation.paymentType} (total collected: ${formatMoney(cumulativePaid, inv.currency)}). Invoice leaves ${inv.bucket.toUpperCase()} bucket.${confirmation.note ? ` Note: ${confirmation.note}` : ''}`
              : `Payment of ${formatMoney(paidNow, inv.currency)} received via ${confirmation.paymentType}. Invoice leaves ${inv.bucket.toUpperCase()} bucket.${confirmation.note ? ` Note: ${confirmation.note}` : ''}`;

          updatedInv = {
            ...inv,
            amount: cumulativePaid,
            paidAmount: cumulativePaid,
            paymentHistory: nextHistory,
            originalAmount: scaledFullOriginal,
            status: 'paid',
            currentStage: 'Done',
            promisedDate: undefined,
            pauseUntil: undefined,
            pauseReason: undefined,
            hasDispute: false,
            disputeReason: undefined,
            escalation: undefined,
            timeline: [
              {
                id: `t-${Date.now()}`,
                timestamp: settledAt,
                type: 'payment_verified',
                title: 'Payment Received — Leaves Bucket',
                description: desc,
              },
              ...inv.timeline,
            ],
          };
          return updatedInv;
        })
      );

      let updatedCust: CustomerProfile | undefined;
      setCustomers((prev) => {
        const cust = prev[invoice.customerId];
        if (!cust) return prev;
        if (cust.isLockedByOwner) {
          updatedCust = {
            ...cust,
            totalOutstanding: Math.max(0, Math.round((cust.totalOutstanding - paidNow + Number.EPSILON) * 100) / 100),
            totalPaidLifetime: cust.totalPaidLifetime + paidNow,
            lastUpdatedAfterPayment: `Payment of ${formatMoney(paidNow, invoice.currency)} received. Retained locked tier.`,
          };
        } else {
          const newScore = Math.min(100, cust.riskScore + 6);
          const newTier: CustomerRiskTier = newScore >= 80 ? 'reliable' : newScore >= 55 ? 'watch' : 'high_risk';
          const newCadence: CadenceIntensity = newTier === 'reliable' ? 'light' : newTier === 'watch' ? 'standard' : 'intensive';
          updatedCust = {
            ...cust,
            riskScore: newScore,
            riskTier: newTier,
            cadence: newCadence,
            totalOutstanding: Math.max(0, Math.round((cust.totalOutstanding - paidNow + Number.EPSILON) * 100) / 100),
            totalPaidLifetime: cust.totalPaidLifetime + paidNow,
            lastUpdatedAfterPayment: `Updated after ${formatMoney(paidNow, invoice.currency)} payment (+6 pts for payment clearance).`,
          };
        }
        return {
          ...prev,
          [invoice.customerId]: updatedCust,
        };
      });

      const paymentRecord: PaymentRecord = {
        id: paymentId,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        customerName: invoice.customerName,
        customerCompany: invoice.customerCompany,
        amount: paidNow,
        paymentMethod: confirmation.paymentType,
        paymentNote: confirmation.note || undefined,
        bankReference,
        proofUrl: invoice.proofFile?.filename,
        status: 'verified',
        settledAt,
      };

      setPayments((prev) => [paymentRecord, ...prev]);

      const remainingFocus = focusItems.filter((item) => item.invoiceId !== invoice.invoiceNumber);
      setFocusItems(remainingFocus);

      recordPaymentInDb(userId, paymentRecord, updatedInv, updatedCust, planTier, userEmail);
      syncFocusItemsInDb(userId, remainingFocus, planTier, userEmail);

      if (selectedInvoiceForTimeline?.id === invoice.id) {
        setSelectedInvoiceForTimeline(updatedInv);
      }

      triggerConfetti();
      addToast(
        'success',
        `Payment Recorded: ${formatMoney(paidNow, invoice.currency)}`,
        `${confirmation.paymentType} saved to ledger. #${invoice.invoiceNumber} archived to Settled. Bank UTR: ${paymentRecord.bankReference}`
      );
      return;
    }

    // Partial payment: keep remaining balance open on the ledger
    const scaledRemainingOriginal =
      invoice.originalAmount !== undefined && previousAmount > 0
        ? Math.round(
            (invoice.originalAmount * (remainingBalance / previousAmount) + Number.EPSILON) * 100
          ) / 100
        : invoice.originalAmount;
    const nextStatus: InvoiceStatus = nextPromisedDate ? 'promise' : 'active';

    setInvoices((prev) =>
      prev.map((inv) => {
        if (inv.id !== invoice.id) return inv;
        const timelineTitle = `Partial Payment Received (${formatMoney(paidNow, inv.currency)})`;

        const parts: string[] = [
          `Collected ${formatMoney(paidNow, inv.currency)} via ${confirmation.paymentType}.`,
          `Remaining balance on ledger: ${formatMoney(remainingBalance, inv.currency)}.`,
        ];
        if (nextPromisedDate) {
          parts.push(`Promised payment date: ${nextPromisedDate}.`);
        }
        if (confirmation.note) {
          parts.push(`Note: ${confirmation.note}`);
        }

        updatedInv = {
          ...inv,
          amount: remainingBalance,
          paidAmount: cumulativePaid,
          paymentHistory: nextHistory,
          originalAmount: scaledRemainingOriginal,
          status: nextStatus,
          promisedDate: nextPromisedDate,
          pauseUntil: undefined,
          pauseReason: undefined,
          timeline: [
            ...(nextPromisedDate
              ? [
                  {
                    id: `t-prom-${Date.now()}`,
                    timestamp: settledAt,
                    type: 'promise_made' as const,
                    title: 'Promise to Pay Recorded',
                    description: `Promised settlement of remaining balance (${formatMoney(remainingBalance, inv.currency)}) by ${nextPromisedDate}.`,
                  },
                ]
              : []),
            {
              id: `t-${Date.now()}`,
              timestamp: settledAt,
              type: 'payment_verified',
              title: timelineTitle,
              description: parts.join(' '),
            },
            ...inv.timeline,
          ],
        };
        return updatedInv;
      })
    );

    let updatedCust: CustomerProfile | undefined;
    if (paidNow > 0) {
      setCustomers((prev) => {
        const cust = prev[invoice.customerId];
        if (!cust) return prev;
        if (cust.isLockedByOwner) {
          updatedCust = {
            ...cust,
            totalOutstanding: Math.max(0, Math.round((cust.totalOutstanding - paidNow + Number.EPSILON) * 100) / 100),
            totalPaidLifetime: cust.totalPaidLifetime + paidNow,
            lastUpdatedAfterPayment: `Partial payment of ${formatMoney(paidNow, invoice.currency)} received. Retained locked tier.`,
          };
        } else {
          const newScore = Math.min(100, cust.riskScore + 3);
          const newTier: CustomerRiskTier = newScore >= 80 ? 'reliable' : newScore >= 55 ? 'watch' : 'high_risk';
          const newCadence: CadenceIntensity = newTier === 'reliable' ? 'light' : newTier === 'watch' ? 'standard' : 'intensive';
          updatedCust = {
            ...cust,
            riskScore: newScore,
            riskTier: newTier,
            cadence: newCadence,
            totalOutstanding: Math.max(0, Math.round((cust.totalOutstanding - paidNow + Number.EPSILON) * 100) / 100),
            totalPaidLifetime: cust.totalPaidLifetime + paidNow,
            lastUpdatedAfterPayment: `Partial payment of ${formatMoney(paidNow, invoice.currency)} received (+3 pts). Balance: ${formatMoney(remainingBalance, invoice.currency)}.`,
          };
        }
        return {
          ...prev,
          [invoice.customerId]: updatedCust,
        };
      });
    }

    let partPayment: PaymentRecord | null = null;
    if (paidNow > 0) {
      partPayment = {
        id: paymentId,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        customerName: invoice.customerName,
        customerCompany: invoice.customerCompany,
        amount: paidNow,
        paymentMethod: confirmation.paymentType,
        paymentNote: confirmation.note || undefined,
        bankReference,
        proofUrl: invoice.proofFile?.filename,
        status: 'verified',
        isPartial: true,
        settledAt,
      };
      setPayments((prev) => [partPayment as PaymentRecord, ...prev]);
    }

    const updatedFocus = focusItems.map((item) =>
      item.invoiceId === invoice.invoiceNumber
        ? { ...item, amount: remainingBalance }
        : item
    );
    const focusChanged = updatedFocus.some((item, idx) => item !== focusItems[idx]);
    if (focusChanged) {
      setFocusItems(updatedFocus);
      syncFocusItemsInDb(userId, updatedFocus, planTier, userEmail);
    }

    recordPartialPaymentInDb(userId, partPayment, updatedInv, updatedCust, planTier, userEmail);

    if (selectedInvoiceForTimeline?.id === invoice.id) {
      setSelectedInvoiceForTimeline(updatedInv);
    }

    addToast(
      'success',
      `Partial Payment Recorded: ${formatMoney(paidNow, invoice.currency)}`,
      `Remaining balance ${formatMoney(remainingBalance, invoice.currency)} stays open on #${invoice.invoiceNumber}${nextPromisedDate ? ` (promised ${nextPromisedDate})` : ''}.`
    );
  };

  // Owner Action 1: Ask for payment mode + note before marking paid.
  const handleMarkPaid = (invoice: Invoice) => {
    setSelectedInvoiceForMarkPaid(invoice);
  };

  const handleConfirmMarkPaid = (invoice: Invoice, confirmation: MarkPaidConfirmation) => {
    completeMarkPaid(invoice, confirmation);
    setSelectedInvoiceForMarkPaid(null);
  };

  // Owner Action 2: View Proof
  const handleViewProof = (invoice: Invoice) => {
    setSelectedInvoiceForProof(invoice);
    setProofSignedUrl(null);
    if (invoice.id && !String(invoice.id).startsWith('inv-')) {
      void fetchProofDownloadUrl({
        invoiceId: String(invoice.id),
        customerUid: currentUser?.customer_uid || currentUser?.uid || currentUser?.id,
        customerEmail: currentUser?.email,
      }).then((res) => {
        if (res.signedUrl) setProofSignedUrl(res.signedUrl);
      });
    }
  };

  const handleConfirmVerification = (invoice: Invoice) => {
    handleMarkPaid(invoice);
    setSelectedInvoiceForProof(null);
  };

  const computePauseUntilDate = (durationLabel: string): string => {
    const match = durationLabel.match(/(\d+)/);
    const days = match ? Math.max(1, Number(match[1])) : 7;
    const target = new Date();
    target.setDate(target.getDate() + days);
    const y = target.getFullYear();
    const m = String(target.getMonth() + 1).padStart(2, '0');
    const d = String(target.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  // Owner Action 3: Pause / Resume
  const handleTogglePause = (invoice: Invoice) => {
    if (invoice.status === 'paused') {
      const resumedStatus: InvoiceStatus = invoice.promisedDate ? 'promise' : 'active';
      let updatedInv: Invoice = { ...invoice };
      setInvoices((prev) =>
        prev.map((inv) => {
          if (inv.id === invoice.id) {
            updatedInv = {
              ...inv,
              status: inv.promisedDate ? 'promise' : 'active',
              pauseUntil: undefined,
              pauseReason: undefined,
              timeline: [
                {
                  id: `t-${Date.now()}`,
                  timestamp: new Date().toISOString(),
                  type: 'owner_action',
                  title: 'Outreach Cadence Resumed',
                  description: `Owner resumed automated sequence (status restored to ${resumedStatus === 'promise' ? 'Promised' : 'Active'}).`,
                },
                ...inv.timeline,
              ],
            };
            return updatedInv;
          }
          return inv;
        })
      );
      if (selectedInvoiceForTimeline?.id === invoice.id) {
        setSelectedInvoiceForTimeline(updatedInv);
      }
      const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
      saveInvoiceInDb(userId, updatedInv, planTier, currentUser?.email);
      addToast('info', 'Outreach Resumed', `Active dunning resumed for ${invoice.customerCompany}.`);
    } else {
      setSelectedInvoiceForPause(invoice);
    }
  };

  const handleConfirmPause = (invoice: Invoice, reason: string, duration: string) => {
    const pauseUntil = computePauseUntilDate(duration);
    let updatedInv: Invoice = { ...invoice };
    setInvoices((prev) =>
      prev.map((inv) => {
        if (inv.id === invoice.id) {
          updatedInv = {
            ...inv,
            status: 'paused',
            pauseUntil,
            pauseReason: reason,
            timeline: [
              {
                id: `t-${Date.now()}`,
                timestamp: new Date().toISOString(),
                type: 'owner_action',
                title: `Outreach Paused (${duration} · until ${pauseUntil})`,
                description: `Owner paused touches: ${reason}.`,
              },
              ...inv.timeline,
            ],
          };
          return updatedInv;
        }
        return inv;
      })
    );
    if (selectedInvoiceForTimeline?.id === invoice.id) {
      setSelectedInvoiceForTimeline(updatedInv);
    }
    const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
    saveInvoiceInDb(userId, updatedInv, planTier, currentUser?.email);
    setSelectedInvoiceForPause(null);
    addToast('warning', `Outreach Paused (${duration})`, `${invoice.customerCompany}: ${reason} (until ${pauseUntil})`);
  };

  // Owner Action 4: Resend Notice
  const handleResendNotice = (invoice: Invoice) => {
    let updatedInv: Invoice = { ...invoice };
    setInvoices((prev) =>
      prev.map((inv) => {
        if (inv.id === invoice.id) {
          updatedInv = {
            ...inv,
            lastTouch: {
              channel: 'whatsapp',
              action: 'Manual high-priority statement nudge dispatched',
              timestamp: 'Just now',
            },
            timeline: [
              {
                id: `t-${Date.now()}`,
                timestamp: new Date().toISOString(),
                channel: 'whatsapp',
                type: 'whatsapp_sent',
                title: 'High-Priority Multi-Channel Nudge Dispatched',
                description: 'Statement sent to primary contact.',
              },
              ...inv.timeline,
            ],
          };
          return updatedInv;
        }
        return inv;
      })
    );
    const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
    saveInvoiceInDb(userId, updatedInv, planTier, currentUser?.email);
    addToast('success', 'Nudge Dispatched', `Urgent notice sent to ${invoice.customerName}.`);
  };

  // Owner Action 5: Change Bucket
  const handleChangeBucket = (invoice: Invoice) => {
    setSelectedInvoiceForBucket(invoice);
  };

  const handleConfirmChangeBucket = (invoice: Invoice, newBucket: Invoice['bucket']) => {
    const toneMap = {
      'early': 'Friendly & Consultative (0–14d)',
      '15+': 'Clear & Firm (15–29d)',
      '30+': 'Urgent Escalation (30–59d)',
      '60+': 'Executive Hold / Human Review (60d+)',
    };

    let updatedInv: Invoice = { ...invoice };
    setInvoices((prev) =>
      prev.map((inv) => {
        if (inv.id === invoice.id) {
          updatedInv = {
            ...inv,
            bucket: newBucket,
            bucketTone: toneMap[newBucket],
            timeline: [
              {
                id: `t-${Date.now()}`,
                timestamp: new Date().toISOString(),
                type: 'bucket_move',
                title: `Moved to Bucket: ${newBucket.toUpperCase()}`,
                description: `Owner moved invoice to ${newBucket.toUpperCase()} bucket (${toneMap[newBucket]}).`,
              },
              ...inv.timeline,
            ],
          };
          return updatedInv;
        }
        return inv;
      })
    );
    const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
    saveInvoiceInDb(userId, updatedInv, planTier, currentUser?.email);
    setSelectedInvoiceForBucket(null);
    addToast('info', 'Bucket Reassigned', `Invoice #${invoice.invoiceNumber} moved to ${newBucket.toUpperCase()}.`);
  };

  // Owner Action 6: Answer Ticket
  const handleAnswerTicket = (invoice: Invoice) => {
    setSelectedInvoiceForTicket(invoice);
  };

  const handleConfirmSendReply = (invoice: Invoice, replyText: string) => {
    let updatedInv: Invoice = { ...invoice };
    setInvoices((prev) =>
      prev.map((inv) => {
        if (inv.id === invoice.id) {
          updatedInv = {
            ...inv,
            hasTicket: false,
            timeline: [
              {
                id: `t-${Date.now()}`,
                timestamp: new Date().toISOString(),
                channel: 'email',
                type: 'owner_action',
                title: 'Ticket Resolved & PDF Re-issued',
                description: `Sent response with revised PO#: "${replyText.substring(0, 60)}..."`,
              },
              ...inv.timeline,
            ],
          };
          return updatedInv;
        }
        return inv;
      })
    );
    const remainingFocus = focusItems.filter((item) => item.invoiceId !== invoice.invoiceNumber);
    setFocusItems(remainingFocus);

    const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
    saveInvoiceInDb(userId, updatedInv, planTier, currentUser?.email);
    syncFocusItemsInDb(userId, remainingFocus, planTier, currentUser?.email);

    setSelectedInvoiceForTicket(null);
    addToast('success', 'Ticket Resolved', `Response & corrected invoice PDF sent to ${invoice.customerCompany}.`);
  };

  // Owner Action 7: Approve Settlement
  const handleApproveSettlement = (invoice: Invoice) => {
    let updatedInv: Invoice = { ...invoice };
    setInvoices((prev) =>
      prev.map((inv) => {
        if (inv.id === invoice.id) {
          updatedInv = {
            ...inv,
            settlementOffer: inv.settlementOffer ? { ...inv.settlementOffer, status: 'accepted' } : undefined,
            timeline: [
              {
                id: `t-${Date.now()}`,
                timestamp: new Date().toISOString(),
                type: 'owner_action',
                title: 'Owner Approved 4.5% Settlement Offer',
                description: `Authorized discounted payment of ₹2,29,200 via RTGS today.`,
              },
              ...inv.timeline,
            ],
          };
          return updatedInv;
        }
        return inv;
      })
    );
    const remainingFocus = focusItems.filter((item) => item.invoiceId !== invoice.invoiceNumber);
    setFocusItems(remainingFocus);

    const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
    saveInvoiceInDb(userId, updatedInv, planTier, currentUser?.email);
    syncFocusItemsInDb(userId, remainingFocus, planTier, currentUser?.email);

    triggerConfetti();
    addToast(
      'success',
      'Settlement Offer Approved',
      `Nexora Infotech authorized for ₹2,29,200 payment today. Saved to database.`
    );
  };

  // Owner Action 8: Customer Risk Profile Control
  const handleInspectRisk = (customer: CustomerProfile) => {
    setSelectedCustomerForRisk(customer);
  };

  const handleSaveRiskProfile = (
    customerId: string, 
    newTier: CustomerRiskTier, 
    newCadence: CadenceIntensity, 
    isLocked: boolean, 
    lockedReason: string
  ) => {
    let updatedCust: CustomerProfile | undefined;
    setCustomers((prev) => {
      const existing = prev[customerId];
      if (!existing) return prev;
      updatedCust = {
        ...existing,
        riskTier: newTier,
        cadence: newCadence,
        isLockedByOwner: isLocked,
        lockedReason: isLocked ? lockedReason : undefined,
        whyExplanation: isLocked 
          ? `Owner manually locked to ${newTier.toUpperCase()} (${newCadence.toUpperCase()} cadence): ${lockedReason || 'Manual override'}`
          : existing.whyExplanation,
      };
      return {
        ...prev,
        [customerId]: updatedCust,
      };
    });

    setInvoices((prev) =>
      prev.map((inv) => {
        if (inv.customerId === customerId) {
          const invUpdated = {
            ...inv,
            riskTier: newTier,
            cadence: newCadence,
            isLockedByOwner: isLocked,
            timeline: [
              {
                id: `t-${Date.now()}`,
                timestamp: new Date().toISOString(),
                type: 'owner_action' as const,
                title: `Risk Tier Updated to ${newTier.toUpperCase()} (${newCadence.toUpperCase()})`,
                description: isLocked 
                  ? `Owner locked customer to ${newTier.toUpperCase()}. Automatic updates frozen.`
                  : `Owner moved customer to ${newTier.toUpperCase()}.`,
              },
              ...inv.timeline,
            ],
          };
          const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
          saveInvoiceInDb(userId, invUpdated, planTier, currentUser?.email);
          return invUpdated;
        }
        return inv;
      })
    );

    const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
    if (updatedCust) {
      saveCustomerInDb(userId, updatedCust, planTier, currentUser?.email);
    }

    setSelectedCustomerForRisk(null);
    triggerConfetti();
    addToast(
      'success',
      `Customer Risk Updated: ${newTier.toUpperCase()}`,
      `Cadence set to ${newCadence.toUpperCase()}. Saved to database.`
    );
  };

  const handleResolveDuplicate = async (
    item: FocusItem,
    decision: DuplicateResolutionDecision
  ) => {
    const newInvoiceId = item.details?.newInvoiceId
      ? String(item.details.newInvoiceId)
      : invoices.find((inv) => inv.invoiceNumber === item.invoiceId && isDuplicateEscalation(inv.escalation))?.id;
    const existingInvoiceId = item.details?.existingInvoiceId
      ? String(item.details.existingInvoiceId)
      : undefined;

    if (!newInvoiceId) {
      setFocusItems((prev) => prev.filter((f) => f.id !== item.id));
      return;
    }

    const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
    const userEmail = currentUser?.email;
    setResolvingDuplicateId(item.id);

    try {
      const canCallServer = !String(newInvoiceId).startsWith('inv-');
      if (canCallServer) {
        await resolveDuplicateInvoice({
          newInvoiceId,
          existingInvoiceId: existingInvoiceId ?? null,
          decision,
          customer_uid: userId !== 'local_user' ? userId : undefined,
          userEmail,
        });
      }

      const nextInvoices = invoices
        .filter((inv) => {
          if (decision === 'keep_existing' && String(inv.id) === newInvoiceId) return false;
          if (decision === 'keep_new' && existingInvoiceId && String(inv.id) === existingInvoiceId) return false;
          return true;
        })
        .map((inv) => {
          if (String(inv.id) !== newInvoiceId) return inv;
          return {
            ...inv,
            status: 'active' as const,
            escalation: undefined,
            pauseUntil: undefined,
            pauseReason: undefined,
            timeline: [
              {
                id: `tl-dup-${Date.now()}`,
                timestamp: new Date().toISOString(),
                type: 'owner_action' as const,
                title:
                  decision === 'keep_new'
                    ? 'Duplicate Resolved: Kept Uploaded Invoice'
                    : 'Duplicate Resolved: Kept Both Invoices',
                description:
                  decision === 'keep_new'
                    ? 'Removed previous duplicate invoice and activated recovery for this invoice.'
                    : 'Owner confirmed keeping both invoices and activated recovery.',
              },
              ...inv.timeline,
            ],
          };
        });

      const nextFocus = focusItems.filter((f) => f.id !== item.id);
      setInvoices(nextInvoices);
      setCustomers(recoveryRowsToCustomers(nextInvoices));
      setFocusItems(nextFocus);
      syncInvoicesInLocalCache(userId, nextInvoices, planTier, userEmail);
      syncFocusItemsInDb(userId, nextFocus, planTier, userEmail);

      if (decision === 'keep_both') {
        triggerConfetti();
        addToast('success', 'Kept Both Invoices', `Both copies of ${item.invoiceId} are now active in your ledger.`);
      } else if (decision === 'keep_new') {
        triggerConfetti();
        addToast('success', 'Kept New Invoice', `Removed the earlier invoice and activated the uploaded ${item.invoiceId}.`);
      } else {
        addToast('info', 'Removed Uploaded Duplicate', `Kept the existing ${item.invoiceId} and removed the duplicate upload.`);
      }
    } catch (err: any) {
      addToast('warning', 'Could Not Update Duplicate', err?.message || 'Please retry.');
    } finally {
      setResolvingDuplicateId(null);
    }
  };

  const handleUpdateChannelOptOut = (invoiceId: string, nextChannels: ChannelType[]) => {
    const target = invoices.find((inv) => inv.id === invoiceId);
    if (!target) return;
    let updatedInv: Invoice = { ...target };
    setInvoices((prev) =>
      prev.map((inv) => {
        if (inv.id !== invoiceId) return inv;
        updatedInv = {
          ...inv,
          optedOutChannels: nextChannels,
          timeline: [
            {
              id: `t-${Date.now()}`,
              timestamp: new Date().toISOString(),
              type: 'owner_action',
              title: 'Outreach Channel Preferences Updated',
              description:
                nextChannels.length > 0
                  ? `Paused channels: ${nextChannels.join(', ')}`
                  : 'Restored all outreach channels (Email, WhatsApp, Voice).',
            },
            ...inv.timeline,
          ],
        };
        return updatedInv;
      })
    );
    const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
    saveInvoiceInDb(userId, updatedInv, planTier, currentUser?.email);
    addToast(
      'success',
      'Consent Registry Updated',
      nextChannels.length > 0
        ? `${target.invoiceNumber}: opted out of ${nextChannels.join(', ')}.`
        : `${target.invoiceNumber}: all outreach channels active.`
    );
  };

  // Focus action dispatcher
  const handleFocusAction = (item: FocusItem, actionKey: string) => {
    if (actionKey === 'duplicate_keep_both') {
      void handleResolveDuplicate(item, 'keep_both');
      return;
    }
    if (actionKey === 'duplicate_keep_new') {
      void handleResolveDuplicate(item, 'keep_new');
      return;
    }
    if (actionKey === 'duplicate_keep_existing') {
      void handleResolveDuplicate(item, 'keep_existing');
      return;
    }

    const targetInvoice = invoices.find((inv) => inv.invoiceNumber === item.invoiceId);

    if (actionKey === 'approve_settlement') {
      if (targetInvoice) handleApproveSettlement(targetInvoice);
    } else if (actionKey === 'confirm_unmatched_payment' || actionKey === 'verify_paid') {
      if (targetInvoice) handleMarkPaid(targetInvoice);
    } else if (actionKey === 'reject_hold') {
      if (targetInvoice) {
        const resumedStatus: InvoiceStatus = targetInvoice.promisedDate ? 'promise' : 'active';
        let updatedInv: Invoice = { ...targetInvoice };
        setInvoices((prev) =>
          prev.map((inv) => {
            if (inv.id !== targetInvoice.id) return inv;
            updatedInv = {
              ...inv,
              status: resumedStatus,
              pauseUntil: undefined,
              pauseReason: undefined,
              escalation: undefined,
              timeline: [
                {
                  id: `t-${Date.now()}`,
                  timestamp: new Date().toISOString(),
                  type: 'owner_action',
                  title: 'Verification Hold Rejected — Outreach Resumed',
                  description: 'Owner could not verify reported payment and resumed recovery outreach.',
                },
                ...inv.timeline,
              ],
            };
            return updatedInv;
          })
        );
        const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
        saveInvoiceInDb(userId, updatedInv, planTier, currentUser?.email);
      }
      setFocusItems((prev) => prev.filter((f) => f.id !== item.id));
      addToast('info', 'Outreach Resumed', `Verification hold cleared for ${item.invoiceId}.`);
    } else if (actionKey === 'resolve_dispute') {
      if (targetInvoice) {
        const resumedStatus: InvoiceStatus = targetInvoice.promisedDate ? 'promise' : 'active';
        let updatedInv: Invoice = { ...targetInvoice };
        setInvoices((prev) =>
          prev.map((inv) => {
            if (inv.id !== targetInvoice.id) return inv;
            updatedInv = {
              ...inv,
              status: resumedStatus,
              hasDispute: false,
              disputeReason: undefined,
              escalation: undefined,
              timeline: [
                {
                  id: `t-${Date.now()}`,
                  timestamp: new Date().toISOString(),
                  type: 'owner_action',
                  title: 'Dispute Resolved — Outreach Resumed',
                  description: 'Owner reviewed customer objection and resumed recovery sequence.',
                },
                ...inv.timeline,
              ],
            };
            return updatedInv;
          })
        );
        const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
        saveInvoiceInDb(userId, updatedInv, planTier, currentUser?.email);
      }
      setFocusItems((prev) => prev.filter((f) => f.id !== item.id));
      addToast('success', 'Dispute Resolved', `Outreach resumed for ${item.invoiceId}.`);
    } else if (actionKey === 'view_wire_slip') {
      if (targetInvoice) handleViewProof(targetInvoice);
    } else if (actionKey === 'acknowledge_promise') {
      if (targetInvoice) {
        let updatedInv: Invoice = { ...targetInvoice };
        setInvoices((prev) =>
          prev.map((inv) => {
            if (inv.id !== targetInvoice.id) return inv;
            updatedInv = {
              ...inv,
              escalation: undefined,
              timeline: [
                {
                  id: `t-${Date.now()}`,
                  timestamp: new Date().toISOString(),
                  type: 'owner_action',
                  title: 'Payment Commitment Acknowledged',
                  description: inv.promisedDate
                    ? `Owner acknowledged scheduled payment date (${inv.promisedDate}).`
                    : 'Owner acknowledged buyer payment commitment.',
                },
                ...inv.timeline,
              ],
            };
            return updatedInv;
          })
        );
        const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
        saveInvoiceInDb(userId, updatedInv, planTier, currentUser?.email);
      }
      setFocusItems((prev) => prev.filter((f) => f.id !== item.id));
      addToast('success', 'Promise Acknowledged', `Payment commitment recorded for ${item.invoiceId}.`);
    } else if (actionKey === 'reissue_with_po') {
      if (targetInvoice) {
        handleConfirmSendReply(
          targetInvoice,
          'Attached is your updated invoice PDF with PO #PO-99214 included for automated disbursement.'
        );
      }
    } else if (actionKey === 'resolve_dispute_resume') {
      if (targetInvoice) {
        let updatedInv: Invoice = { ...targetInvoice };
        setInvoices((prev) =>
          prev.map((inv) => {
            if (inv.id !== targetInvoice.id) return inv;
            updatedInv = {
              ...inv,
              status: inv.promisedDate ? 'promise' : 'active',
              hasDispute: false,
              disputeReason: undefined,
              timeline: [
                {
                  id: `t-${Date.now()}`,
                  timestamp: new Date().toISOString(),
                  type: 'owner_action',
                  title: 'Dispute Resolved: QA Proof Delivered',
                  description: 'Owner sent QA acceptance report and resumed outreach cadence.',
                },
                ...inv.timeline,
              ],
            };
            return updatedInv;
          })
        );
        const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
        saveInvoiceInDb(userId, updatedInv, planTier, currentUser?.email);
        setFocusItems((prev) => prev.filter((f) => f.id !== item.id));
        addToast('success', 'Dispute Resolved', 'QA sign-off sent to Apex Cloud. Outreach resumed.');
      }
    } else if (actionKey === 'escalate_voice_call') {
      if (targetInvoice) {
        setInvoices((prev) =>
          prev.map((inv) =>
            inv.id === targetInvoice.id
              ? {
                  ...inv,
                  timeline: [
                    {
                      id: `t-${Date.now()}`,
                      timestamp: new Date().toISOString(),
                      channel: 'voice',
                      type: 'voice_call',
                      title: 'Priority Voice AI Escalation Queued',
                      description: 'AI Voice assistant queued to call CFO regarding broken wire promise.',
                    },
                    ...inv.timeline,
                  ],
                }
              : inv
          )
        );
        setFocusItems((prev) => prev.filter((f) => f.id !== item.id));
        addToast('warning', 'Voice Call Queued', 'Voice AI is calling Rajesh Sharma (Managing Director).');
      }
    } else if (actionKey === 'human_approval' || actionKey === 'serve_day22_notice') {
      if (targetInvoice) {
        let updatedInv: Invoice = { ...targetInvoice };
        setInvoices((prev) =>
          prev.map((inv) => {
            if (inv.id !== targetInvoice.id) return inv;
            updatedInv = {
              ...inv,
              status: 'paused',
              pauseReason: 'Pending final executive escalation approval',
              timeline: [
                {
                  id: `t-${Date.now()}`,
                  timestamp: new Date().toISOString(),
                  channel: 'email',
                  type: 'owner_action',
                  title: 'Human Approval Granted',
                  description: 'Owner approved final escalation review for overdue receivable.',
                },
                ...inv.timeline,
              ],
            };
            return updatedInv;
          })
        );
        const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
        saveInvoiceInDb(userId, updatedInv, planTier, currentUser?.email);
      }
      setFocusItems((prev) => prev.filter((f) => f.id !== item.id));
      triggerConfetti();
      addToast('success', 'Human Approval Recorded', `Approved next step for invoice ${item.invoiceId}.`);
    } else if (actionKey === 'extend_day22_grace') {
      if (targetInvoice) {
        let updatedInv: Invoice = { ...targetInvoice };
        setInvoices((prev) =>
          prev.map((inv) => {
            if (inv.id !== targetInvoice.id) return inv;
            updatedInv = {
              ...inv,
              timeline: [
                {
                  id: `t-${Date.now()}`,
                  timestamp: new Date().toISOString(),
                  type: 'owner_action',
                  title: '7-Day Grace Extension Granted',
                  description: 'Owner approved a 7-day grace extension.',
                },
                ...inv.timeline,
              ],
            };
            return updatedInv;
          })
        );
        const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
        saveInvoiceInDb(userId, updatedInv, planTier, currentUser?.email);
      }
      setFocusItems((prev) => prev.filter((f) => f.id !== item.id));
      addToast('info', 'Grace Extension Granted', `7-day extension recorded for ${item.invoiceId}.`);
    } else {
      setFocusItems((prev) => prev.filter((f) => f.id !== item.id));
      addToast('info', 'Action Completed', `${item.title} has been processed.`);
    }
  };

  const handleUpgradePrompt = (tier: PlanTier = 'growth') => {
    if (onOpenUpgrade) {
      onOpenUpgrade();
    } else {
      setPlanTier(tier);
      addToast('success', `Plan switched to ${formatPlanName(tier)}`, 'Features for this tier are now unlocked.');
    }
  };

  // Smart Intake: Add newly parsed or manual invoice
  const handleAddInvoice = async (newInv: Partial<Invoice>) => {
    // Check monthly quota before adding (Quota enforcement)
    if (quota.isInvoiceLimitReached) {
      addToast(
        'warning', 
        'Monthly Intake Limit Reached', 
        `You have reached your limit of ${quota.invoiceLimit} invoices on the ${formatPlanName(planTier)} plan. Please upgrade your plan to continue adding invoices.`
      );
      if (onOpenUpgrade) {
        onOpenUpgrade();
      }
      return;
    }

    const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
    const invoiceId = `inv-${Date.now()}`;
    const invNumber = (newInv.invoiceNumber || `INV-${Date.now().toString().slice(-4)}`).trim();
    const cleanGstin = newInv.gstin?.trim() || undefined;
    const matchedDuplicate = findMatchingDuplicateInvoice(invoices, invNumber, cleanGstin);
    const isDuplicateApproval = Boolean(matchedDuplicate);
    const resolvedEscalation = isDuplicateApproval
      ? formatManualDuplicateEscalation(invNumber, matchedDuplicate!.id)
      : newInv.escalation?.trim() || undefined;
    const resolvedDueDate = newInv.dueDate || new Date().toISOString().split('T')[0];
    const resolvedAmount = newInv.amount || 50000;
    const resolvedCurrency = getCurrencySymbol(newInv.currency, accountCurrencySymbol);
    const resolvedEmail = newInv.customerEmail?.trim() || '';
    const resolvedPhone = newInv.customerPhone?.trim() || '';
    const computedRisk = computeDeterministicRisk({
      due_date: resolvedDueDate,
      overdue_amount: resolvedAmount,
      currency: resolvedCurrency,
      currency_code: getCurrencyCode(resolvedCurrency),
      gstin: cleanGstin || null,
      email: resolvedEmail || null,
      phone: resolvedPhone || null,
    });
    const resolvedRiskScore = newInv.riskScore ?? computedRisk.risk_score;
    const resolvedRiskTier: CustomerRiskTier = newInv.riskTier || getRiskTierFromScore(resolvedRiskScore);
    const resolvedRiskReason = newInv.riskReason || computedRisk.risk_reason;
    const resolvedCadence: CadenceIntensity =
      newInv.cadence || recommendSequenceForRiskScore(resolvedRiskScore);

    const fullInvoice: Invoice = {
      id: invoiceId,
      invoiceNumber: invNumber,
      ...(cleanGstin ? { gstin: cleanGstin } : {}),
      customerId: `cust-${Date.now()}`,
      customerName: newInv.customerName || 'Accounts Payable',
      customerEmail: resolvedEmail,
      customerPhone: resolvedPhone,
      customerCompany: newInv.customerCompany || 'New Client Pvt Ltd',
      amount: resolvedAmount,
      currency: resolvedCurrency,
      ...(newInv.originalAmount !== undefined
        ? { originalAmount: newInv.originalAmount }
        : { originalAmount: resolvedAmount }),
      originalCurrency: newInv.originalCurrency || resolvedCurrency,
      originalCurrencyCode: newInv.originalCurrencyCode || getCurrencyCode(resolvedCurrency),
      ...(newInv.fxRate !== undefined ? { fxRate: newInv.fxRate } : {}),
      dueDate: resolvedDueDate,
      daysOverdue: newInv.daysOverdue ?? computedRisk.overdue_days,
      bucket: newInv.bucket || 'early',
      bucketTone: newInv.bucket === '60+' ? 'Urgent Daily Call' : newInv.bucket === '30+' ? 'Firm with Calls' : newInv.bucket === '15+' ? 'Firm' : 'Friendly',
      status: isDuplicateApproval ? 'paused' : 'active',
      riskScore: resolvedRiskScore,
      riskTier: resolvedRiskTier,
      riskReason: resolvedRiskReason,
      cadence: resolvedCadence,
      currentStage: newInv.currentStage || 'Friendly',
      escalation: resolvedEscalation,
      ...(isDuplicateApproval ? { pauseReason: 'Pending duplicate review in Approvals' } : {}),
      lastTouch: {
        channel: 'email',
        action: isDuplicateApproval
          ? 'Queued in Approvals (Duplicate check)'
          : 'Enrolled in 21-Day Autonomous Cadence',
        timestamp: 'Just now',
      },
      hasProofFile: false,
      hasTicket: false,
      hasDispute: false,
      timeline: [
        {
          id: `tl-${Date.now()}`,
          timestamp: new Date().toISOString(),
          type: isDuplicateApproval ? 'owner_action' : 'invoice_due',
          title: isDuplicateApproval
            ? 'Duplicate Invoice Sent to Approvals'
            : 'Invoice Uploaded & Enrolled',
          description: isDuplicateApproval
            ? `Matches existing invoice ${invNumber}. Decide in Approvals whether to keep both or remove one.`
            : `Invoice ${invNumber} enrolled in ${newInv.bucket?.toUpperCase()} ageing bucket. Autonomous sequence active.`,
        }
      ],
    };

    // Persist new invoice to Database first so Supabase row ID is attached cleanly
    const insertedRow = await addInvoiceToDb(
      userId, 
      fullInvoice, 
      planTier, 
      currentUser?.email, 
      currentUser?.companyName || currentUser?.name
    );

    const persistedInvoice: Invoice =
      insertedRow?.id !== undefined && insertedRow?.id !== null
        ? {
            ...fullInvoice,
            id: String(insertedRow.id),
            customerId: `cust-${insertedRow.id}`,
          }
        : fullInvoice;

    const nextInvoices = [persistedInvoice, ...invoices];
    setInvoices(nextInvoices);
    setCustomers(recoveryRowsToCustomers(nextInvoices));
    syncInvoicesInLocalCache(userId, nextInvoices, planTier, currentUser?.email);

    if (isDuplicateApproval) {
      const duplicateItem = buildDuplicateFocusItem(persistedInvoice, nextInvoices, matchedDuplicate);
      const nextFocus = [duplicateItem, ...focusItems];
      setFocusItems(nextFocus);
      syncFocusItemsInDb(userId, nextFocus, planTier, currentUser?.email);
      addToast(
        'warning',
        `Duplicate Moved to Approvals: ${persistedInvoice.invoiceNumber}`,
        'Choose in Approvals whether to keep both invoices or remove one.'
      );
      navigateToTab('focus');
      return;
    }

    // Only escalated invoices enter the Approvals queue.
    if (persistedInvoice.escalation) {
      const escalationFocusItem: FocusItem = {
        id: `foc-esc-${persistedInvoice.id}`,
        type: 'approval',
        title: `Escalation Review: ${persistedInvoice.customerCompany}`,
        customerName: persistedInvoice.customerName,
        company: persistedInvoice.customerCompany,
        invoiceId: persistedInvoice.invoiceNumber,
        amount: persistedInvoice.amount,
        badgeText: 'Escalation Approval',
        badgeVariant: 'amber',
        description: `Escalation flagged: ${persistedInvoice.escalation}. Requires owner approval before the next recovery step.`,
        actionPrimary: {
          label: 'Approve & Send',
          actionKey: 'human_approval',
        },
        actionSecondary: {
          label: 'Pause Outreach',
          actionKey: 'pause_invoice',
        },
        details: { escalation: persistedInvoice.escalation },
      };
      const nextFocus = [escalationFocusItem, ...focusItems];
      setFocusItems(nextFocus);
      syncFocusItemsInDb(userId, nextFocus, planTier, currentUser?.email);
    }

    triggerConfetti();
    addToast(
      'success', 
      `Saved to Database: ${persistedInvoice.invoiceNumber}`, 
      `${persistedInvoice.customerCompany} entered ${persistedInvoice.bucket.toUpperCase()} bucket. Persisted in database.`
    );
    navigateToTab('ledger');
  };

  // Approval path: the server has already generated dates and inserted the row.
  // This handler only mirrors the approved record into the dashboard state.
  const handleApprovedInvoice = (
    result: InvoiceApprovalResult,
    meta?: { hasMoreInBatch?: boolean; routeToApprovals?: boolean }
  ) => {
    const row = result.row || {};
    const extracted = result.extracted;
    const invNumber = row.bill_no || extracted?.bill_no || `INV-${Date.now().toString().slice(-4)}`;
    const amount = Number(row.overdue_amount ?? extracted?.overdue_amount ?? 0);
    const dueDate = row.transaction_date || row.oldest_due_date || extracted?.due_date || extracted?.transaction_date || new Date().toISOString().split('T')[0];
    const daysOverdue = Number(row.max_overdue_days ?? extracted?.max_overdue_days ?? 0);
    const bucket: Invoice['bucket'] = daysOverdue >= 60 ? '60+' : daysOverdue >= 30 ? '30+' : daysOverdue >= 15 ? '15+' : 'early';
    const stageRaw = String(row.current_stage || '').toLowerCase();
    const currentStage: Invoice['currentStage'] = stageRaw.includes('legal') || stageRaw.includes('executive')
      ? 'Executive/Legal Hold'
      : stageRaw.includes('escalat')
        ? 'Escalation'
        : stageRaw.includes('firm')
          ? 'Firm'
          : 'Friendly';
    const computedRisk = computeDeterministicRisk({
      due_date: dueDate,
      max_overdue_days: daysOverdue,
      overdue_amount: amount,
      currency: getCurrencySymbol(
        row.currency ?? row.currency_code ?? extracted?.currency ?? extracted?.currency_code,
        accountCurrencySymbol
      ),
      currency_code: row.currency_code ?? extracted?.currency_code ?? accountCurrency,
      gstin: row.gstin ?? extracted?.gstin ?? null,
      email: row.email ?? extracted?.email ?? null,
      phone: row.phone ?? extracted?.phone ?? null,
      dispute: row.dispute ?? extracted?.dispute ?? 'no',
      sentiment: row.sentiment ?? extracted?.sentiment ?? null,
      sentiment_score: row.sentiment_score ?? extracted?.sentiment_score ?? null,
    });
    const riskScore =
      row.risk_score !== null && row.risk_score !== undefined && !isNaN(Number(row.risk_score))
        ? Number(row.risk_score)
        : computedRisk.risk_score;
    const riskTier: CustomerRiskTier = getRiskTierFromScore(riskScore);
    const riskReason: string | undefined = (row.risk_reason || '').trim() || computedRisk.risk_reason;

    const scheduledSteps = Array.isArray(result.scheduled_steps) ? result.scheduled_steps : [];
    const sequenceSourceRaw = String(result.sequence_source || '').toLowerCase();
    const outreachSequence = scheduledSteps.length
      ? {
          source: (sequenceSourceRaw === 'local'
            ? 'local'
            : sequenceSourceRaw === 'fallback'
              ? 'default'
              : 'saved') as 'saved' | 'local' | 'default',
          totalDays: Math.max(...scheduledSteps.map((s) => Number(s.day) || 0), 0) || undefined,
          steps: scheduledSteps.map((s) => ({
            id: s.id,
            day: Number(s.day),
            stage: s.stage,
            channels: (s.channels || ['email']) as Invoice['lastTouch']['channel'][],
            headline: s.headline,
            scheduledDate: s.scheduled_date,
            completed: false,
          })),
        }
      : undefined;
    const detectedSequenceType = getInvoiceSequenceType({ outreachSequence });
    const resolvedCadence: CadenceIntensity =
      detectedSequenceType === 'light' ||
      detectedSequenceType === 'standard' ||
      detectedSequenceType === 'intensive'
        ? detectedSequenceType
        : recommendSequenceForRiskScore(riskScore);

    const isDuplicateApproval =
      Boolean(result.duplicate) || isDuplicateEscalation(String(row.Escalation ?? row.escalation ?? ''));
    const fullInvoice: Invoice = {
      id: String(row.id || `inv-${Date.now()}`),
      invoiceNumber: invNumber,
      ...(row.gstin ?? extracted?.gstin
        ? { gstin: String(row.gstin ?? extracted?.gstin).trim() }
        : {}),
      customerId: `cust-${row.id || Date.now()}`,
      customerName: row.party_name || extracted?.party_name || 'Accounts Payable',
      customerEmail: row.email || extracted?.email || '',
      customerPhone: row.phone || extracted?.phone || '',
      customerCompany: row.party_name || extracted?.party_name || 'Unspecified Client',
      amount,
      currency: getCurrencySymbol(
        row.currency ?? row.currency_code ?? extracted?.currency ?? extracted?.currency_code,
        accountCurrencySymbol
      ),
      originalAmount: Number(row.original_amount ?? extracted?.original_amount ?? amount),
      originalCurrency: getCurrencySymbol(
        row.original_currency_code ??
          row.original_currency ??
          extracted?.original_currency_code ??
          extracted?.original_currency ??
          row.currency ??
          extracted?.currency,
        accountCurrencySymbol
      ),
      originalCurrencyCode: getCurrencyCode(
        row.original_currency_code ??
          row.original_currency ??
          extracted?.original_currency_code ??
          extracted?.original_currency ??
          row.currency_code ??
          extracted?.currency_code ??
          row.currency ??
          extracted?.currency,
        accountCurrency
      ),
      ...(row.fx_rate ?? extracted?.fx_rate
        ? { fxRate: Number(row.fx_rate ?? extracted?.fx_rate) }
        : {}),
      dueDate,
      daysOverdue,
      bucket,
      bucketTone: bucket === '60+' ? 'Urgent Daily Call' : bucket === '30+' ? 'Firm with Calls' : bucket === '15+' ? 'Firm' : 'Friendly',
      status: String(row.status || '').toLowerCase() === 'paused' || isDuplicateApproval ? 'paused' : 'active',
      riskScore,
      riskTier,
      riskReason,
      cadence: resolvedCadence,
      outreachSequence,
      currentStage,
      escalation: String(row.Escalation ?? row.escalation ?? extracted?.Escalation ?? '').trim() || undefined,
      ...(row.pause_reason ? { pauseReason: String(row.pause_reason).trim() } : {}),
      lastTouch: {
        channel: 'email',
        action: isDuplicateApproval
          ? 'Queued in Approvals (Duplicate check)'
          : result.next_action
            ? `Approved — ${result.next_action}`
            : 'Approved & scheduled',
        timestamp: 'Just now',
      },
      nextScheduledStep: result.next_action,
      hasProofFile: false,
      hasTicket: false,
      hasDispute: String(row.dispute || '').toLowerCase() === 'yes',
      timeline: [
        {
          id: `tl-approved-${Date.now()}`,
          timestamp: new Date().toISOString(),
          type: 'owner_action',
          title: isDuplicateApproval
            ? 'Duplicate Invoice Sent to Approvals'
            : 'Invoice Uploaded & Enrolled',
          description: isDuplicateApproval
            ? `Matches existing invoice ${invNumber}. Decide in Approvals whether to keep both or remove one.`
            : result.next_action_date
              ? `${result.next_action || 'Recovery sequence'} scheduled for ${result.next_action_date}.`
              : 'Recovery sequence scheduled from the saved cadence.',
        },
        ...(row.summary || extracted?.summary
          ? [
              {
                id: `evt-ai-summary-${row.id ?? Date.now()}`,
                timestamp: new Date().toISOString(),
                type: 'customer_reply' as const,
                title: row.intent ? `AI Debtor Intent: ${row.intent}` : 'AI Invoice Summary',
                description: String(row.summary || extracted?.summary),
              },
            ]
          : []),
      ],
    };

    const nextInvoices = [fullInvoice, ...invoices];
    setInvoices(nextInvoices);
    setCustomers(recoveryRowsToCustomers(nextInvoices));
    const userId = currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user';
    syncInvoicesInLocalCache(userId, nextInvoices, planTier, currentUser?.email);

    const hasMoreInBatch = Boolean(meta?.hasMoreInBatch);
    const shouldRouteToApprovals = Boolean(meta?.routeToApprovals || isDuplicateApproval);

    if (isDuplicateApproval) {
      const duplicateItem = buildDuplicateFocusItem(fullInvoice, nextInvoices, result.duplicate_of);
      const nextFocus = [duplicateItem, ...focusItems];
      setFocusItems(nextFocus);
      syncFocusItemsInDb(userId, nextFocus, planTier, currentUser?.email);
      addToast(
        'warning',
        `Duplicate Moved to Approvals: ${invNumber}`,
        hasMoreInBatch
          ? 'Saved to Approvals. Continue reviewing the remaining invoices in your batch.'
          : 'Choose in Approvals whether to keep both invoices or remove one.'
      );
      if (!hasMoreInBatch) navigateToTab('focus');
      return;
    }

    if (fullInvoice.escalation) {
      const escalationItem: FocusItem = {
        id: `foc-esc-${fullInvoice.id}`,
        type: 'approval',
        title: `Escalation Review: ${fullInvoice.customerCompany}`,
        customerName: fullInvoice.customerName,
        company: fullInvoice.customerCompany,
        invoiceId: fullInvoice.invoiceNumber,
        amount: fullInvoice.amount,
        badgeText: 'Escalation Approval',
        badgeVariant: 'amber',
        description: `Escalation flagged: ${fullInvoice.escalation}. Requires owner approval before the next recovery step.`,
        actionPrimary: { label: 'Approve & Send', actionKey: 'human_approval' },
        actionSecondary: { label: 'Pause Outreach', actionKey: 'pause_invoice' },
        details: { escalation: fullInvoice.escalation },
      };
      const nextFocus = [escalationItem, ...focusItems];
      setFocusItems(nextFocus);
      syncFocusItemsInDb(userId, nextFocus, planTier, currentUser?.email);
    }

    triggerConfetti();
    addToast(
      'success',
      `Approved & saved: ${invNumber}`,
      hasMoreInBatch
        ? 'Continue reviewing the remaining uploaded invoices.'
        : result.next_action_date
          ? `${result.next_action || 'Recovery sequence'} scheduled for ${result.next_action_date}.`
          : 'Dates generated from your saved sequence.'
    );
    if (!hasMoreInBatch) {
      navigateToTab(shouldRouteToApprovals ? 'focus' : 'ledger');
    }
  };

  const handleAccountProfileSaved = async (updatedAccount: UserAccount) => {
    const prevCode = accountCurrency;
    const nextCode = getCurrencyCode(updatedAccount.currency, 'INR');
    onUserUpdated?.(updatedAccount);

    if (prevCode === nextCode) return;

    const invoicesToConvert = invoices.filter(
      (inv) => getCurrencyCode(inv.currency, prevCode) !== nextCode
    );
    if (invoicesToConvert.length === 0 && payments.length === 0 && focusItems.length === 0) {
      return;
    }

    const snapshot = await fetchLiveExchangeRates(true);
    const nextSymbol = getCurrencySymbol(nextCode, nextCode);
    const invoiceSourceByKey = new Map<string, string>();
    const convertedInvoices: Invoice[] = [];

    const nextInvoices = invoices.map((inv) => {
      const displayCode = getCurrencyCode(inv.currency, prevCode);
      const sourceAmount = inv.originalAmount ?? inv.amount;
      const sourceCode = inv.originalCurrencyCode
        ? getCurrencyCode(inv.originalCurrencyCode, displayCode)
        : displayCode;
      const sourceSymbol = inv.originalCurrency || getCurrencySymbol(sourceCode, sourceCode);

      if (inv.id) invoiceSourceByKey.set(inv.id, displayCode);
      if (inv.invoiceNumber) invoiceSourceByKey.set(inv.invoiceNumber, displayCode);
      if (displayCode === nextCode) return inv;

      const conv = convertCurrencyAmount(sourceAmount, sourceCode, nextCode, snapshot.rates);
      if (!conv.converted && sourceCode !== nextCode) return inv;

      const targetAmount = sourceCode === nextCode ? sourceAmount : conv.amount;
      const targetRate = sourceCode === nextCode ? 1 : conv.rate;
      let nextPaidAmount = inv.paidAmount;
      let nextPaymentHistory = inv.paymentHistory;
      if (displayCode !== nextCode) {
        if (inv.paidAmount !== undefined && inv.paidAmount > 0) {
          const paidConv = convertCurrencyAmount(inv.paidAmount, displayCode, nextCode, snapshot.rates);
          if (paidConv.converted) nextPaidAmount = paidConv.amount;
        }
        if (inv.paymentHistory?.length) {
          nextPaymentHistory = inv.paymentHistory.map((entry) => {
            const entryConv = convertCurrencyAmount(entry.amount, displayCode, nextCode, snapshot.rates);
            return entryConv.converted ? { ...entry, amount: entryConv.amount } : entry;
          });
        }
      }

      const updatedInv: Invoice = {
        ...inv,
        amount: targetAmount,
        paidAmount: nextPaidAmount,
        ...(nextPaymentHistory ? { paymentHistory: nextPaymentHistory } : {}),
        currency: nextSymbol,
        originalAmount: sourceAmount,
        originalCurrency: sourceSymbol,
        originalCurrencyCode: sourceCode,
        fxRate: targetRate,
        timeline: [
          {
            id: `tl-fx-${Date.now()}-${inv.id}`,
            timestamp: new Date().toISOString(),
            type: 'owner_action',
            title: `Currency Converted (${displayCode} → ${nextCode})`,
            description: `Dashboard display updated to ${formatMoney(targetAmount, nextCode)}${sourceCode !== nextCode ? ` (from billed ${formatMoney(sourceAmount, sourceCode)} at 1 ${sourceCode} = ${targetRate.toFixed(4)} ${nextCode})` : ''}.`,
          },
          ...inv.timeline,
        ],
      };
      convertedInvoices.push(updatedInv);
      return updatedInv;
    });

    const nextPayments = payments.map((p) => {
      const srcCode =
        invoiceSourceByKey.get(p.invoiceId) ||
        invoiceSourceByKey.get(p.invoiceNumber) ||
        prevCode;
      if (srcCode === nextCode) return p;
      const conv = convertCurrencyAmount(p.amount, srcCode, nextCode, snapshot.rates);
      return conv.converted ? { ...p, amount: conv.amount } : p;
    });

    const nextFocusItems = focusItems.map((item) => {
      const srcCode = invoiceSourceByKey.get(item.invoiceId) || prevCode;
      if (srcCode === nextCode) return item;
      const conv = convertCurrencyAmount(item.amount, srcCode, nextCode, snapshot.rates);
      return conv.converted ? { ...item, amount: conv.amount } : item;
    });

    const nextCustomers: Record<string, CustomerProfile> = {};
    for (const [custId, cust] of Object.entries(customers)) {
      const custInvoices = nextInvoices.filter((inv) => inv.customerId === custId);
      if (custInvoices.length > 0) {
        const totalOut = custInvoices
          .filter((inv) => inv.status !== 'paid' && inv.currentStage !== 'Done')
          .reduce((sum, inv) => sum + inv.amount, 0);
        const totalPaid = custInvoices.reduce((sum, inv) => {
          const isSettled = inv.status === 'paid' || inv.currentStage === 'Done';
          return sum + (isSettled ? inv.amount : Number(inv.paidAmount || 0));
        }, 0);
        nextCustomers[custId] = {
          ...cust,
          totalOutstanding: Math.round((totalOut + Number.EPSILON) * 100) / 100,
          totalPaidLifetime: Math.round((totalPaid + Number.EPSILON) * 100) / 100,
        };
      } else {
        const outConv = convertCurrencyAmount(cust.totalOutstanding, prevCode, nextCode, snapshot.rates);
        const paidConv = convertCurrencyAmount(cust.totalPaidLifetime, prevCode, nextCode, snapshot.rates);
        nextCustomers[custId] = {
          ...cust,
          totalOutstanding: outConv.converted ? outConv.amount : cust.totalOutstanding,
          totalPaidLifetime: paidConv.converted ? paidConv.amount : cust.totalPaidLifetime,
        };
      }
    }

    setInvoices(nextInvoices);
    setPayments(nextPayments);
    setFocusItems(nextFocusItems);
    setCustomers(nextCustomers);

    const userId = updatedAccount.customer_uid || updatedAccount.uid || updatedAccount.id || 'local_user';
    const userEmail = updatedAccount.email;

    await Promise.all([
      ...convertedInvoices.map((inv) => saveInvoiceInDb(userId, inv, planTier, userEmail)),
      ...Object.values(nextCustomers).map((cust) => saveCustomerInDb(userId, cust, planTier, userEmail)),
      syncFocusItemsInDb(userId, nextFocusItems, planTier, userEmail),
    ]);

    try {
      const normalizedEmail = (userEmail || '').toLowerCase().trim();
      const payKey = `recovr_db_payments_${normalizedEmail || userId || 'guest'}_${planTier}`;
      localStorage.setItem(payKey, JSON.stringify(nextPayments));
    } catch {}

    if (convertedInvoices.length > 0) {
      addToast(
        'info',
        `Converted ${convertedInvoices.length} invoice${convertedInvoices.length === 1 ? '' : 's'} to ${nextCode}`,
        `Applied ${snapshot.source === 'live' ? 'live' : 'baseline'} FX exchange rates.`
      );
    }
  };

  return (
    <div className="flex h-screen overflow-hidden bg-[#F8F9FD] dark:bg-[#07080D] text-zinc-900 dark:text-zinc-100 transition-colors duration-150 relative">
      {/* Animated Mesh Drift background for dark mode */}
      <div className="absolute inset-0 z-0 pointer-events-none overflow-hidden hidden dark:block" aria-hidden="true">
        <MeshDriftShader className="opacity-40" />
        <div className="absolute inset-0 bg-[#07080D]/55" />
      </div>

      {/* Ambient gradient mesh that shows through the light-mode glass cards */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden -z-0 dark:hidden">
        <div className="absolute -top-32 left-1/3 h-[360px] w-[600px] rounded-full bg-purple-500/[0.11] blur-3xl" />
        <div className="absolute top-1/3 -right-24 h-[380px] w-[480px] rounded-full bg-indigo-500/[0.08] blur-3xl" />
        <div className="absolute bottom-0 -left-24 h-[320px] w-[420px] rounded-full bg-orange-500/[0.06] blur-3xl" />
      </div>
      
      {/* Left Sidebar Navigation (Replaces overcrowded horizontal navbar) */}
      <Sidebar
        activeTab={activeTab}
        setActiveTab={navigateToTab}
        planTier={planTier}
        setPlanTier={setPlanTier}
        isDark={isDark}
        setIsDark={setIsDark}
        selectedEntity={selectedEntity}
        setSelectedEntity={setSelectedEntity}
        entities={mockBusinessEntities}
        pendingActionsCount={focusItems.length}
        onOpenPlanSettings={() => setIsPlanSettingsOpen(true)}
        onOpenChannelSetup={() => setIsChannelSetupOpen(true)}
        quota={quota}
        channelTelemetry={channelTelemetry}
        channelCapabilities={channelCapabilities}
      />

      {/* Main Content Area */}
      <div className="relative z-10 flex-1 flex flex-col min-w-0 h-screen overflow-hidden">
        
        {/* Minimal Uncluttered Top Navbar with Live User Capsule & Landing Page switch */}
        <TopNavbar
          activeTab={activeTab}
          planTier={planTier}
          setPlanTier={setPlanTier}
          selectedEntity={selectedEntity}
          setSelectedEntity={setSelectedEntity}
          entities={entities}
          pendingActionsCount={focusItems.length}
          currentUser={currentUser}
          onOpenPlanSettings={() => setIsPlanSettingsOpen(true)}
          onOpenAccount={() => navigateToTab('account')}
          onSwitchToLanding={onSwitchToLanding}
          onSignOut={onSignOut}
          onOpenUpgrade={onOpenUpgrade}
        />

        {/* Scrollable Views Body */}
        <div className="flex-1 overflow-y-auto flex flex-col">
          <main className={`flex-1 w-full mx-auto ${activeTab === 'intake' ? '' : 'max-w-[2200px] px-[clamp(12px,2.2vw,48px)] py-5 sm:py-6'}`}>
          
          {/* VIEW 1: MAIN CLEAN DASHBOARD (Key Metrics + Customer Table) */}
          {activeTab === 'overview' && (
            <div className="space-y-6">
              {/* Key Metrics Row */}
              <ThreeQuestionsBar
                totalOwed={totalOwed}
                totalOverdue={totalOverdue}
                totalRecovered={totalRecovered}
                activeWorkflowsCount={activeAccountsCount}
                touchesTodayCount={touchesTodayCount}
                pendingOwnerItemsCount={focusItems.length}
                invoices={invoices}
                payments={verifiedPaymentsList}
                planTier={planTier}
                channelTelemetry={channelTelemetry}
                channelCapabilities={channelCapabilities}
                currency={accountCurrency}
                onViewLedger={() => navigateToTab('ledger')}
                onViewChannels={() => navigateToTab('forecast')}
                onScrollToFocus={() => navigateToTab('focus')}
              />

              {/* Distribution-only due-date and settlement intelligence */}
              <PeakStatsPanel invoices={invoices} payments={verifiedPaymentsList} currency={accountCurrency} />

              {/* Action queues built from live ledger and payment data */}
              <CourseDesignCardsPanel invoices={invoices} payments={verifiedPaymentsList} currency={accountCurrency} />

              {/* Customer Table */}
              <LedgerTableBlock
                invoices={invoices}
                payments={payments}
                selectedBucket={selectedBucket}
                onSelectBucket={setSelectedBucket}
                planTier={planTier}
                onRowClick={(inv) => setSelectedInvoiceForTimeline(inv)}
                onMarkPaid={handleMarkPaid}
                onViewProof={handleViewProof}
                onPauseResume={handleTogglePause}
                onResendNotice={handleResendNotice}
                onChangeBucket={handleChangeBucket}
                onAnswerTicket={handleAnswerTicket}
                onInspectRisk={(inv) => {
                  const cust = customers[inv.customerId];
                  if (cust) setSelectedCustomerForRisk(cust);
                }}
              />
            </div>
          )}

          {/* VIEW: STANDALONE RECOVERY LEDGER */}
          {activeTab === 'ledger' && (
            <div className="space-y-6">
              <LedgerTableBlock
                invoices={invoices}
                payments={payments}
                selectedBucket={selectedBucket}
                onSelectBucket={setSelectedBucket}
                planTier={planTier}
                onRowClick={(inv) => setSelectedInvoiceForTimeline(inv)}
                onMarkPaid={handleMarkPaid}
                onViewProof={handleViewProof}
                onPauseResume={handleTogglePause}
                onResendNotice={handleResendNotice}
                onChangeBucket={handleChangeBucket}
                onAnswerTicket={handleAnswerTicket}
                onInspectRisk={(inv) => {
                  const cust = customers[inv.customerId];
                  if (cust) setSelectedCustomerForRisk(cust);
                }}
              />
            </div>
          )}

          {/* VIEW: APPROVALS & TODAY'S FOCUS */}
          {activeTab === 'focus' && (
            <div>
              <TodaysFocusBlock
                items={focusItems}
                planTier={planTier}
                currency={accountCurrency}
                resolvingItemId={resolvingDuplicateId}
                onActionClick={handleFocusAction}
                onUpgradePrompt={() => handleUpgradePrompt('growth')}
                onViewDetails={(item) => {
                  const targetRowId = item.details?.newInvoiceId ? String(item.details.newInvoiceId) : null;
                  const inv =
                    (targetRowId ? invoices.find((i) => String(i.id) === targetRowId) : undefined) ||
                    invoices.find((i) => i.invoiceNumber === item.invoiceId);
                  if (inv) setSelectedInvoiceForTimeline(inv);
                }}
              />
            </div>
          )}

          {/* VIEW 2: SMART INVOICE INTAKE & OCR (kept mounted so multi-file batches survive tab switches) */}
          <div
            key={currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'guest'}
            className={activeTab === 'intake' ? undefined : 'hidden'}
          >
            <InvoiceIntakeBlock
              planTier={planTier}
              currentUser={currentUser}
              existingInvoices={invoices}
              onAddInvoice={handleAddInvoice}
              onInvoiceApproved={handleApprovedInvoice}
              onUpgradePrompt={handleUpgradePrompt}
              quota={quota}
            />
          </div>

          {/* VIEW 3: SEQUENCE STUDIO (BRD Feature #5) */}
          {activeTab === 'sequence' && (
            <div>
              <SequenceEngineBlock
                planTier={planTier}
                currentUser={currentUser}
                onUpgradePrompt={handleUpgradePrompt}
                quota={quota}
              />
            </div>
          )}

          {/* VIEW 7: SIGNED-IN USER PROFILE & ACCOUNT DETAILS */}
          {activeTab === 'account' && (
            <AccountProfileView
              user={currentUser || null}
              onSaved={handleAccountProfileSaved}
              onToast={addToast}
            />
          )}

          {/* VIEW 6: FORECAST, STAGES & CHANNELS */}
          {activeTab === 'forecast' && (
            <div className="space-y-6">
              <ForecastAndTeamBlock
                invoices={invoices}
                payments={verifiedPaymentsList}
                planTier={planTier}
                currency={accountCurrency}
                onUpgradePrompt={() => handleUpgradePrompt('growth')}
              />

              <StagesAndChannelsBlock
                invoices={invoices}
                payments={verifiedPaymentsList}
                channelTelemetry={channelTelemetry}
                planTier={planTier}
                channelCapabilities={channelCapabilities}
                voiceLimitReached={quota.isVoiceLimitReached}
                currency={accountCurrency}
                onUpgradePrompt={() => handleUpgradePrompt('basic')}
                onFilterByStage={() => {
                  setSelectedBucket('all');
                  navigateToTab('overview');
                }}
              />
            </div>
          )}

        </main>

        {/* Footer */}
        <footer className="border-t border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#07080D] py-4 text-xs text-zinc-500 mt-auto">
          <div className="max-w-[2200px] mx-auto px-[clamp(12px,2.2vw,48px)] flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="flex items-center gap-2 font-mono">
              <img
                src={isDark ? '/scalepods-logo-white.png' : '/scalepods-logo-dark.png'}
                alt="ScalePods"
                className="h-3.5 w-auto object-contain"
              />
              <span>• Receivables Recovery System</span>
            </div>
          </div>
        </footer>
        </div>

      </div>

      {/* Slide-out Timeline & Profile Drawer */}
      <TimelineDrawer
        invoice={selectedInvoiceForTimeline}
        customer={selectedInvoiceForTimeline ? customers[selectedInvoiceForTimeline.customerId] : null}
        planTier={planTier}
        onClose={() => setSelectedInvoiceForTimeline(null)}
        onMarkPaid={handleMarkPaid}
        onViewProof={handleViewProof}
        onPauseResume={handleTogglePause}
        onResendNotice={handleResendNotice}
        onChangeBucket={handleChangeBucket}
        onAnswerTicket={handleAnswerTicket}
        onInspectRisk={(cust) => setSelectedCustomerForRisk(cust)}
        onApproveSettlement={handleApproveSettlement}
      />

      {/* Record Payment Modal (payment type + note) */}
      <MarkPaidModal
        invoice={selectedInvoiceForMarkPaid}
        onClose={() => setSelectedInvoiceForMarkPaid(null)}
        onConfirmMarkPaid={handleConfirmMarkPaid}
      />

      {/* Wire Remittance Proof Modal */}
      <ProofModal
        invoice={selectedInvoiceForProof}
        proof={selectedInvoiceForProof?.proofFile || null}
        signedDownloadUrl={proofSignedUrl}
        onClose={() => {
          setSelectedInvoiceForProof(null);
          setProofSignedUrl(null);
        }}
        onConfirmVerification={handleConfirmVerification}
      />

      {/* Pause Outreach Modal */}
      <PauseModal
        invoice={selectedInvoiceForPause}
        onClose={() => setSelectedInvoiceForPause(null)}
        onConfirmPause={handleConfirmPause}
      />

      {/* Change Bucket Modal */}
      <ChangeBucketModal
        invoice={selectedInvoiceForBucket}
        onClose={() => setSelectedInvoiceForBucket(null)}
        onConfirmChangeBucket={handleConfirmChangeBucket}
      />

      {/* Answer Ticket Modal */}
      <AnswerTicketModal
        invoice={selectedInvoiceForTicket}
        onClose={() => setSelectedInvoiceForTicket(null)}
        onConfirmSendReply={handleConfirmSendReply}
      />

      {/* Customer Risk & Tone Control Modal */}
      <CustomerRiskModal
        customer={selectedCustomerForRisk}
        onClose={() => setSelectedCustomerForRisk(null)}
      />

      {/* Plan Settings, Quotas & Safety Modal (Feature #13) */}
      {isPlanSettingsOpen && (
        <PlanSettingsModal
          currentTier={planTier}
          quota={quota}
          invoices={invoices}
          onUpdateChannelOptOut={handleUpdateChannelOptOut}
          customerUid={currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user'}
          onToast={addToast}
          onOpenUpgrade={onOpenUpgrade}
          onSelectTier={(_tier) => {
            setIsPlanSettingsOpen(false);
            if (onOpenUpgrade) {
              onOpenUpgrade();
            }
          }}
          onClose={() => setIsPlanSettingsOpen(false)}
        />
      )}

      {/* Outreach Channel Setup Modal (AI, Call, Email, WhatsApp) */}
      {isChannelSetupOpen && (
        <ChannelSetupModal
          customerUid={currentUser?.customer_uid || currentUser?.uid || currentUser?.id || 'local_user'}
          customerEmail={currentUser?.email || ''}
          onToast={addToast}
          onClose={() => setIsChannelSetupOpen(false)}
        />
      )}

      {/* Notification Toast Stack */}
      <NotificationToast toasts={toasts} onDismiss={removeToast} />

    </div>
  );
}

export { DashboardView as App };
export default DashboardView;
