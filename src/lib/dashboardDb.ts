import { supabase, isSupabaseConfigured } from './supabase';
import { 
  Invoice, 
  CustomerProfile, 
  FocusItem, 
  PaymentRecord,
  PaymentTranche,
  PlanTier,
  InvoiceStatus,
  CustomerRiskTier,
  ChannelType,
  TimelineEvent,
  ProofFile,
  OutreachFlow,
  OutreachFlowStep
} from '../dashboard/types/dashboard';
import { normalizeRecoverySequence } from './recoverySchedule';
import { collectStepDeliveries, parseOutreachDate } from './outreachFields.mjs';
import { getCurrencyCode, getCurrencySymbol } from './currency';
import {
  clampRiskScore,
  computeDeterministicRisk,
  getRiskTierFromScore,
  recommendSequenceForRiskScore,
} from './riskScoring.mjs';
import { getInvoiceSequenceType } from './sequenceType';
import {
  extractChannelTelemetryFromRows,
  type ChannelTelemetryMap,
} from '../dashboard/utils/pipelineAnalytics.mjs';
import {
  buildLifecycleTimelineFromRow,
  serializeAuditLog,
} from './auditTimeline.mjs';

// --------------------------------------------------------------------------
// Consolidated Recovery Outreach Table
// --------------------------------------------------------------------------
export function getRecoveryTableName(_tier?: PlanTier | string): string {
  // Single consolidated recovery_outreach table for all tiers
  return 'recovery_outreach';
}

const getInvoicesKey = (userId: string, tier: string, email?: string) => 
  `recovr_db_invoices_${(email || userId || 'guest').toLowerCase().trim()}_${tier}`;
const getCustomersKey = (userId: string, tier: string, email?: string) => 
  `recovr_db_customers_${(email || userId || 'guest').toLowerCase().trim()}_${tier}`;
const getFocusKey = (userId: string, tier: string, email?: string) => 
  `recovr_db_focus_${(email || userId || 'guest').toLowerCase().trim()}_${tier}`;
const getPaymentsKey = (userId: string, tier: string, email?: string) => 
  `recovr_db_payments_${(email || userId || 'guest').toLowerCase().trim()}_${tier}`;

// --------------------------------------------------------------------------
// Row <-> Model Adapters for recovery_outreach table
// --------------------------------------------------------------------------

/**
 * Approvals are driven exclusively by recovery_outreach."Escalation".
 * Empty / null values mean the row is not queued for owner approval.
 */
export function getEscalationValue(row: any): string {
  const raw = row?.Escalation ?? row?.escalation;
  if (raw === null || raw === undefined) return '';
  return String(raw).trim();
}

function normalizePaymentHistory(raw: unknown): PaymentTranche[] {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const tranches: PaymentTranche[] = [];
  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, any>;
    const amount = Number(rec.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    tranches.push({
      id: String(rec.id || `tranche-${i + 1}`),
      amount,
      paymentMethod: String(rec.paymentMethod || 'Bank Settlement'),
      ...(rec.paymentNote ? { paymentNote: String(rec.paymentNote) } : {}),
      ...(rec.bankReference ? { bankReference: String(rec.bankReference) } : {}),
      settledAt: String(rec.settledAt || new Date().toISOString()),
      ...(rec.isPartial !== undefined ? { isPartial: Boolean(rec.isPartial) } : {}),
    });
  }
  return tranches;
}

function formatDistinctPaymentTypes(
  history: PaymentTranche[] | undefined,
  fallbackType?: string | null
): string | null {
  const seen = new Set<string>();
  const methods: string[] = [];
  for (const entry of history || []) {
    const m = String(entry.paymentMethod || '').trim();
    if (!m || seen.has(m.toLowerCase())) continue;
    seen.add(m.toLowerCase());
    methods.push(m);
  }
  if (methods.length > 0) return methods.join(', ');
  const fb = String(fallbackType || '').trim();
  return fb || null;
}

function formatCombinedPaymentNotes(
  history: PaymentTranche[] | undefined,
  fallbackNote?: string | null
): string | null {
  const entries = history || [];
  const withNotes = entries.filter((e) => String(e.paymentNote || '').trim().length > 0);
  if (withNotes.length === 0) {
    const fb = String(fallbackNote || '').trim();
    return fb || null;
  }
  if (entries.length <= 1 && withNotes.length === 1) {
    return String(withNotes[0].paymentNote).trim();
  }
  return withNotes
    .map((e) => `${e.paymentMethod}: ${String(e.paymentNote).trim()}`)
    .join(' | ');
}

function getTodayIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function autoResumeExpiredPauses(invoices: Invoice[]): {
  invoices: Invoice[];
  resumed: Invoice[];
} {
  const todayIso = getTodayIsoLocal();
  const resumed: Invoice[] = [];
  const nextInvoices = invoices.map((inv) => {
    if (inv.status !== 'paused' || !inv.pauseUntil || inv.pauseUntil >= todayIso) {
      return inv;
    }
    const resumedStatus: InvoiceStatus = inv.promisedDate ? 'promise' : 'active';
    const nextInv: Invoice = {
      ...inv,
      status: resumedStatus,
      pauseUntil: undefined,
      pauseReason: undefined,
      timeline: [
        {
          id: `evt-autoresume-${inv.id}-${Date.now()}`,
          timestamp: new Date().toISOString(),
          type: 'owner_action',
          title: 'Outreach Auto-Resumed',
          description: `Scheduled hold ended (${inv.pauseUntil}); cadence restored to ${resumedStatus === 'promise' ? 'Promised' : 'Active'}.`,
        },
        ...inv.timeline,
      ],
    };
    resumed.push(nextInv);
    return nextInv;
  });
  return { invoices: nextInvoices, resumed };
}

function normalizeConfigDate(value: unknown): string {
  const str = String(value || '').trim();
  if (!str) return '';
  const iso = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const indian = str.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})$/);
  if (indian) {
    const year = indian[3].length === 2 ? `20${indian[3]}` : indian[3];
    return `${year}-${indian[2].padStart(2, '0')}-${indian[1].padStart(2, '0')}`;
  }
  return '';
}

function deriveStepDate(dueDate: string, day: number): string {
  const base = normalizeConfigDate(dueDate);
  if (!base) return '';
  const date = new Date(`${base}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + day);
  return date.toISOString().slice(0, 10);
}

/** Turn the outreach row's saved cadence into the flow rendered by the drawer. */
function parseOutreachFlow(row: any, dueDate: string): OutreachFlow | undefined {
  const raw = row?.custom_sequence_config ?? row?.Custom_Sequence_Config;
  if (!raw) return undefined;

  let parsed: any = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }

  const rawSteps = Array.isArray(parsed?.sequence) ? parsed.sequence : [];
  if (rawSteps.length === 0) return undefined;

  const normalized = normalizeRecoverySequence(rawSteps);
  if (normalized.length === 0) return undefined;

  const channelCounts: Record<ChannelType, number> = { email: 0, whatsapp: 0, voice: 0 };
  const steps: OutreachFlowStep[] = normalized.map((step, index) => {
    const sourceStep =
      rawSteps.find(
        (candidate: any) =>
          step.id && String(candidate?.id || '') === String(step.id),
      ) ||
      rawSteps.find((candidate: any) => Number(candidate?.day) === step.day) ||
      rawSteps[index];

    const channels = step.channels as OutreachFlowStep['channels'];
    const deliveries = collectStepDeliveries(row, channels, channelCounts);
    const savedDeliveryDate = deliveries.find((delivery) => delivery.sentDate)?.sentDate || '';

    return {
      ...step,
      channels,
      // The outreach table is authoritative: if automation rewrote
      // email_N_date / wa_N_date / call_N_date, show that date even when the
      // saved sequence config still has the original scheduled_date.
      scheduledDate:
        savedDeliveryDate ||
        normalizeConfigDate(sourceStep?.scheduled_date) ||
        deriveStepDate(dueDate, step.day),
      completed: deliveries.some((delivery) => delivery.sent),
      deliveries,
    };
  });

  const sourceLabel = String(parsed?.source || '').toLowerCase();
  const totalDays = Number(parsed?.totalDays);
  return {
    source:
      sourceLabel === 'local'
        ? 'local'
        : sourceLabel === 'fallback'
          ? 'default'
          : 'saved',
    ...(Number.isFinite(totalDays) && totalDays > 0 ? { totalDays } : {}),
    steps,
  };
}

export function recoveryRowToInvoice(row: any, defaultCurrency = 'INR'): Invoice {
  const amount = Number(row.overdue_amount || row.debit || row.running_balance || 0);
  const invoiceNumber = row.bill_no || row.voucher_no || `INV-${row.id}`;
  const partyName = row.party_name || 'Valued Debtor';
  const customerEmail = row.email || '';
  const customerPhone = row.phone || '';
  const fallbackSymbol = getCurrencySymbol(defaultCurrency, '₹');
  const rawDisplayCurrency =
    (row.currency && /^[A-Z]{3}$/i.test(String(row.currency).trim()) ? row.currency : null) ??
    row.currency_code ??
    row.currency ??
    fallbackSymbol;
  const currency = getCurrencySymbol(rawDisplayCurrency, fallbackSymbol);

  // 1. Calculate Days Overdue & Due Date
  let daysOverdue = 0;
  let dueDate = '';

  if (row.transaction_date) {
    const txDate = new Date(row.transaction_date);
    if (!isNaN(txDate.getTime())) {
      dueDate = txDate.toISOString().split('T')[0];
      const diffTime = Date.now() - txDate.getTime();
      daysOverdue = Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));
    }
  } else if (row.oldest_due_date) {
    const dDate = new Date(row.oldest_due_date);
    if (!isNaN(dDate.getTime())) {
      dueDate = dDate.toISOString().split('T')[0];
      const diffTime = Date.now() - dDate.getTime();
      daysOverdue = Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));
    }
  }

  if (row.max_overdue_days && !isNaN(Number(row.max_overdue_days))) {
    daysOverdue = Math.max(daysOverdue, Number(row.max_overdue_days));
  }

  // 2. Derive Ageing Bucket
  let bucket: 'early' | '15+' | '30+' | '60+' = 'early';
  let bucketTone = 'Gentle Courtesy';
  if (daysOverdue >= 60) {
    bucket = '60+';
    bucketTone = 'Executive Hold';
  } else if (daysOverdue >= 30) {
    bucket = '30+';
    bucketTone = 'Formal Recovery';
  } else if (daysOverdue >= 15) {
    bucket = '15+';
    bucketTone = 'Firm Demand';
  } else {
    bucket = 'early';
    bucketTone = 'Gentle Courtesy';
  }

  // 3. Status mapping
  let status: InvoiceStatus = 'active';
  const rawStatus = (row.status || '').toLowerCase().trim();
  const rawClosed = (row.closed || '').toLowerCase().trim();

  if (rawClosed === 'yes' || rawClosed === 'true' || rawStatus === 'paid' || rawStatus === 'closed') {
    status = 'paid';
  } else if (rawStatus === 'paused') {
    status = 'paused';
  } else if (rawStatus === 'dispute' || rawStatus === 'disputed' || row.dispute === 'yes' || row.dispute === 'true') {
    status = 'disputed';
  } else if (rawStatus === 'promise' || rawStatus === 'promised') {
    status = 'promise';
  }

  // 4. Calculate Risk Score (0-100) & Risk Tier
  // Prioritize persisted AI risk score and reason from recovery_outreach table
  const rawRiskScore = row.risk_score !== null && row.risk_score !== undefined ? Number(row.risk_score) : null;
  let riskScore: number;
  let riskReason = (row.risk_reason || '').trim() || undefined;

  if (rawRiskScore !== null && !isNaN(rawRiskScore)) {
    // Database has a validated AI / historical score
    riskScore = clampRiskScore(rawRiskScore);
  } else {
    const det = computeDeterministicRisk({
      due_date: dueDate || row.oldest_due_date || null,
      max_overdue_days: daysOverdue,
      overdue_amount: amount,
      currency,
      currency_code: row.currency_code || getCurrencyCode(currency),
      gstin: row.gstin || null,
      email: customerEmail || null,
      phone: customerPhone || null,
      dispute: row.dispute || (status === 'disputed' ? 'yes' : 'no'),
      sentiment: row.sentiment || null,
      sentiment_score: row.sentiment_score ?? null,
    });
    riskScore = det.risk_score;
    if (!riskReason) riskReason = det.risk_reason;
  }

  const riskTier: CustomerRiskTier = getRiskTierFromScore(riskScore);

  // 5. Scan Touchpoints for Last Outreach (email_*, wa_*, voice_*)
  let latestSentAt: Date | null = null;
  let latestChannel: ChannelType = 'email';
  let latestActionName = '';

  for (let i = 1; i <= 10; i++) {
    // Check Voice
    const voiceSent = row[`voice_${i}_sent_at`] || row[`call_${i}_sent_at`];
    if (voiceSent) {
      const d = new Date(voiceSent);
      if (!isNaN(d.getTime()) && (!latestSentAt || d > latestSentAt)) {
        latestSentAt = d;
        latestChannel = 'voice';
        latestActionName = `AI Voice Call ${i} Attempted`;
      }
    }
    // Check WhatsApp
    const waSent = row[`wa_${i}_sent_at`];
    if (waSent) {
      const d = new Date(waSent);
      if (!isNaN(d.getTime()) && (!latestSentAt || d > latestSentAt)) {
        latestSentAt = d;
        latestChannel = 'whatsapp';
        latestActionName = `WhatsApp Notice ${i} Delivered`;
      }
    }
    // Check Email
    const emailSent = row[`email_${i}_sent_at`];
    if (emailSent) {
      const d = new Date(emailSent);
      if (!isNaN(d.getTime()) && (!latestSentAt || d > latestSentAt)) {
        latestSentAt = d;
        latestChannel = 'email';
        latestActionName = `Email Reminder ${i} Sent`;
      }
    }
  }

  let lastTouch = {
    channel: latestChannel,
    action: latestActionName || (row.next_action ? `Next: ${row.next_action}` : 'Cycle Initialized'),
    timestamp: latestSentAt ? latestSentAt.toISOString() : (row.cycle_started_date || row.created_at || 'Recently'),
  };

  // 6. Current Stage
  let currentStage: Invoice['currentStage'] = 'Friendly';
  const rawStage = (row.current_stage || '').toLowerCase();
  if (rawStage.includes('legal') || rawStage.includes('executive')) {
    currentStage = 'Executive/Legal Hold';
  } else if (rawStage.includes('escalat')) {
    currentStage = 'Escalation';
  } else if (rawStage.includes('firm')) {
    currentStage = 'Firm';
  } else if (status === 'paid') {
    currentStage = 'Done';
  }

  // 7. Lifecycle Audit Timeline (outreach sequence touchpoints are excluded;
  // those live in InvoiceOutreachFlow)
  const paymentHistory = normalizePaymentHistory(row.payment_history);
  const pauseUntilValue = row.pause_until
    ? normalizeConfigDate(row.pause_until) || String(row.pause_until).slice(0, 10)
    : undefined;
  const pauseReasonValue = String(row.pause_reason || '').trim() || undefined;
  const escalationValue = getEscalationValue(row) || undefined;
  const isPaidStatus =
    status === 'paid' ||
    String(row.closed || '').toLowerCase().trim() === 'yes' ||
    String(row.closed || '').toLowerCase().trim() === 'true';
  const promisedDateValue =
    row.promised_date || (!isPaidStatus ? row.Payment_Date : undefined) || undefined;
  const optedOutChannels: ChannelType[] = Array.isArray(row.opted_out_channels)
    ? row.opted_out_channels
        .map((c: any) => String(c || '').trim().toLowerCase())
        .filter((c: string): c is ChannelType => c === 'email' || c === 'whatsapp' || c === 'voice')
    : [];

  const timeline: TimelineEvent[] = buildLifecycleTimelineFromRow(row, {
    status,
    amount,
    currency,
    invoiceNumber,
    partyName,
    escalationValue,
    paymentHistory,
    pauseUntilValue,
    pauseReasonValue,
    promisedDateValue,
  });

  const outreachSequence = parseOutreachFlow(row, dueDate || row.due_date || '');
  const { voiceCallsSent, preDueVoiceCallsSent } = countRowVoiceCalls(
    row,
    dueDate || row.due_date || '',
    outreachSequence
  );
  const detectedSeqType = getInvoiceSequenceType({ outreachSequence });
  const cadence =
    detectedSeqType === 'light' || detectedSeqType === 'standard' || detectedSeqType === 'intensive'
      ? detectedSeqType
      : recommendSequenceForRiskScore(riskScore);

  const rawOrigCode =
    (row.original_currency && /^[A-Z]{3}$/i.test(String(row.original_currency).trim())
      ? row.original_currency
      : null) ||
    row.original_currency_code ||
    row.original_currency;
  const resolvedOrigCode = rawOrigCode ? getCurrencyCode(rawOrigCode, '') : '';
  const resolvedOrigSymbol = resolvedOrigCode
    ? getCurrencySymbol(resolvedOrigCode, resolvedOrigCode)
    : row.original_currency
      ? getCurrencySymbol(row.original_currency, String(row.original_currency))
      : '';

  const isPaidRow = status === 'paid' || rawClosed === 'yes' || rawClosed === 'true';
  const paidCredit = Number(row.credit);
  const historyTotal = paymentHistory.reduce((sum, entry) => sum + entry.amount, 0);
  const paidAmount =
    !isPaidRow && Number.isFinite(paidCredit) && paidCredit > 0
      ? paidCredit
      : isPaidRow && Number(row.Final_Amount) > 0
        ? Number(row.Final_Amount)
        : historyTotal > 0
          ? historyTotal
          : undefined;

  return {
    id: String(row.id),
    invoiceNumber,
    ...(row.gstin ? { gstin: String(row.gstin).trim() } : {}),
    customerId: `cust-${row.id}`,
    customerName: partyName,
    customerEmail,
    customerPhone,
    customerCompany: partyName,
    amount,
    currency,
    ...(paidAmount !== undefined ? { paidAmount } : {}),
    ...(paymentHistory.length > 0 ? { paymentHistory } : {}),
    ...(row.original_amount !== null && row.original_amount !== undefined && !isNaN(Number(row.original_amount))
      ? { originalAmount: Number(row.original_amount) }
      : {}),
    ...(resolvedOrigSymbol ? { originalCurrency: resolvedOrigSymbol } : {}),
    ...(resolvedOrigCode ? { originalCurrencyCode: resolvedOrigCode } : {}),
    ...(row.fx_rate !== null && row.fx_rate !== undefined && !isNaN(Number(row.fx_rate))
      ? { fxRate: Number(row.fx_rate) }
      : {}),
    dueDate: dueDate || new Date().toISOString().split('T')[0],
    daysOverdue,
    bucket,
    bucketTone,
    status,
    riskScore,
    riskTier,
    riskReason,
    cadence,
    currentStage,
    escalation: getEscalationValue(row) || undefined,
    lastTouch,
    nextScheduledStep: row.next_action || (daysOverdue > 21 ? 'Manual Review' : 'Day 1 Friendly Email'),
    hasProofFile: Boolean(row.proof_name || row.proof_url),
    ...(row.proof_name || row.proof_url
      ? {
          proofFile: {
            id: `prf-${row.id}`,
            filename: String(row.proof_name || 'Customer_Payment_Proof'),
            fileType: String(row.proof_name || '').toLowerCase().endsWith('.png')
              ? 'png'
              : String(row.proof_name || '').toLowerCase().match(/\.jpe?g$/)
                ? 'jpeg'
                : 'pdf',
            uploadDate: String(row.proof_uploaded_at || row.updated_at || new Date().toISOString()),
            amountReported: amount,
            bankReference: pauseReasonValue || getEscalationValue(row) || 'Customer Portal',
            customerName: partyName,
            status: isPaidRow ? 'verified' : 'pending_review',
            ...(row.proof_url ? { previewUrl: String(row.proof_url) } : {}),
          },
        }
      : {}),
    hasTicket: false,
    hasDispute: Boolean(row.dispute === 'yes' || row.dispute === 'true'),
    disputeReason: row.dispute_reason || (row.dispute === 'yes' ? 'Dispute flagged during recovery' : undefined),
    promisedDate: promisedDateValue,
    ...(pauseUntilValue ? { pauseUntil: pauseUntilValue } : {}),
    ...(pauseReasonValue ? { pauseReason: pauseReasonValue } : {}),
    timeline,
    outreachSequence,
    voiceCallsSent,
    preDueVoiceCallsSent,
    ...(optedOutChannels.length > 0 ? { optedOutChannels } : {}),
  };
}

const VOICE_FAILED_STATUS_RE = /fail|bounce|undeliver|error|reject|invalid|blocked/;

function countRowVoiceCalls(
  row: any,
  dueDate: string,
  outreachSequence?: OutreachFlow
): { voiceCallsSent: number; preDueVoiceCallsSent: number } {
  const voiceSteps = (outreachSequence?.steps || []).filter((step) =>
    step.channels.includes('voice')
  );
  const normalizedDueDate = dueDate ? String(dueDate).slice(0, 10) : '';
  let voiceCallsSent = 0;
  let preDueVoiceCallsSent = 0;

  for (let i = 1; i <= 10; i += 1) {
    const rawDate = row?.[`call_${i}_date`] ?? row?.[`voice_${i}_date`];
    const sentAt = row?.[`call_${i}_sent_at`] ?? row?.[`voice_${i}_sent_at`];
    const rawStatus = row?.[`call_${i}_status`] ?? row?.[`voice_${i}_status`];
    const recording = row?.[`call_${i}_recording_url`] ?? row?.[`voice_${i}_recording_url`];

    const parsed = parseOutreachDate(rawDate);
    const status = String(rawStatus || '').trim().toLowerCase();
    const isFailed = VOICE_FAILED_STATUS_RE.test(status);
    const isSent = Boolean(
      parsed.sent ||
        sentAt ||
        recording ||
        (status && !isFailed && status !== 'scheduled' && status !== 'pending')
    );

    if (!isSent) continue;

    voiceCallsSent += 1;
    const step = voiceSteps[i - 1];
    const isPreDueByStep = Boolean(step && (step.day < 0 || step.phase === 'before_due'));
    const sentDateIso = parsed.date || (sentAt ? String(sentAt).slice(0, 10) : '');
    const isPreDueByDate = Boolean(normalizedDueDate && sentDateIso && sentDateIso < normalizedDueDate);
    if (isPreDueByStep || isPreDueByDate) {
      preDueVoiceCallsSent += 1;
    }
  }

  return { voiceCallsSent, preDueVoiceCallsSent };
}

export function invoiceToRecoveryRow(
  inv: Invoice, 
  extraProps: Record<string, any> = {},
  user?: { id?: string; customer_uid?: string; email?: string; name?: string; companyName?: string }
): Record<string, any> {
  const clientUid = user?.customer_uid || user?.id || extraProps.customer_uid || null;
  const clientEmail = (user?.email || extraProps.customer_email || '').toLowerCase().trim() || null;
  const clientName = user?.companyName || user?.name || extraProps.customer_name || null;
  const currencyCode = getCurrencyCode(inv.currency, 'INR');
  const originalCurrencyCode = getCurrencyCode(
    inv.originalCurrencyCode || inv.originalCurrency || currencyCode,
    currencyCode
  );

  return {
    party_name: inv.customerCompany || inv.customerName,
    email: inv.customerEmail,
    phone: inv.customerPhone,
    gstin: inv.gstin || null,
    bill_no: inv.invoiceNumber,
    voucher_no: extraProps.voucher_no || `VCH-${inv.invoiceNumber}`,
    currency: currencyCode,
    overdue_amount: String(inv.amount),
    original_amount: String(inv.originalAmount ?? inv.amount),
    original_currency: originalCurrencyCode,
    fx_rate: inv.fxRate ?? null,
    running_balance: inv.status === 'paid' ? '0' : String(inv.amount),
    debit: String(inv.amount),
    credit: '0',
    current_stage: inv.currentStage,
    next_action: inv.nextScheduledStep || 'Day 1 Friendly Email',
    next_action_date: inv.dueDate,
    status:
      inv.status === 'paid'
        ? 'Paid'
        : inv.status === 'paused'
          ? 'Paused'
          : inv.status === 'disputed'
            ? 'Disputed'
            : inv.status === 'promise'
              ? 'Promise'
              : 'Active',
    closed: inv.status === 'paid' ? 'yes' : 'no',
    dispute: inv.hasDispute ? 'yes' : 'no',
    ...(inv.disputeReason ? { dispute_reason: inv.disputeReason } : {}),
    ...(inv.escalation ? { Escalation: inv.escalation } : {}),
    ...(inv.pauseReason ? { pause_reason: inv.pauseReason } : {}),
    ...(inv.pauseUntil ? { pause_until: inv.pauseUntil } : {}),
    ...(inv.promisedDate ? { promised_date: inv.promisedDate } : {}),
    ...(inv.optedOutChannels ? { opted_out_channels: inv.optedOutChannels } : {}),
    ...(inv.timeline ? { audit_log: serializeAuditLog(inv.timeline) } : {}),
    transaction_date: inv.dueDate,
    oldest_due_date: inv.dueDate,
    max_overdue_days: String(inv.daysOverdue),
    risk_score: inv.riskScore ?? null,
    risk_reason: inv.riskReason ?? null,
    updated_at: new Date().toISOString(),
    Final_Amount: inv.status === 'paid' ? String(inv.amount) : null,
    Payment_Date: inv.status === 'paid' ? new Date().toISOString() : null,

    // Recovr Client Account (Tenant Owner)
    customer_uid: clientUid,
    customer_email: clientEmail,
    customer_name: clientName,
    plan_tier: extraProps.plan_tier || 'free',
    ...extraProps,
  };
}

export function recoveryRowsToCustomers(invoices: Invoice[]): Record<string, CustomerProfile> {
  const map: Record<string, CustomerProfile> = {};

  for (const inv of invoices) {
    const custId = inv.customerId;
    if (!map[custId]) {
      map[custId] = {
        id: custId,
        name: inv.customerName,
        company: inv.customerCompany,
        email: inv.customerEmail,
        phone: inv.customerPhone,
        bucket: inv.bucket,
        riskScore: inv.riskScore,
        riskTier: inv.riskTier,
        riskReason: inv.riskReason,
        cadence: inv.cadence,
        isLockedByOwner: false,
        lastUpdatedAfterPayment: 'Recently',
        whyExplanation: inv.riskReason || `${inv.customerCompany} has ${getCurrencySymbol(inv.currency)}${inv.amount.toLocaleString('en-IN')} in active recovery.`,
        historyFactors: {
          latePaymentsCount: inv.daysOverdue > 0 ? 1 : 0,
          avgDaysLate: inv.daysOverdue,
          promisesKept: 0,
          promisesBroken: 0,
          disputesCount: inv.hasDispute ? 1 : 0,
          partPaymentHabits: 'rare',
        },
        scoreBreakdown: inv.riskReason
          ? [
              {
                factor: 'AI Credit Risk Assessment',
                impact: inv.riskTier === 'high_risk' ? 'High' : inv.riskTier === 'watch' ? 'Medium' : 'Low',
                points: inv.riskScore,
                isPositive: inv.riskScore >= 70,
                explanation: inv.riskReason,
              },
            ]
          : [
              {
                factor: 'Overdue Ageing',
                impact: inv.daysOverdue > 30 ? 'High' : 'Medium',
                points: inv.daysOverdue > 30 ? -35 : -10,
                isPositive: false,
                explanation: `${inv.daysOverdue} days since issue`,
              },
            ],
        totalOutstanding: inv.amount,
        totalPaidLifetime: inv.status === 'paid' ? inv.amount : 0,
        avgPaymentDays: inv.daysOverdue,
        primaryContact: inv.customerName,
        recentConversations: [
          {
            channel: inv.lastTouch.channel,
            date: inv.lastTouch.timestamp,
            snippet: inv.lastTouch.action,
            sentiment: 'neutral',
          },
        ],
      };
    } else {
      map[custId].totalOutstanding += inv.amount;
      if (inv.status === 'paid') {
        map[custId].totalPaidLifetime += inv.amount;
      }
    }
  }

  return map;
}

export function isDuplicateEscalation(escalation?: string | null): boolean {
  return String(escalation || '').toLowerCase().includes('duplicate invoice');
}

export function parseDuplicateRefId(escalation?: string | null): string | null {
  const match = String(escalation || '').match(/\[ref:([^\]]+)\]/i);
  return match?.[1] ? String(match[1]).trim() : null;
}

export function stripDuplicateRefTag(escalation?: string | null): string {
  return String(escalation || '').replace(/\s*\[ref:[^\]]+\]/gi, '').trim();
}

export function formatManualDuplicateEscalation(
  billNo?: string | null,
  existingId?: string | number | null
): string {
  const cleanBill = String(billNo || '').trim() || 'Unknown';
  const ref = existingId !== undefined && existingId !== null ? ` [ref:${existingId}]` : '';
  return `Duplicate invoice review — #${cleanBill} matches an existing invoice${ref}`;
}

export function findMatchingDuplicateInvoice(
  invoices: Invoice[],
  billNo?: string | null,
  gstin?: string | null
): Invoice | undefined {
  const cleanBill = String(billNo || '').trim();
  if (!cleanBill) return undefined;
  const cleanGstin = String(gstin || '').trim();

  const matches = invoices.filter((inv) => {
    if ((inv.invoiceNumber || '').trim() !== cleanBill) return false;
    if (cleanGstin) {
      return (inv.gstin || '').trim() === cleanGstin;
    }
    return true;
  });

  if (matches.length === 0) return undefined;
  return matches.find((inv) => !isDuplicateEscalation(inv.escalation)) || matches[0];
}

export interface DuplicateComparisonSnapshot {
  id?: string;
  invoiceNumber: string;
  gstin?: string;
  company: string;
  amount: number;
  currency?: string;
  dueDate?: string;
  status?: string;
}

export function buildDuplicateFocusItem(
  newInv: Invoice,
  allInvoices: Invoice[],
  duplicateOfHint?: {
    id?: string | number | null;
    bill_no?: string | null;
    gstin?: string | null;
    party_name?: string | null;
    overdue_amount?: number | string | null;
    currency?: string | null;
    due_date?: string | null;
    status?: string | null;
  } | null
): FocusItem {
  const refId =
    (duplicateOfHint?.id !== undefined && duplicateOfHint?.id !== null
      ? String(duplicateOfHint.id)
      : null) || parseDuplicateRefId(newInv.escalation);

  const normalizedBill = (newInv.invoiceNumber || '').trim();
  const sameBillMatches = allInvoices.filter(
    (candidate) =>
      String(candidate.id) !== String(newInv.id) &&
      (candidate.invoiceNumber || '').trim() === normalizedBill
  );
  const existingInv =
    (refId
      ? allInvoices.find(
          (candidate) => String(candidate.id) === refId && String(candidate.id) !== String(newInv.id)
        )
      : undefined) ||
    sameBillMatches.find((candidate) => !isDuplicateEscalation(candidate.escalation)) ||
    sameBillMatches[0];

  const existingSnapshot: DuplicateComparisonSnapshot | null = existingInv
    ? {
        id: existingInv.id,
        invoiceNumber: existingInv.invoiceNumber,
        ...(existingInv.gstin ? { gstin: existingInv.gstin } : {}),
        company: existingInv.customerCompany,
        amount: existingInv.amount,
        currency: existingInv.currency,
        dueDate: existingInv.dueDate,
        status: existingInv.status,
      }
    : duplicateOfHint
      ? {
          ...(duplicateOfHint.id != null ? { id: String(duplicateOfHint.id) } : {}),
          invoiceNumber: String(duplicateOfHint.bill_no || newInv.invoiceNumber),
          ...(duplicateOfHint.gstin ? { gstin: String(duplicateOfHint.gstin) } : {}),
          company: String(duplicateOfHint.party_name || newInv.customerCompany),
          amount: Number(duplicateOfHint.overdue_amount ?? newInv.amount ?? 0),
          ...(duplicateOfHint.currency ? { currency: getCurrencySymbol(duplicateOfHint.currency) } : {}),
          ...(duplicateOfHint.due_date ? { dueDate: String(duplicateOfHint.due_date) } : {}),
          ...(duplicateOfHint.status ? { status: String(duplicateOfHint.status) } : {}),
        }
      : null;

  const newSnapshot: DuplicateComparisonSnapshot = {
    id: newInv.id,
    invoiceNumber: newInv.invoiceNumber,
    ...(newInv.gstin ? { gstin: newInv.gstin } : {}),
    company: newInv.customerCompany,
    amount: newInv.amount,
    currency: newInv.currency,
    dueDate: newInv.dueDate,
    status: newInv.status,
  };

  const cleanNote = stripDuplicateRefTag(newInv.escalation);

  return {
    id: `focus-dup-${newInv.id}`,
    type: 'duplicate_review',
    title: `Duplicate Invoice Review: ${newInv.customerCompany}`,
    customerName: newInv.customerName,
    company: newInv.customerCompany,
    invoiceId: newInv.invoiceNumber,
    amount: newInv.amount,
    badgeText: 'Duplicate Review',
    badgeVariant: 'amber',
    description:
      cleanNote ||
      `Invoice #${newInv.invoiceNumber} matches an existing invoice. Choose whether to keep both or remove one.`,
    actionPrimary: {
      label: 'Keep Both',
      actionKey: 'duplicate_keep_both',
    },
    actionSecondary: {
      label: 'Keep Existing & Remove New',
      actionKey: 'duplicate_keep_existing',
    },
    details: {
      kind: 'duplicate',
      newInvoiceId: String(newInv.id),
      existingInvoiceId: existingInv?.id || (refId ?? undefined),
      newInvoiceSnapshot: newSnapshot,
      existingInvoiceSnapshot: existingSnapshot,
      escalation: cleanNote,
    },
  };
}

export function recoveryRowsToFocusItems(invoices: Invoice[], rawRows: any[] = []): FocusItem[] {
  const items: FocusItem[] = [];

  for (let i = 0; i < invoices.length; i++) {
    const inv = invoices[i];
    const raw = rawRows[i] || {};

    // 1. Approvals — only rows with a value in recovery_outreach."Escalation"
    const escalation = getEscalationValue(raw);
    if (escalation) {
      if (isDuplicateEscalation(escalation)) {
        items.push(buildDuplicateFocusItem({ ...inv, escalation }, invoices));
      } else if (/portal payment verification|payment proof uploaded/i.test(escalation)) {
        items.push({
          id: `focus-payver-${inv.id}`,
          type: 'payment_confirmation',
          title: `Verify Customer Payment: ${inv.customerCompany}`,
          customerName: inv.customerName,
          company: inv.customerCompany,
          invoiceId: inv.invoiceNumber,
          amount: inv.amount,
          badgeText: inv.hasProofFile ? 'Proof Attached' : '3-Day Hold Active',
          badgeVariant: 'amber',
          description: `${escalation}. Confirm payment credit or reject to resume outreach.`,
          actionPrimary: {
            label: 'Confirm Paid',
            actionKey: 'verify_paid',
          },
          actionSecondary: {
            label: 'Reject & Resume',
            actionKey: 'reject_hold',
          },
          details: { escalation, hasProofFile: inv.hasProofFile },
        });
      } else if (/portal payment commitment/i.test(escalation)) {
        items.push({
          id: `focus-promise-${inv.id}`,
          type: 'approval',
          title: `Payment Commitment Logged: ${inv.customerCompany}`,
          customerName: inv.customerName,
          company: inv.customerCompany,
          invoiceId: inv.invoiceNumber,
          amount: inv.amount,
          badgeText: inv.promisedDate ? `Promised ${inv.promisedDate}` : 'Promise to Pay',
          badgeVariant: 'purple',
          description: `${escalation}. Automated nudges adjusted to promised date.`,
          actionPrimary: {
            label: 'Acknowledge',
            actionKey: 'acknowledge_promise',
          },
          actionSecondary: {
            label: 'Confirm Paid',
            actionKey: 'verify_paid',
          },
          details: { escalation, hasProofFile: inv.hasProofFile, isCustomerAction: true },
        });
      } else {
        items.push({
          id: `focus-esc-${inv.id}`,
          type: 'approval',
          title: `Escalation Review: ${inv.customerCompany}`,
          customerName: inv.customerName,
          company: inv.customerCompany,
          invoiceId: inv.invoiceNumber,
          amount: inv.amount,
          badgeText: 'Escalation Approval',
          badgeVariant: 'amber',
          description: `Escalation flagged: ${escalation}. Requires owner approval before the next recovery step.`,
          actionPrimary: {
            label: 'Approve & Send',
            actionKey: 'human_approval',
          },
          actionSecondary: {
            label: 'Pause Outreach',
            actionKey: 'pause_invoice',
          },
          details: { escalation },
        });
      }
    }

    // 2. Active Disputes
    if (inv.hasDispute) {
      items.push({
        id: `focus-disp-${inv.id}`,
        type: 'dispute',
        title: `Debtor Dispute: ${inv.customerCompany}`,
        customerName: inv.customerName,
        company: inv.customerCompany,
        invoiceId: inv.invoiceNumber,
        amount: inv.amount,
        badgeText: 'Dispute Flagged',
        badgeVariant: 'rose',
        description: inv.disputeReason || 'Debtor has flagged an objection on this invoice.',
        actionPrimary: {
          label: 'Review Objection',
          actionKey: 'resolve_dispute',
        },
        details: { hasProofFile: inv.hasProofFile, isCustomerAction: true },
      });
    }
  }

  return items;
}

export function recoveryRowsToPayments(rawRows: any[]): PaymentRecord[] {
  const payments: PaymentRecord[] = [];

  for (const r of rawRows) {
    const isPaid = r.status?.toLowerCase() === 'paid' || r.closed?.toLowerCase() === 'yes';
    const creditAmt = Number(r.credit || 0);
    const history = normalizePaymentHistory(r.payment_history);
    if (history.length > 0) {
      history.forEach((entry, idx) => {
        payments.push({
          id: entry.id || `pay-${r.id}-${idx}`,
          invoiceId: String(r.id),
          invoiceNumber: r.bill_no || r.voucher_no || `INV-${r.id}`,
          customerName: r.party_name || r.customer_name || 'Customer',
          customerCompany: r.party_name || r.customer_name || 'Customer',
          amount: entry.amount,
          paymentMethod: entry.paymentMethod || r.Type || 'Bank Settlement',
          paymentNote: entry.paymentNote || undefined,
          bankReference: entry.bankReference || r.voucher_no || `REF-${r.id}`,
          status: 'verified',
          ...(isPaid ? {} : { isPartial: true }),
          settledAt: entry.settledAt || r.Payment_Date || r.updated_at || new Date().toISOString(),
        });
      });
    } else if (isPaid) {
      payments.push({
        id: `pay-${r.id}`,
        invoiceId: String(r.id),
        invoiceNumber: r.bill_no || r.voucher_no || `INV-${r.id}`,
        customerName: r.party_name || r.customer_name || 'Customer',
        customerCompany: r.party_name || r.customer_name || 'Customer',
        amount: Number(r.Final_Amount || r.overdue_amount || r.debit || 0),
        paymentMethod: r.Type || 'Bank Settlement',
        paymentNote: r.Note || undefined,
        bankReference: r.voucher_no || `REF-${r.id}`,
        status: 'verified',
        settledAt: r.Payment_Date || r.updated_at || new Date().toISOString(),
      });
    } else if (Number.isFinite(creditAmt) && creditAmt > 0) {
      payments.push({
        id: `pay-partial-${r.id}`,
        invoiceId: String(r.id),
        invoiceNumber: r.bill_no || r.voucher_no || `INV-${r.id}`,
        customerName: r.party_name || r.customer_name || 'Customer',
        customerCompany: r.party_name || r.customer_name || 'Customer',
        amount: creditAmt,
        paymentMethod: r.Type || 'Partial Payment',
        paymentNote: r.Note || undefined,
        bankReference: r.voucher_no || `PART-${r.id}`,
        status: 'verified',
        isPartial: true,
        settledAt: r.updated_at || new Date().toISOString(),
      });
    }
  }

  return payments;
}

// --------------------------------------------------------------------------
// Unified Database Operations
// --------------------------------------------------------------------------

export interface DashboardDataResult {
  invoices: Invoice[];
  customers: Record<string, CustomerProfile>;
  focusItems: FocusItem[];
  payments: PaymentRecord[];
  channelTelemetry?: ChannelTelemetryMap;
  isCloud: boolean;
}

/**
 * Loads dashboard data for the given user from the consolidated recovery_outreach Supabase table.
 */
export async function loadDashboardData(
  userId: string,
  planTier: PlanTier = 'free',
  userEmail?: string,
  defaultCurrency = 'INR'
): Promise<DashboardDataResult> {
  const safeUserId = userId || 'local_user';
  const targetTable = getRecoveryTableName(planTier);
  const normalizedEmail = (userEmail || '').toLowerCase().trim();

  // 1. Try Supabase Cloud Database using target tier table
  if (isSupabaseConfigured && supabase) {
    try {
      console.log(`[DashboardDb] Fetching data from ${targetTable} for tier: ${planTier}, client: ${normalizedEmail || safeUserId}`);
      
      let query = supabase.from(targetTable).select('*');

      // Multi-tenant client isolation: filter rows owned by this client
      if (normalizedEmail && safeUserId !== 'local_user') {
        query = query.or(`customer_uid.eq.${safeUserId},customer_email.ilike.${normalizedEmail}`);
      } else if (normalizedEmail) {
        query = query.ilike('customer_email', normalizedEmail);
      } else if (safeUserId !== 'local_user') {
        query = query.eq('customer_uid', safeUserId);
      }

      const { data: rows, error } = await query.order('id', { ascending: false });

      if (error) {
        console.warn(`[DashboardDb] Query on ${targetTable} notice:`, error);
      } else if (rows) {
        // Map rows directly to frontend models and auto-resume any expired holds
        const mappedInvoices = rows.map((row) => recoveryRowToInvoice(row, defaultCurrency));
        const { invoices, resumed } = autoResumeExpiredPauses(mappedInvoices);
        if (resumed.length > 0) {
          void Promise.all(
            resumed.map((inv) => saveInvoiceInDb(safeUserId, inv, planTier, userEmail))
          );
        }
        const customers = recoveryRowsToCustomers(invoices);
        const focusItems = recoveryRowsToFocusItems(invoices, rows);
        const payments = recoveryRowsToPayments(rows);
        const channelTelemetry = extractChannelTelemetryFromRows(rows);

        // Cache locally for offline speed
        localStorage.setItem(getInvoicesKey(safeUserId, planTier, normalizedEmail), JSON.stringify(invoices));
        localStorage.setItem(getCustomersKey(safeUserId, planTier, normalizedEmail), JSON.stringify(customers));
        localStorage.setItem(getFocusKey(safeUserId, planTier, normalizedEmail), JSON.stringify(focusItems));
        localStorage.setItem(getPaymentsKey(safeUserId, planTier, normalizedEmail), JSON.stringify(payments));

        return {
          invoices,
          customers,
          focusItems,
          payments,
          channelTelemetry,
          isCloud: true,
        };
      }
    } catch (cloudErr) {
      console.warn(`[DashboardDb] Cloud fetch failed on ${targetTable}, checking local cache:`, cloudErr);
    }
  }

  // 2. Local Storage Fallback
  try {
    const rawInvoices = localStorage.getItem(getInvoicesKey(safeUserId, planTier, normalizedEmail));
    const rawCustomers = localStorage.getItem(getCustomersKey(safeUserId, planTier, normalizedEmail));
    const rawFocus = localStorage.getItem(getFocusKey(safeUserId, planTier, normalizedEmail));
    const rawPayments = localStorage.getItem(getPaymentsKey(safeUserId, planTier, normalizedEmail));

    if (rawInvoices && rawCustomers) {
      const { invoices: parsedInvoices, resumed: localResumed } = autoResumeExpiredPauses(
        JSON.parse(rawInvoices)
      );
      if (localResumed.length > 0) {
        localStorage.setItem(getInvoicesKey(safeUserId, planTier, normalizedEmail), JSON.stringify(parsedInvoices));
      }
      const openInvoiceIds = new Set(
        parsedInvoices
          .filter((inv) => inv.status !== 'paid' && inv.currentStage !== 'Done')
          .flatMap((inv) => [inv.id, inv.invoiceNumber])
          .filter(Boolean)
      );
      const rawPaymentsList: PaymentRecord[] = rawPayments ? JSON.parse(rawPayments) : [];
      const cleanPayments = rawPaymentsList.filter(
        (p) => Boolean(p.isPartial) || (!openInvoiceIds.has(p.invoiceId) && !openInvoiceIds.has(p.invoiceNumber))
      );

      return {
        invoices: parsedInvoices,
        customers: JSON.parse(rawCustomers),
        focusItems: rawFocus ? JSON.parse(rawFocus) : [],
        payments: cleanPayments,
        isCloud: false,
      };
    }
  } catch (err) {
    console.warn('Local storage parse error:', err);
  }

  // 3. Return clean empty set (no fake mock data so user sees their actual clean database!)
  return {
    invoices: [],
    customers: {},
    focusItems: [],
    payments: [],
    isCloud: true,
  };
}

function extractMissingColumn(error: any): string | null {
  if (!error) return null;
  const msg = String(error.message || '');
  const isMissingCol =
    error.code === 'PGRST204' ||
    error.code === '42703' ||
    msg.toLowerCase().includes('column');
  if (!isMissingCol) return null;
  const match =
    msg.match(/Could not find the '([^']+)' column/i) ||
    msg.match(/column "([^"]+)"/i);
  return match?.[1] || null;
}

/**
 * Adds a new invoice to the active tier's Supabase table tagged with the client identity
 */
export async function addInvoiceToDb(
  userId: string,
  invoice: Invoice,
  planTier: PlanTier = 'free',
  userEmail?: string,
  userName?: string
): Promise<Record<string, any> | null> {
  const safeUserId = userId || 'local_user';
  const targetTable = getRecoveryTableName(planTier);
  const normalizedEmail = (userEmail || '').toLowerCase().trim();

  // 1. Update local cache
  try {
    const raw = localStorage.getItem(getInvoicesKey(safeUserId, planTier, normalizedEmail)) || '[]';
    const invoices: Invoice[] = JSON.parse(raw);
    invoices.unshift(invoice);
    localStorage.setItem(getInvoicesKey(safeUserId, planTier, normalizedEmail), JSON.stringify(invoices));
  } catch (e) {
    console.warn('Local add invoice warning:', e);
  }

  // 2. Insert into Supabase targetTable
  if (isSupabaseConfigured && supabase) {
    try {
      const payload = invoiceToRecoveryRow(invoice, {
        customer_uid: safeUserId !== 'local_user' ? safeUserId : null,
        customer_email: normalizedEmail || null,
        customer_name: userName || null,
        plan_tier: planTier,
      });

      let data: any = null;
      let error: any = null;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const res = await supabase.from(targetTable).insert([payload]).select().single();
        data = res.data;
        error = res.error;
        if (!error) break;
        const missingCol = extractMissingColumn(error);
        if (missingCol && missingCol in payload) {
          delete payload[missingCol];
          continue;
        }
        break;
      }

      if (error) {
        console.error(`Failed to insert into ${targetTable}:`, error);
      } else if (data) {
        console.log(`Successfully added invoice ${data.bill_no} (id: ${data.id}) to ${targetTable} for client ${normalizedEmail || safeUserId}`);
        return data;
      }
    } catch (err) {
      console.error(`Error saving invoice to ${targetTable}:`, err);
    }
  }
  return null;
}

/**
 * Removes an invoice from the active tier's Supabase table and the local cache.
 * Used when the owner resolves a duplicate during the first approval by keeping
 * the newly uploaded copy instead of the earlier one.
 */
export async function deleteInvoiceFromDb(
  userId: string,
  invoice: Pick<Invoice, 'id' | 'invoiceNumber'>,
  planTier: PlanTier = 'free',
  userEmail?: string
): Promise<void> {
  const safeUserId = userId || 'local_user';
  const targetTable = getRecoveryTableName(planTier);
  const normalizedEmail = (userEmail || '').toLowerCase().trim();

  // 1. Update local cache
  try {
    const raw = localStorage.getItem(getInvoicesKey(safeUserId, planTier, normalizedEmail)) || '[]';
    const invoices: Invoice[] = JSON.parse(raw);
    localStorage.setItem(
      getInvoicesKey(safeUserId, planTier, normalizedEmail),
      JSON.stringify(invoices.filter((item) => String(item.id) !== String(invoice.id)))
    );
  } catch (err) {
    console.warn('Local delete invoice error:', err);
  }

  // 2. Delete from Supabase targetTable, scoped to the signed-in account.
  if (isSupabaseConfigured && supabase) {
    try {
      let query =
        !isNaN(Number(invoice.id))
          ? supabase.from(targetTable).delete().eq('id', Number(invoice.id))
          : supabase.from(targetTable).delete().eq('bill_no', invoice.invoiceNumber);

      if (safeUserId !== 'local_user') {
        query = query.eq('customer_uid', safeUserId);
      } else if (normalizedEmail) {
        query = query.ilike('customer_email', normalizedEmail);
      }

      const { error } = await query;
      if (error) {
        console.warn(`Failed to delete invoice from ${targetTable}:`, error);
      }
    } catch (err) {
      console.warn(`Error deleting invoice from ${targetTable}:`, err);
    }
  }
}

async function updateRecoveryRowWithRetry(
  targetTable: string,
  invoice: Pick<Invoice, 'id' | 'invoiceNumber'>,
  initialData: Record<string, any>,
  safeUserId: string,
  normalizedEmail: string
): Promise<void> {
  if (!isSupabaseConfigured || !supabase) return;
  const payload = { ...initialData };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let error: any = null;
    if (!isNaN(Number(invoice.id))) {
      const res = await supabase.from(targetTable).update(payload).eq('id', Number(invoice.id));
      error = res.error;
    } else {
      let q = supabase.from(targetTable).update(payload).eq('bill_no', invoice.invoiceNumber);
      if (safeUserId !== 'local_user') {
        q = q.eq('customer_uid', safeUserId);
      } else if (normalizedEmail) {
        q = q.ilike('customer_email', normalizedEmail);
      }
      const res = await q;
      error = res.error;
    }
    if (!error) break;
    const missingCol = extractMissingColumn(error);
    if (missingCol && missingCol in payload) {
      delete payload[missingCol];
      continue;
    }
    break;
  }
}

/**
 * Saves or updates an invoice in the active tier's Supabase table
 */
export async function saveInvoiceInDb(
  userId: string,
  invoice: Invoice,
  planTier: PlanTier = 'free',
  userEmail?: string
): Promise<void> {
  const safeUserId = userId || 'local_user';
  const targetTable = getRecoveryTableName(planTier);
  const normalizedEmail = (userEmail || '').toLowerCase().trim();

  // 1. Update Local Cache
  try {
    const raw = localStorage.getItem(getInvoicesKey(safeUserId, planTier, normalizedEmail)) || '[]';
    const invoices: Invoice[] = JSON.parse(raw);
    const idx = invoices.findIndex((i) => i.id === invoice.id);
    if (idx >= 0) invoices[idx] = invoice;
    else invoices.unshift(invoice);
    localStorage.setItem(getInvoicesKey(safeUserId, planTier, normalizedEmail), JSON.stringify(invoices));
  } catch (err) {
    console.warn('Local save invoice error:', err);
  }

  // 2. Update in Supabase targetTable
  if (isSupabaseConfigured && supabase) {
    try {
      const currencyCode = getCurrencyCode(invoice.currency, 'INR');
      const originalCurrencyCode = getCurrencyCode(
        invoice.originalCurrencyCode || invoice.originalCurrency || currencyCode,
        currencyCode
      );
      const isPaid = invoice.status === 'paid';
      const updateData: Record<string, any> = {
        status: isPaid
          ? 'Paid'
          : invoice.status === 'paused'
            ? 'Paused'
            : invoice.status === 'promise'
              ? 'Promise'
              : invoice.status === 'disputed'
                ? 'Disputed'
                : 'Active',
        current_stage: invoice.currentStage,
        next_action: invoice.nextScheduledStep,
        currency: currencyCode,
        overdue_amount: String(invoice.amount),
        running_balance: isPaid ? '0' : String(invoice.amount),
        ...(invoice.paidAmount !== undefined ? { credit: String(invoice.paidAmount) } : {}),
        ...(invoice.paymentHistory?.length
          ? {
              payment_history: invoice.paymentHistory,
              Type: formatDistinctPaymentTypes(invoice.paymentHistory),
              Note: formatCombinedPaymentNotes(invoice.paymentHistory),
            }
          : {}),
        ...(invoice.originalAmount !== undefined ? { original_amount: String(invoice.originalAmount) } : {}),
        original_currency: originalCurrencyCode,
        ...(invoice.fxRate !== undefined ? { fx_rate: invoice.fxRate } : {}),
        ...(invoice.promisedDate !== undefined ? { promised_date: invoice.promisedDate || null } : {}),
        ...(invoice.hasDispute !== undefined ? { dispute: invoice.hasDispute ? 'yes' : 'no' } : {}),
        ...(invoice.hasDispute
          ? { dispute_reason: invoice.disputeReason || null }
          : invoice.hasDispute === false
            ? { dispute_reason: null }
            : {}),
        ...(invoice.escalation === undefined ? {} : { Escalation: invoice.escalation || null }),
        ...(invoice.optedOutChannels !== undefined
          ? { opted_out_channels: invoice.optedOutChannels }
          : {}),
        ...(invoice.timeline ? { audit_log: serializeAuditLog(invoice.timeline) } : {}),
        pause_until: invoice.status === 'paused' ? (invoice.pauseUntil || null) : null,
        pause_reason: invoice.status === 'paused' ? (invoice.pauseReason || null) : null,
        ...(isPaid ? { Final_Amount: String(invoice.paidAmount ?? invoice.amount) } : {}),
        updated_at: new Date().toISOString(),
      };
      if (safeUserId !== 'local_user') {
        updateData.customer_uid = safeUserId;
      }

      await updateRecoveryRowWithRetry(targetTable, invoice, updateData, safeUserId, normalizedEmail);
    } catch (err) {
      console.warn(`Supabase update error on ${targetTable}:`, err);
    }
  }
}

/**
 * Records a settled payment in the active tier's Supabase table
 */
export async function recordPaymentInDb(
  userId: string,
  payment: PaymentRecord,
  updatedInvoice: Invoice,
  updatedCustomer?: CustomerProfile,
  planTier: PlanTier = 'free',
  userEmail?: string
): Promise<void> {
  const safeUserId = userId || 'local_user';
  const targetTable = getRecoveryTableName(planTier);
  const normalizedEmail = (userEmail || '').toLowerCase().trim();

  // 1. Update Local Cache
  try {
    const existingPaymentsRaw = localStorage.getItem(getPaymentsKey(safeUserId, planTier, normalizedEmail)) || '[]';
    const payments: PaymentRecord[] = JSON.parse(existingPaymentsRaw);
    payments.unshift(payment);
    localStorage.setItem(getPaymentsKey(safeUserId, planTier, normalizedEmail), JSON.stringify(payments));

    const existingInvoicesRaw = localStorage.getItem(getInvoicesKey(safeUserId, planTier, normalizedEmail)) || '[]';
    const invoices: Invoice[] = JSON.parse(existingInvoicesRaw);
    const updatedInvoices = invoices.map((inv) => (inv.id === updatedInvoice.id ? updatedInvoice : inv));
    localStorage.setItem(getInvoicesKey(safeUserId, planTier, normalizedEmail), JSON.stringify(updatedInvoices));

    if (updatedCustomer) {
      const existingCustomersRaw = localStorage.getItem(getCustomersKey(safeUserId, planTier, normalizedEmail)) || '{}';
      const customers: Record<string, CustomerProfile> = JSON.parse(existingCustomersRaw);
      customers[updatedCustomer.id] = updatedCustomer;
      localStorage.setItem(getCustomersKey(safeUserId, planTier, normalizedEmail), JSON.stringify(customers));
    }
  } catch (err) {
    console.warn('Local payment cache update error:', err);
  }

  // 2. Update in Supabase targetTable
  if (isSupabaseConfigured && supabase) {
    try {
      const settledTotal = updatedInvoice.paidAmount ?? payment.amount;
      const history: PaymentTranche[] =
        updatedInvoice.paymentHistory && updatedInvoice.paymentHistory.length > 0
          ? updatedInvoice.paymentHistory
          : [
              {
                id: payment.id,
                amount: payment.amount,
                paymentMethod: payment.paymentMethod,
                ...(payment.paymentNote ? { paymentNote: payment.paymentNote } : {}),
                ...(payment.bankReference ? { bankReference: payment.bankReference } : {}),
                settledAt: payment.settledAt || new Date().toISOString(),
                isPartial: false,
              },
            ];
      const updateData: Record<string, any> = {
        status: 'Paid',
        closed: 'yes',
        dispute: 'no',
        dispute_reason: null,
        Escalation: null,
        overdue_amount: String(settledTotal),
        running_balance: '0',
        credit: String(settledTotal),
        Final_Amount: String(settledTotal),
        Payment_Date: payment.settledAt || new Date().toISOString(),
        promised_date: null,
        pause_until: null,
        pause_reason: null,
        payment_history: history,
        ...(updatedInvoice.timeline ? { audit_log: serializeAuditLog(updatedInvoice.timeline) } : {}),
        Type: formatDistinctPaymentTypes(history, payment.paymentMethod),
        Note: formatCombinedPaymentNotes(history, payment.paymentNote),
        current_stage: 'Done',
        updated_at: new Date().toISOString(),
      };

      await updateRecoveryRowWithRetry(targetTable, updatedInvoice, updateData, safeUserId, normalizedEmail);
    } catch (cloudErr) {
      console.warn(`Supabase payment sync note on ${targetTable}:`, cloudErr);
    }
  }
}

/**
 * Records a partial payment while keeping remaining balance open on the ledger.
 */
export async function recordPartialPaymentInDb(
  userId: string,
  payment: PaymentRecord | null,
  updatedInvoice: Invoice,
  updatedCustomer?: CustomerProfile,
  planTier: PlanTier = 'free',
  userEmail?: string
): Promise<void> {
  const safeUserId = userId || 'local_user';
  const targetTable = getRecoveryTableName(planTier);
  const normalizedEmail = (userEmail || '').toLowerCase().trim();

  // 1. Update Local Cache
  try {
    if (payment) {
      const existingPaymentsRaw = localStorage.getItem(getPaymentsKey(safeUserId, planTier, normalizedEmail)) || '[]';
      const payments: PaymentRecord[] = JSON.parse(existingPaymentsRaw);
      payments.unshift(payment);
      localStorage.setItem(getPaymentsKey(safeUserId, planTier, normalizedEmail), JSON.stringify(payments));
    }

    const existingInvoicesRaw = localStorage.getItem(getInvoicesKey(safeUserId, planTier, normalizedEmail)) || '[]';
    const invoices: Invoice[] = JSON.parse(existingInvoicesRaw);
    const updatedInvoices = invoices.map((inv) => (inv.id === updatedInvoice.id ? updatedInvoice : inv));
    localStorage.setItem(getInvoicesKey(safeUserId, planTier, normalizedEmail), JSON.stringify(updatedInvoices));

    if (updatedCustomer) {
      const existingCustomersRaw = localStorage.getItem(getCustomersKey(safeUserId, planTier, normalizedEmail)) || '{}';
      const customers: Record<string, CustomerProfile> = JSON.parse(existingCustomersRaw);
      customers[updatedCustomer.id] = updatedCustomer;
      localStorage.setItem(getCustomersKey(safeUserId, planTier, normalizedEmail), JSON.stringify(customers));
    }
  } catch (err) {
    console.warn('Local partial payment cache update error:', err);
  }

  // 2. Update in Supabase targetTable
  if (isSupabaseConfigured && supabase) {
    try {
      const history: PaymentTranche[] =
        updatedInvoice.paymentHistory && updatedInvoice.paymentHistory.length > 0
          ? updatedInvoice.paymentHistory
          : payment
            ? [
                {
                  id: payment.id,
                  amount: payment.amount,
                  paymentMethod: payment.paymentMethod,
                  ...(payment.paymentNote ? { paymentNote: payment.paymentNote } : {}),
                  ...(payment.bankReference ? { bankReference: payment.bankReference } : {}),
                  settledAt: payment.settledAt || new Date().toISOString(),
                  isPartial: true,
                },
              ]
            : [];
      const updateData: Record<string, any> = {
        status: updatedInvoice.status === 'promise' ? 'Promise' : 'Active',
        closed: 'no',
        overdue_amount: String(updatedInvoice.amount),
        running_balance: String(updatedInvoice.amount),
        ...(updatedInvoice.originalAmount !== undefined
          ? { original_amount: String(updatedInvoice.originalAmount) }
          : {}),
        credit: String(updatedInvoice.paidAmount ?? 0),
        Payment_Date: updatedInvoice.promisedDate || null,
        promised_date: updatedInvoice.promisedDate || null,
        pause_until: null,
        pause_reason: null,
        payment_history: history,
        ...(updatedInvoice.timeline ? { audit_log: serializeAuditLog(updatedInvoice.timeline) } : {}),
        Type: formatDistinctPaymentTypes(history, payment?.paymentMethod),
        Note: formatCombinedPaymentNotes(history, payment?.paymentNote),
        updated_at: new Date().toISOString(),
      };

      await updateRecoveryRowWithRetry(targetTable, updatedInvoice, updateData, safeUserId, normalizedEmail);
    } catch (cloudErr) {
      console.warn(`Supabase partial payment sync note on ${targetTable}:`, cloudErr);
    }
  }
}

/**
 * Saves customer profile changes
 */
export async function saveCustomerInDb(
  userId: string,
  customer: CustomerProfile,
  planTier: PlanTier = 'free',
  userEmail?: string
): Promise<void> {
  const safeUserId = userId || 'local_user';
  const normalizedEmail = (userEmail || '').toLowerCase().trim();
  try {
    const raw = localStorage.getItem(getCustomersKey(safeUserId, planTier, normalizedEmail)) || '{}';
    const customers: Record<string, CustomerProfile> = JSON.parse(raw);
    customers[customer.id] = customer;
    localStorage.setItem(getCustomersKey(safeUserId, planTier, normalizedEmail), JSON.stringify(customers));
  } catch (err) {
    console.warn('Local save customer error:', err);
  }
}

/**
 * Syncs Focus Items list
 */
export async function syncFocusItemsInDb(
  userId: string,
  items: FocusItem[],
  planTier: PlanTier = 'free',
  userEmail?: string
): Promise<void> {
  const safeUserId = userId || 'local_user';
  const normalizedEmail = (userEmail || '').toLowerCase().trim();
  try {
    localStorage.setItem(getFocusKey(safeUserId, planTier, normalizedEmail), JSON.stringify(items));
  } catch (err) {
    console.warn('Local sync focus items error:', err);
  }
}

export function syncInvoicesInLocalCache(
  userId: string,
  invoices: Invoice[],
  planTier: PlanTier = 'free',
  userEmail?: string
): void {
  const safeUserId = userId || 'local_user';
  const normalizedEmail = (userEmail || '').toLowerCase().trim();
  try {
    localStorage.setItem(getInvoicesKey(safeUserId, planTier, normalizedEmail), JSON.stringify(invoices));
  } catch (err) {
    console.warn('Local sync invoices error:', err);
  }
}
