import React, { useState, useRef, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { 
  Upload, 
  FileText, 
  CheckCircle2, 
  Sparkles, 
  Plus, 
  Check, 
  FileSpreadsheet, 
  Image as ImageIcon,
  Mail,
  Phone,
  AlertCircle,
  X,
  Files,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Lock,
  Sliders,
  Trash2,
  RotateCcw,
  Activity,
  ArrowLeft,
  ArrowRight,
  KeyRound,
  ShieldCheck
} from 'lucide-react';
import { Invoice, PlanTier, CadenceIntensity, CustomerRiskTier } from '../types/dashboard';
import { UserAccount, STORAGE_KEY_USER } from '../../types/auth';
import {
  approveInvoiceDraft,
  extractInvoiceWithWorkflow,
  formatFileSizeLabel,
  readStoredSequence,
  type ExtractedInvoiceDraft,
  type InvoiceApprovalResult,
  type InvoiceExtractionResult,
} from '../../lib/invoiceWorkflow';
import { MAX_RAW_UPLOAD_BYTES, prepareInvoiceUpload } from '../../lib/invoiceFileUpload';
import {
  AI_CREDENTIALS_UPDATED_EVENT,
  fetchAiCredentialStatus,
  requestAiChannelSetup,
  type AiCredentialStatus,
} from '../../lib/aiCredentials';
import {
  detectCurrencyFromText,
  getCurrencyCode,
  getCurrencyInfo,
  getCurrencySymbol,
} from '../../lib/currency';
import { CurrencySelect } from '../../components/CurrencySelect';
import { convertCurrencyAmount, fetchLiveExchangeRates } from '../../lib/fxRates';
import { fetchPlanLimits, formatPlanName, getPlanRow, type PlanLimitRow } from '../../lib/planLimits';
import {
  clampRiskScore,
  computeDeterministicRisk,
  computeOverdueStatus,
  getRiskTierFromScore,
  recommendSequenceForRiskScore,
} from '../../lib/riskScoring.mjs';
import {
  applyVoiceQuotaToCaps,
  buildPreDueTemplateSteps,
  buildSequenceFromTemplateSteps,
  capabilitiesFromPlanRow,
  clamp,
  countSteps,
  detectSequenceTypeFromSteps,
  filterStepsForCaps,
  limitChannelCounts,
  MAX_TOUCHES_PER_CHANNEL,
  PRE_DUE_WEEK_OPTIONS,
  preDueWeeksFromSequence,
  SEQUENCE_PRESET_SHORT_LABELS,
  SEQUENCE_PRESETS,
  stepsFromSequence,
  totalCount,
  type SequenceCapabilities,
  type SequenceChannel,
  type SequenceDayStep,
  type SequencePresetId,
  type SequenceTemplateStep,
  type SequenceType,
} from '../../lib/sequencePresets';
import { CHANNEL_META, ChannelSelect, NumberStepper } from './SequenceStepControls';
import WhatsAppLogo from '../../components/WhatsAppLogo';
import { QuotaUsage } from '../utils/quota';
import {
  buildRecoverySchedulePreview,
  defaultRecoverySequence,
  dueIsTodayOrPast,
  formatRecoveryStepBadge,
  needsStartTodayConfirmation,
  type RecoveryChannel,
} from '../../lib/recoverySchedule';
import { findMatchingDuplicateInvoice } from '../../lib/dashboardDb';
import { validateEmailFormat, validatePhoneNumber } from '../../lib/contactValidation.mjs';
import { InvoiceDocumentViewer } from './InvoiceDocumentViewer';
import AiLoader from '@/components/ui/ai-loader';
import '../intake.css';

interface InvoiceApprovedMeta {
  hasMoreInBatch?: boolean;
  routeToApprovals?: boolean;
}

interface InvoiceIntakeBlockProps {
  planTier: PlanTier;
  currentUser?: UserAccount | null;
  existingInvoices?: Invoice[];
  onAddInvoice: (newInvoice: Partial<Invoice>) => void | Promise<void>;
  onInvoiceApproved?: (result: InvoiceApprovalResult, meta?: InvoiceApprovedMeta) => void | Promise<void>;
  onUpgradePrompt: (tier: PlanTier) => void;
  quota?: QuotaUsage;
}

type AuditStage = 'uploading' | 'parsing' | 'parsed' | 'updating' | 'updated';
type BatchStatus = 'queued' | 'extracting' | 'ready' | 'error';

interface BatchItem {
  id: string;
  file: File;
  fileName: string;
  fileSize: string;
  documentUrl: string | null;
  documentText: string | null;
  email: string;
  phone: string;
  status: BatchStatus;
  preview: ParsedInvoicePreview | null;
  error: string | null;
}

// Keep the extraction animation on screen long enough to be seen, even when
// the API responds (or fails) almost instantly.
const MIN_EXTRACTION_ANIMATION_MS = 2400;

interface AuditActivity {
  fileName: string;
  invoiceLabel: string;
  stage: AuditStage;
}

interface ParsedInvoicePreview {
  invoiceNumber: string | null;
  gstin: string | null;
  voucherNo: string | null;
  customerCompany: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  amount: number | null;
  currency: string;
  currencyCode?: string | null;
  originalCurrency?: string | null;
  originalCurrencyCode?: string | null;
  originalAmount?: number | null;
  fxRate?: number | null;
  fxSource?: string | null;
  issueDate: string | null;
  dueDate: string | null;
  dueDateSource?: 'due_date' | 'payment_terms' | null;
  paymentTerms?: string | null;
  paymentTermsDays?: number | null;
  daysOverdue: number;
  daysUntilDue: number;
  bucket: 'early' | '15+' | '30+' | '60+';
  riskScore: number;
  riskTier: CustomerRiskTier;
  riskReason: string;
  riskServerAdjustment: number;
  recommendedSequence: SequencePresetId;
  selectedSequenceType: SequenceType;
  finalizedSequence: SequenceDayStep[];
  finalizedSequenceType: SequenceType | null;
  finalizedSource: 'Credentials' | 'local' | 'default';
  customSteps: SequenceTemplateStep[];
  preDueWeeks: number;
  isSequenceCustomized: boolean;
  isCustomizingSequence: boolean;
  isDuplicate: boolean;
  orderReference?: string | null;
  confidenceScore: number;
  isAiExtracted?: boolean;
  summary?: string | null;
  cycleStartedDate?: string | null;
  draftToken?: string;
  previewSequence?: unknown[];
  previewSource?: string;
  /** Undecided until the user answers the due-date warning for this invoice. */
  startFromToday?: boolean;
}

function normalizeToSequenceDaySteps(rawSteps: unknown[]): SequenceDayStep[] {
  if (!Array.isArray(rawSteps)) return [];
  return rawSteps
    .map((step: any, index: number): SequenceDayStep | null => {
      const day = Number(step?.day);
      if (!Number.isFinite(day) || day === 0) return null;
      const rawChannels = Array.isArray(step?.channels)
        ? step.channels
        : step?.channel
          ? [step.channel]
          : ['email'];
      const channels = rawChannels
        .map((c: unknown): SequenceChannel => {
          const val = String(c || '').toLowerCase().trim();
          if (val === 'whatsapp' || val === 'wa') return 'whatsapp';
          if (val === 'voice' || val === 'call' || val === 'voice_call') return 'voice';
          return 'email';
        });
      return {
        id: String(step?.id || `step-${index}-${day}`),
        day: Math.round(day),
        ...(step?.phase === 'before_due' || day < 0 ? { phase: 'before_due' as const } : {}),
        stage: String(step?.stage || (day < 0 ? 'Pre-due' : 'Friendly')),
        channels: channels.length > 0 ? channels : ['email'],
        tone: (step?.tone || 'Friendly') as SequenceDayStep['tone'],
        headline: String(step?.headline || `Day ${Math.round(day)} Touch`),
        copyPreview: String(step?.copyPreview || ''),
        ...(step?.voiceScript ? { voiceScript: String(step.voiceScript) } : {}),
        triggerRules: Array.isArray(step?.triggerRules) ? step.triggerRules : [],
      };
    })
    .filter((step): step is SequenceDayStep => Boolean(step))
    .sort((a, b) => a.day - b.day);
}

function resolvePreviewSequenceSteps(
  preview: ParsedInvoicePreview,
  caps: SequenceCapabilities,
  tier: PlanTier,
  allowPreDueVoice = true
): SequenceDayStep[] {
  if (preview.selectedSequenceType === 'custom') {
    if (
      !preview.isSequenceCustomized &&
      preview.finalizedSequenceType === 'custom' &&
      preview.finalizedSequence.length > 0
    ) {
      return preview.finalizedSequence
        .filter((step) => {
          const hasVoice = step.channels.includes('voice');
          if (!hasVoice) return true;
          if (!caps.channels.voice) return step.channels.some((c) => c !== 'voice');
          if (!allowPreDueVoice && step.day < 0) return true;
          return true;
        })
        .map((step) => {
          const isPreDue = step.day < 0 || step.phase === 'before_due';
          const filtered = step.channels.filter((ch) =>
            ch !== 'voice' ? caps.channels[ch] : caps.channels.voice && (!isPreDue || allowPreDueVoice)
          );
          if (filtered.length === 0 && isPreDue) return { ...step, channels: ['email' as SequenceChannel] };
          return { ...step, channels: filtered };
        })
        .filter((step) => step.channels.length > 0);
    }
    const preDue = buildPreDueTemplateSteps(preview.preDueWeeks, caps, tier, allowPreDueVoice);
    const postDue = limitChannelCounts(
      filterStepsForCaps(preview.customSteps, caps).map((step, index) => ({
        ...step,
        id: /^custom-/i.test(step.id) ? step.id : `custom-${step.day}-${index}`,
      }))
    );
    return buildSequenceFromTemplateSteps([...preDue, ...postDue]);
  }

  if (
    !preview.isSequenceCustomized &&
    preview.finalizedSequenceType === preview.selectedSequenceType &&
    preview.finalizedSequence.length > 0 &&
    preview.preDueWeeks === preDueWeeksFromSequence(preview.finalizedSequence) &&
    caps.channels.voice &&
    allowPreDueVoice
  ) {
    return preview.finalizedSequence;
  }

  const preset =
    SEQUENCE_PRESETS.find((item) => item.id === preview.selectedSequenceType) || SEQUENCE_PRESETS[0];
  const preDue = buildPreDueTemplateSteps(preview.preDueWeeks, caps, tier, allowPreDueVoice);
  const postDue = limitChannelCounts(filterStepsForCaps(preset.steps, caps));
  return buildSequenceFromTemplateSteps([...preDue, ...postDue]);
}

export const InvoiceIntakeBlock: React.FC<InvoiceIntakeBlockProps> = ({
  planTier,
  currentUser,
  existingInvoices = [],
  onAddInvoice,
  onInvoiceApproved,
  onUpgradePrompt,
  quota,
}) => {
  const [activeTab, setActiveTab] = useState<'smart_upload' | 'manual_form'>('smart_upload');

  // Active Logged-in User Session Context
  const resolvedUser = currentUser || (() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY_USER);
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  })();

  const effectiveUserEmail = resolvedUser?.email || '';
  const effectiveUserTier = resolvedUser?.planTier || planTier || 'free';
  const effectiveUserName = resolvedUser?.name || '';
  const effectiveUserCompany = resolvedUser?.companyName || '';

  const loggedInUid = currentUser?.customer_uid || currentUser?.uid || currentUser?.id;
  const storedCadence = useMemo(() => readStoredSequence(loggedInUid), [loggedInUid]);

  // Invoice extraction runs only on the account's own AI model/key. Until one
  // is connected, the uploader is locked and points the user at Configure.
  const aiIdentityUid = resolvedUser?.customer_uid || resolvedUser?.uid || resolvedUser?.id || '';
  const [aiCredentialStatus, setAiCredentialStatus] = useState<AiCredentialStatus | null>(null);
  const [aiStatusLoaded, setAiStatusLoaded] = useState(false);
  const aiLocked = aiStatusLoaded && !aiCredentialStatus?.configured;
  const aiNeedsReconnect = aiLocked && Boolean(aiCredentialStatus?.needsReconnect);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      const status = await fetchAiCredentialStatus({
        uid: aiIdentityUid,
        email: effectiveUserEmail,
      });
      if (cancelled) return;
      setAiCredentialStatus(status);
      setAiStatusLoaded(true);
    };

    void load();
    const handleUpdated = () => {
      void load();
    };
    window.addEventListener(AI_CREDENTIALS_UPDATED_EVENT, handleUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener(AI_CREDENTIALS_UPDATED_EVENT, handleUpdated);
    };
  }, [aiIdentityUid, effectiveUserEmail]);

  const [planRows, setPlanRows] = useState<PlanLimitRow[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetchPlanLimits()
      .then((rows) => {
        if (!cancelled) setPlanRows(rows);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const baseCaps = useMemo(
    () => capabilitiesFromPlanRow(getPlanRow(planRows, planTier), planTier),
    [planRows, planTier]
  );
  const caps = useMemo(
    () => applyVoiceQuotaToCaps(baseCaps, quota?.isVoiceLimitReached),
    [baseCaps, quota?.isVoiceLimitReached]
  );
  const allowPreDueVoice = !quota?.isVoiceLimitReached && !quota?.isPreDueVoiceLimitReached;

  // Real File Upload States & Ref — one queue powers both single and bulk intake.
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [batch, setBatch] = useState<BatchItem[]>([]);
  const batchRef = useRef<BatchItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeIdRef = useRef<string | null>(null);

  // Keep the refs in sync with state immediately (not just after the next
  // render) so an approval always targets the invoice the user is looking at.
  const commitBatch = (next: BatchItem[]) => {
    batchRef.current = next;
    setBatch(next);
  };

  const selectActiveItem = (id: string | null) => {
    activeIdRef.current = id;
    setActiveId(id);
  };
  const [isDragOver, setIsDragOver] = useState(false);
  const auditHideTimerRef = useRef<number | null>(null);
  const extractionGateRef = useRef<{ promise: Promise<void>; finish: () => void } | null>(null);
  const hasRevealedReadyRef = useRef(false);
  const batchQueuedDuplicateRef = useRef(false);
  const approvingRef = useRef(false);
  const invoiceFieldRef = useRef<HTMLInputElement>(null);
  const gstinFieldRef = useRef<HTMLInputElement>(null);
  const emailFieldRef = useRef<HTMLInputElement>(null);
  const phoneFieldRef = useRef<HTMLInputElement>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const requestAiSetup = (message?: string) => {
    setUploadError(
      message ||
        (aiNeedsReconnect
          ? 'Your saved AI key can no longer be read. Re-enter your API key in Configure Channels to reconnect the AI channel.'
          : 'Connect an AI provider (model + API key) in Configure Channels to unlock invoice uploads.')
    );
    requestAiChannelSetup('invoice-upload');
  };

  const activeItem = batch.find((item) => item.id === activeId) || null;
  const selectedFile = activeItem?.file ?? null;
  const uploadedFileName = activeItem?.fileName ?? null;
  const uploadedFileSize = activeItem?.fileSize ?? null;
  const documentUrl = activeItem?.documentUrl ?? null;
  const documentText = activeItem?.documentText ?? null;
  const scannedResult = activeItem?.preview ?? null;
  const batchBytes = batch.reduce((sum, item) => sum + item.file.size, 0);
  const batchSizeLabel = formatFileSizeLabel(batchBytes);
  const readyCount = batch.filter((item) => item.status === 'ready' && item.preview).length;
  const pendingCount = batch.filter((item) => item.status === 'queued' || item.status === 'extracting').length;

  const recomputePreviewRisk = (candidate: ParsedInvoicePreview): ParsedInvoicePreview => {
    const overdueStatus = computeOverdueStatus({ due_date: candidate.dueDate });
    const daysOverdue = overdueStatus.overdueDays;
    const daysUntilDue = overdueStatus.daysUntilDue;
    const bucket: 'early' | '15+' | '30+' | '60+' =
      daysOverdue >= 60 ? '60+' : daysOverdue >= 30 ? '30+' : daysOverdue >= 15 ? '15+' : 'early';

    const det = computeDeterministicRisk({
      due_date: candidate.dueDate,
      transaction_date: candidate.issueDate,
      payment_terms: candidate.paymentTerms,
      payment_terms_days: candidate.paymentTermsDays,
      overdue_amount: candidate.amount,
      currency: candidate.currency,
      currency_code: candidate.currencyCode,
      gstin: candidate.gstin,
      email: candidate.customerEmail,
      phone: candidate.customerPhone,
    });

    const riskScore = clampRiskScore(det.risk_score + candidate.riskServerAdjustment);
    const riskTier = getRiskTierFromScore(riskScore);
    const rawRecommended = recommendSequenceForRiskScore(riskScore);
    const recommendedSequence = caps.types[rawRecommended]
      ? rawRecommended
      : caps.types.standard
        ? 'standard'
        : 'light';
    const riskReason =
      riskScore === det.risk_score
        ? det.risk_reason
        : det.risk_reason.replace(/\(\d+\/100\)/, `(${riskScore}/100)`);

    return {
      ...candidate,
      daysOverdue,
      daysUntilDue,
      bucket,
      riskScore,
      riskTier,
      riskReason,
      recommendedSequence,
    };
  };

  // Edit handlers still use setScannedResult(...); route them to the active file.
  const setScannedResult = (
    value: ParsedInvoicePreview | null | ((prev: ParsedInvoicePreview) => ParsedInvoicePreview)
  ) => {
    const next = batchRef.current.map((item) => {
      if (item.id !== activeIdRef.current || !item.preview) return item;
      const updated = typeof value === 'function' ? value(item.preview) : value;
      if (!updated) return { ...item, preview: null };
      const prev = item.preview;
      const riskInputsChanged =
        prev.dueDate !== updated.dueDate ||
        prev.amount !== updated.amount ||
        prev.currencyCode !== updated.currencyCode ||
        prev.gstin !== updated.gstin ||
        prev.customerEmail !== updated.customerEmail ||
        prev.customerPhone !== updated.customerPhone;
      const nextPreview = riskInputsChanged ? recomputePreviewRisk(updated) : updated;
      // Keep the selection following the recommendation unless the user customized it.
      if (
        riskInputsChanged &&
        !nextPreview.isSequenceCustomized &&
        nextPreview.selectedSequenceType === prev.recommendedSequence &&
        nextPreview.selectedSequenceType !== nextPreview.recommendedSequence
      ) {
        const nextRec = nextPreview.recommendedSequence;
        const recSteps = filterStepsForCaps(
          SEQUENCE_PRESETS.find((preset) => preset.id === nextRec)?.steps || SEQUENCE_PRESETS[0].steps,
          caps
        );
        return {
          ...item,
          preview: {
            ...nextPreview,
            selectedSequenceType: nextRec,
            customSteps: limitChannelCounts(recSteps.filter((step) => caps.channels[step.channel])),
            preDueWeeks: 0,
          },
        };
      }
      return {
        ...item,
        preview: nextPreview,
      };
    });
    commitBatch(next);
  };

  // Editing the invoice number or GSTIN can make the upload stop matching an
  // existing invoice, so clear the stale duplicate flag.
  const refreshDuplicateFlag = (
    candidate: ParsedInvoicePreview
  ): ParsedInvoicePreview => {
    if (!candidate.isDuplicate) return candidate;
    const stillMatches = Boolean(
      findMatchingDuplicateInvoice(existingInvoices, candidate.invoiceNumber, candidate.gstin)
    );
    return stillMatches
      ? candidate
      : { ...candidate, isDuplicate: false };
  };

  useEffect(() => {
    return () => {
      batchRef.current.forEach((item) => {
        if (item.documentUrl) URL.revokeObjectURL(item.documentUrl);
      });
    };
  }, []);

  useEffect(() => {
    return () => {
      if (auditHideTimerRef.current) window.clearTimeout(auditHideTimerRef.current);
      extractionGateRef.current?.finish();
    };
  }, []);

  // OCR Parsing & Approval States
  const [isScanning, setIsScanning] = useState(false);
  const [isApproving, setIsApproving] = useState(false);
  const [auditActivity, setAuditActivity] = useState<AuditActivity | null>(null);
  const [pendingDueDateApproval, setPendingDueDateApproval] = useState<{
    preview: ParsedInvoicePreview;
    itemId: string;
  } | null>(null);

  // A completed invoice can be reviewed immediately even while the remaining
  // files in the batch are still being extracted.
  const isActiveItemProcessing = Boolean(
    isScanning && activeItem && (activeItem.status === 'extracting' || activeItem.status === 'queued')
  );
  const showComparison = Boolean(scannedResult && !isActiveItemProcessing);

  // Keeps the shared AI loader on screen long enough to be seen even when the
  // extraction endpoint answers (or fails) almost instantly.
  const startExtractionAnimation = () => {
    let finish!: () => void;
    const promise = new Promise<void>((resolve) => { finish = resolve; });
    const timer = window.setTimeout(finish, MIN_EXTRACTION_ANIMATION_MS);
    extractionGateRef.current = {
      promise,
      finish: () => {
        window.clearTimeout(timer);
        finish();
      },
    };
  };

  const stopExtractionAnimation = async () => {
    await extractionGateRef.current?.promise;
    extractionGateRef.current = null;
  };

  // Due-date calendar (UI only — still writes to scannedResult.dueDate)
  const dueDatePickerRef = useRef<HTMLDivElement>(null);
  const dueDateTriggerRef = useRef<HTMLButtonElement>(null);
  const dueDateCalendarRef = useRef<HTMLDivElement>(null);
  const [dueDatePickerOpen, setDueDatePickerOpen] = useState(false);
  const [dueDateMonth, setDueDateMonth] = useState(() => new Date());
  const [dueDatePos, setDueDatePos] = useState({ top: 0, left: 0 });
  const [schedulePanelOpen, setSchedulePanelOpen] = useState(true);

  const getCalendarMonth = (value: string | null) => {
    if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const [year, month] = value.split('-').map(Number);
      return new Date(year, month - 1, 1);
    }
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  };

  const formatDueDate = (value: string | null) => {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'Pick due date';
    const [year, month, day] = value.split('-').map(Number);
    return new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(new Date(year, month - 1, day));
  };

  const toIsoDate = (date: Date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const getCalendarCells = (monthDate: Date): Array<number | null> => {
    const year = monthDate.getFullYear();
    const month = monthDate.getMonth();
    const leadingBlanks = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<number | null> = [
      ...Array.from({ length: leadingBlanks }, () => null),
      ...Array.from({ length: daysInMonth }, (_, index) => index + 1),
    ];
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  };

  const calendarYear = dueDateMonth.getFullYear();
  const calendarMonthIndex = dueDateMonth.getMonth();
  const calendarCells = getCalendarCells(dueDateMonth);
  const todayIso = toIsoDate(new Date());

  const formatScheduleDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const [year, month, day] = value.split('-').map(Number);
    return new Intl.DateTimeFormat('en-IN', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(new Date(year, month - 1, day));
  };

  const previewSequence = useMemo(() => {
    if (scannedResult) {
      const resolved = resolvePreviewSequenceSteps(scannedResult, caps, planTier, allowPreDueVoice);
      if (resolved.length > 0) return resolved;
    }
    return storedCadence?.sequence || defaultRecoverySequence;
  }, [scannedResult, caps, planTier, allowPreDueVoice, storedCadence]);

  const dueDateNeedsRestart = Boolean(
    scannedResult && needsStartTodayConfirmation(scannedResult.dueDate, previewSequence)
  );
  const recoverySchedule = useMemo(() => {
    if (!scannedResult?.dueDate) return null;
    return buildRecoverySchedulePreview(
      previewSequence,
      scannedResult.dueDate,
      scannedResult.cycleStartedDate,
      {
        startFromToday:
          scannedResult.startFromToday === true && dueIsTodayOrPast(scannedResult.dueDate),
      }
    );
  }, [
    previewSequence,
    scannedResult?.dueDate,
    scannedResult?.cycleStartedDate,
    scannedResult?.startFromToday,
  ]);

  const showSchedulePanel = showComparison && Boolean(scannedResult?.dueDate);

  const getChannelIcon = (channel: RecoveryChannel) => {
    if (channel === 'email') return Mail;
    if (channel === 'whatsapp') return WhatsAppLogo;
    return Phone;
  };

  const getChannelLabel = (channel: RecoveryChannel) => {
    if (channel === 'email') return 'EMAIL';
    if (channel === 'whatsapp') return 'WA';
    return 'CALL';
  };

  const openDueDatePicker = () => {
    if (dueDatePickerOpen) {
      setDueDatePickerOpen(false);
      return;
    }
    setDueDateMonth(getCalendarMonth(scannedResult?.dueDate || null));
    const rect = dueDateTriggerRef.current?.getBoundingClientRect();
    if (rect) {
      const width = 268;
      const height = 320;
      const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
      const below = rect.bottom + 8;
      const top = below + height > window.innerHeight ? Math.max(8, rect.top - height - 8) : below;
      setDueDatePos({ top, left });
    }
    setDueDatePickerOpen(true);
  };

  useEffect(() => {
    if (!dueDatePickerOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      const insideTrigger = dueDatePickerRef.current?.contains(target);
      const insideCalendar = dueDateCalendarRef.current?.contains(target);
      if (!insideTrigger && !insideCalendar) {
        setDueDatePickerOpen(false);
      }
    };
    const closePicker = () => setDueDatePickerOpen(false);
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('resize', closePicker);
    window.addEventListener('scroll', closePicker, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('resize', closePicker);
      window.removeEventListener('scroll', closePicker, true);
    };
  }, [dueDatePickerOpen]);

  // Accept one or many invoice files in the same Smart Invoice Intake tab.
  const isSupportedUploadFile = (file: File) => {
    const type = file.type.toLowerCase();
    return (
      type === 'application/pdf' ||
      type.startsWith('image/') ||
      type.startsWith('text/') ||
      /\.(pdf|png|jpe?g|webp|csv|txt)$/i.test(file.name)
    );
  };

  const handleFilesPicked = (files: FileList | File[]) => {
    const list = Array.from(files);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!list.length) return;

    if (aiLocked) {
      requestAiSetup();
      return;
    }

    const rejectedReasons: string[] = [];
    const accepted: File[] = [];

    for (const file of list) {
      if (!isSupportedUploadFile(file)) {
        rejectedReasons.push(`${file.name}: unsupported format (use PDF, PNG, JPG, WEBP, CSV, or TXT)`);
        continue;
      }
      if (file.size === 0) {
        rejectedReasons.push(`${file.name}: file is empty (0 bytes)`);
        continue;
      }
      if (file.size > MAX_RAW_UPLOAD_BYTES) {
        rejectedReasons.push(
          `${file.name}: exceeds the ${formatFileSizeLabel(MAX_RAW_UPLOAD_BYTES)} size limit`
        );
        continue;
      }
      accepted.push(file);
    }

    if (rejectedReasons.length) {
      setUploadError(`Cannot upload ${rejectedReasons.join(' · ')}`);
    } else {
      setUploadError(null);
    }

    if (!accepted.length) return;

    const items: BatchItem[] = accepted.map((file) => ({
      id: `inv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      fileName: file.name,
      fileSize: formatFileSizeLabel(file.size),
      documentUrl: URL.createObjectURL(file),
      documentText: null,
      email: '',
      phone: '',
      status: 'queued',
      preview: null,
      error: null,
    }));
    commitBatch([...batchRef.current, ...items]);
    if (!activeIdRef.current) selectActiveItem(items[0].id);

    // Text documents can be previewed and their contacts sniffed immediately;
    // PDFs/images get their contacts from the AI extraction result.
    items.forEach((item) => {
      const isTextDocument = item.file.type.startsWith('text/') || /\.(csv|txt)$/i.test(item.file.name);
      if (!isTextDocument) return;
      item.file.arrayBuffer()
        .then((buf) => {
          const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
          const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
          const phoneMatch = text.match(/(?:\+[1-9]\d{0,2}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?){2,4}\d{3,4}/);
          const sniffedPhone = phoneMatch?.[0] && validatePhoneNumber(phoneMatch[0]).isValid ? phoneMatch[0].trim() : '';
          commitBatch(batchRef.current.map((entry) => entry.id === item.id ? {
            ...entry,
            documentText: text.slice(0, 20000),
            email: emailMatch?.[0] || entry.email,
            phone: sniffedPhone || entry.phone,
          } : entry));
        })
        .catch(() => {
          // Ignore background sniffing errors; the document preview still works.
        });
    });
  };

  const updateBatchItem = (id: string, patch: Partial<BatchItem>) => {
    commitBatch(batchRef.current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const removeBatchItem = (id: string) => {
    const removed = batchRef.current.find((item) => item.id === id);
    if (removed?.documentUrl) URL.revokeObjectURL(removed.documentUrl);
    const next = batchRef.current.filter((item) => item.id !== id);
    commitBatch(next);
    if (activeIdRef.current === id) {
      const nextReady = next.find((item) => item.status === 'ready' && item.preview);
      selectActiveItem(nextReady?.id ?? next[0]?.id ?? null);
    }
  };

  const resetUploadState = () => {
    batchRef.current.forEach((item) => {
      if (item.documentUrl) URL.revokeObjectURL(item.documentUrl);
    });
    commitBatch([]);
    selectActiveItem(null);
    setUploadError(null);
    batchQueuedDuplicateRef.current = false;
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const updateAuditActivity = (patch: Partial<AuditActivity>) => {
    setAuditActivity((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const scheduleAuditHide = () => {
    if (auditHideTimerRef.current) window.clearTimeout(auditHideTimerRef.current);
    auditHideTimerRef.current = window.setTimeout(() => {
      setAuditActivity(null);
      auditHideTimerRef.current = null;
    }, 900);
  };

  const buildApprovalEdits = (preview: ParsedInvoicePreview): Partial<ExtractedInvoiceDraft> => ({
    party_name: preview.customerCompany,
    email: preview.customerEmail,
    phone: preview.customerPhone,
    gstin: preview.gstin,
    bill_no: preview.invoiceNumber,
    voucher_no: preview.voucherNo,
    currency: preview.currency,
    currency_code: preview.currencyCode || getCurrencyCode(preview.currency),
    overdue_amount: preview.amount,
    ...(preview.originalCurrencyCode
      ? {
          original_currency: preview.originalCurrency || preview.originalCurrencyCode,
          original_currency_code: preview.originalCurrencyCode,
          original_amount: preview.originalAmount ?? preview.amount,
          fx_rate: preview.fxRate ?? null,
        }
      : {}),
    running_balance: preview.amount,
    debit: preview.amount,
    due_date: preview.dueDate,
    due_date_source: preview.dueDateSource,
    payment_terms: preview.paymentTerms,
    payment_terms_days: preview.paymentTermsDays,
    transaction_date: preview.issueDate || preview.dueDate,
    oldest_due_date: preview.dueDate,
    cycle_started_date: preview.cycleStartedDate,
    max_overdue_days: preview.daysOverdue,
    summary: preview.summary,
    current_stage: preview.bucket === 'early' ? 'Friendly' : preview.bucket === '15+' ? 'Firm' : 'Escalation',
  });

  const commitApprovedInvoice = async (
    preview: ParsedInvoicePreview,
    result: InvoiceApprovalResult,
    meta?: InvoiceApprovedMeta
  ) => {
    if (onInvoiceApproved) {
      await onInvoiceApproved(result, meta);
      return;
    }

    // The owner chose to keep the existing copy, so nothing was inserted.
    if (result.inserted === false) return;

    onAddInvoice({
      invoiceNumber: preview.invoiceNumber || `INV-${Date.now().toString().slice(-4)}`,
      customerCompany: preview.customerCompany || 'Unspecified Client',
      customerName: preview.customerCompany || 'Accounts Payable',
      customerEmail: preview.customerEmail || '',
      customerPhone: preview.customerPhone || '',
      amount: preview.amount ?? 0,
      currency: getCurrencySymbol(preview.currency, '₹'),
      ...(preview.originalAmount !== undefined && preview.originalAmount !== null
        ? {
            originalAmount: Number(preview.originalAmount),
            originalCurrency: preview.originalCurrency || preview.currency,
            originalCurrencyCode: preview.originalCurrencyCode || getCurrencyCode(preview.currency),
            fxRate: preview.fxRate ?? undefined,
          }
        : {}),
      dueDate: preview.dueDate || new Date().toISOString().split('T')[0],
      daysOverdue: preview.daysOverdue,
      bucket: preview.bucket,
      riskScore: preview.riskScore,
      riskTier: preview.riskTier,
      riskReason: preview.riskReason,
      cadence: preview.selectedSequenceType === 'custom' ? preview.recommendedSequence : preview.selectedSequenceType,
      status: 'active',
      currentStage: preview.bucket === 'early' ? 'Friendly' : preview.bucket === '15+' ? 'Firm' : 'Escalation',
    });
  };

  // Approval path for the currently displayed review card only.
  const approvePreview = async (
    preview: ParsedInvoicePreview,
    itemId: string
  ): Promise<boolean> => {
    if (!preview.draftToken || approvingRef.current) return false;

    if (!preview.invoiceNumber?.trim()) {
      setUploadError('Add the highlighted invoice number before approving this invoice.');
      invoiceFieldRef.current?.focus();
      return false;
    }

    if (!preview.customerEmail?.trim()) {
      setUploadError('Add the highlighted email before approving this invoice.');
      emailFieldRef.current?.focus();
      return false;
    }

    const emailCheck = validateEmailFormat(preview.customerEmail);
    if (!emailCheck.isValid) {
      setUploadError(emailCheck.error || 'Enter a valid email address before approving this invoice.');
      emailFieldRef.current?.focus();
      return false;
    }

    if (!preview.customerPhone?.trim()) {
      setUploadError('Add the highlighted phone number before approving this invoice.');
      phoneFieldRef.current?.focus();
      return false;
    }

    const phoneCheck = validatePhoneNumber(preview.customerPhone);
    if (!phoneCheck.isValid) {
      setUploadError(phoneCheck.error || 'Enter a valid phone number before approving this invoice.');
      phoneFieldRef.current?.focus();
      return false;
    }

    if (quota?.isInvoiceLimitReached) {
      setUploadError(`Monthly quota of ${quota.invoiceLimit} invoices reached for ${formatPlanName(planTier)} tier. Please upgrade your plan to continue.`);
      if (onUpgradePrompt) {
        onUpgradePrompt(planTier === 'free' ? 'basic' : 'growth');
      }
      return false;
    }

    const activeSteps = resolvePreviewSequenceSteps(preview, caps, planTier, allowPreDueVoice);
    if (activeSteps.length === 0) {
      setUploadError('Add at least one outreach step before approving this invoice.');
      return false;
    }

    const sequenceSource =
      !preview.isSequenceCustomized &&
      preview.finalizedSequenceType === preview.selectedSequenceType &&
      preview.finalizedSequence.length > 0 &&
      preview.preDueWeeks === preDueWeeksFromSequence(preview.finalizedSequence)
        ? preview.finalizedSource === 'default'
          ? 'upload'
          : preview.finalizedSource
        : preview.selectedSequenceType === 'custom'
          ? 'upload-custom'
          : `preset:${preview.selectedSequenceType}`;

    approvingRef.current = true;
    setIsApproving(true);
    setUploadError(null);

    try {
      let approvalPreview = preview;
      const previewDisplayCode = getCurrencyCode(preview.currencyCode || preview.currency, accountCurrency);
      const previewBilledCode = preview.originalCurrencyCode
        ? getCurrencyCode(preview.originalCurrencyCode, previewDisplayCode)
        : previewDisplayCode;
      if (previewBilledCode !== accountCurrency && previewDisplayCode !== accountCurrency && preview.amount !== null) {
        const sourceAmt = Number(preview.originalAmount ?? preview.amount);
        const snapshot = await fetchLiveExchangeRates();
        const conv = convertCurrencyAmount(sourceAmt, previewBilledCode, accountCurrency, snapshot.rates);
        if (conv.converted) {
          approvalPreview = {
            ...preview,
            originalCurrency: getCurrencySymbol(previewBilledCode, previewBilledCode),
            originalCurrencyCode: previewBilledCode,
            originalAmount: sourceAmt,
            fxRate: conv.rate,
            fxSource: snapshot.source,
            amount: conv.amount,
            currency: accountCurrencySymbol,
            currencyCode: accountCurrency,
          };
        }
      }

      const result = await approveInvoiceDraft(
        approvalPreview.draftToken!,
        buildApprovalEdits(approvalPreview),
        {
          startFromToday: approvalPreview.startFromToday === true,
          sequence: activeSteps,
          sequenceSource,
        }
      );

      if (!result.inserted) {
        setUploadError(result.message || 'Invoice was not added because it already exists.');
        updateBatchItem(itemId, { preview: { ...approvalPreview, isDuplicate: true } });
        if (activeIdRef.current === itemId) selectActiveItem(itemId);
        return false;
      }

      const hasMoreInBatch = batchRef.current.some((item) => item.id !== itemId);
      if (result.duplicate) batchQueuedDuplicateRef.current = true;
      const routeToApprovals = !hasMoreInBatch && batchQueuedDuplicateRef.current;
      if (!hasMoreInBatch) batchQueuedDuplicateRef.current = false;

      await commitApprovedInvoice(approvalPreview, result, {
        hasMoreInBatch,
        routeToApprovals,
      });
      removeBatchItem(itemId);
      return true;
    } catch (err: any) {
      console.warn('Invoice approval error:', err);
      setUploadError(err?.message || 'Approval failed. No database row was created.');
      return false;
    } finally {
      approvingRef.current = false;
      setIsApproving(false);
    }
  };

  const buildPreviewFromExtraction = (
    item: BatchItem,
    result: InvoiceExtractionResult
  ): ParsedInvoicePreview => {
    const extracted = result.extracted;
    const detectedCurrency =
      getCurrencyInfo(extracted.currency_code || extracted.currency) ||
      detectCurrencyFromText(extracted.summary || '');
    const overdueStatus = computeOverdueStatus({
      due_date: extracted.due_date,
      oldest_due_date: extracted.oldest_due_date,
      max_overdue_days: extracted.max_overdue_days,
    });
    const daysOverdue = overdueStatus.overdueDays;
    const daysUntilDue = overdueStatus.daysUntilDue;
    const bucket: 'early' | '15+' | '30+' | '60+' = daysOverdue >= 60
      ? '60+'
      : daysOverdue >= 30
        ? '30+'
        : daysOverdue >= 15
          ? '15+'
          : 'early';

    const accountCurrency = getCurrencyCode(currentUser?.currency, 'INR');
    const accountCurrencySymbol = getCurrencySymbol(accountCurrency, '₹');

    const clientDetRisk = computeDeterministicRisk({
      due_date: extracted.due_date,
      transaction_date: extracted.transaction_date,
      payment_terms: extracted.payment_terms,
      payment_terms_days: extracted.payment_terms_days,
      overdue_amount: extracted.overdue_amount,
      currency: detectedCurrency?.symbol || getCurrencySymbol(extracted.currency, accountCurrencySymbol),
      currency_code: detectedCurrency?.code || getCurrencyCode(extracted.currency, accountCurrency),
      gstin: extracted.gstin,
      email: extracted.customer_email || extracted.email || item.email || null,
      phone: extracted.phone || item.phone || null,
      dispute: extracted.dispute,
      sentiment: extracted.sentiment,
      sentiment_score: extracted.sentiment_score,
    });

    const serverScore =
      result.risk?.risk_score !== null && result.risk?.risk_score !== undefined
        ? clampRiskScore(result.risk.risk_score)
        : null;
    const riskScore = serverScore ?? clientDetRisk.risk_score;
    const riskTier = getRiskTierFromScore(riskScore);
    const riskReason = result.risk?.risk_reason || clientDetRisk.risk_reason;
    const riskServerAdjustment = serverScore !== null ? serverScore - clientDetRisk.risk_score : 0;
    const recommendedSequence =
      result.risk?.recommended_sequence || recommendSequenceForRiskScore(riskScore);

    const finalizedSource: 'Credentials' | 'local' | 'default' =
      result.schedule_preview?.source === 'Credentials' && result.schedule_preview.sequence?.length
        ? 'Credentials'
        : storedCadence?.sequence?.length
          ? 'local'
          : 'default';
    const rawFinalized =
      finalizedSource === 'Credentials'
        ? result.schedule_preview?.sequence || []
        : finalizedSource === 'local'
          ? storedCadence?.sequence || []
          : [];
    const finalizedSequence = normalizeToSequenceDaySteps(rawFinalized);
    const finalizedSequenceType =
      finalizedSource !== 'default' && finalizedSequence.length > 0
        ? detectSequenceTypeFromSteps(finalizedSequence, caps)
        : null;

    const initialRecommendedType: SequencePresetId = caps.types[recommendedSequence]
      ? recommendedSequence
      : caps.types.standard
        ? 'standard'
        : 'light';

    // Preselect the risk-score recommendation by default (user can still switch).
    const selectedSequenceType: SequenceType = initialRecommendedType;
    const initialSourceSteps = filterStepsForCaps(
      SEQUENCE_PRESETS.find((preset) => preset.id === initialRecommendedType)?.steps ||
        SEQUENCE_PRESETS[0].steps,
      caps
    );
    const customSteps = limitChannelCounts(
      initialSourceSteps.filter((step) => caps.channels[step.channel])
    );
    const preDueWeeks = 0;

    return {
      invoiceNumber: extracted.bill_no,
      gstin: extracted.gstin,
      voucherNo: extracted.voucher_no,
      customerCompany: extracted.party_name,
      customerEmail: extracted.customer_email || extracted.email || item.email || null,
      customerPhone: extracted.phone || item.phone || null,
      amount: extracted.overdue_amount,
      currency: detectedCurrency?.symbol || getCurrencySymbol(extracted.currency, accountCurrencySymbol),
      currencyCode: detectedCurrency?.code || getCurrencyCode(extracted.currency, accountCurrency),
      originalCurrency: extracted.original_currency ?? null,
      originalCurrencyCode: extracted.original_currency_code ?? null,
      originalAmount: extracted.original_amount ?? null,
      fxRate: extracted.fx_rate ?? null,
      fxSource: extracted.fx_source ?? null,
      issueDate: extracted.transaction_date,
      dueDate: extracted.due_date,
      dueDateSource: extracted.due_date_source,
      paymentTerms: extracted.payment_terms,
      paymentTermsDays: extracted.payment_terms_days,
      daysOverdue,
      daysUntilDue,
      bucket,
      riskScore,
      riskTier,
      riskReason,
      riskServerAdjustment,
      recommendedSequence,
      selectedSequenceType,
      finalizedSequence,
      finalizedSequenceType,
      finalizedSource,
      customSteps,
      preDueWeeks,
      isSequenceCustomized: false,
      isCustomizingSequence: false,
      isDuplicate: Boolean(result.duplicate),
      confidenceScore: 96,
      isAiExtracted: true,
      summary: extracted.summary,
      cycleStartedDate: extracted.cycle_started_date,
      draftToken: result.draftToken,
      previewSequence: finalizedSequence.length ? finalizedSequence : defaultRecoverySequence,
      previewSource: finalizedSource,
    };
  };

  // Extract every selected file into its own review card. Nothing is approved
  // here — each invoice stays editable until the user approves it.
  const handleProcessUpload = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();

    if (aiLocked) {
      requestAiSetup();
      return;
    }

    const queue = batchRef.current.filter((item) => item.status === 'queued' || item.status === 'error');
    if (!queue.length) {
      setUploadError('Select or drop one or more invoice files first.');
      return;
    }

    if (quota?.isInvoiceLimitReached) {
      setUploadError(`Monthly quota of ${quota.invoiceLimit} invoices reached for ${formatPlanName(planTier)} tier. Please upgrade your plan to continue.`);
      if (onUpgradePrompt) {
        onUpgradePrompt(planTier === 'free' ? 'basic' : 'growth');
      }
      return;
    }

    if (quota && !quota.isCustom && queue.length > quota.invoicesRemaining) {
      setUploadError(`Only ${quota.invoicesRemaining} invoice(s) left in this month's quota. Remove ${queue.length - quota.invoicesRemaining} file(s) or upgrade your plan.`);
      return;
    }

    if (auditHideTimerRef.current) {
      window.clearTimeout(auditHideTimerRef.current);
      auditHideTimerRef.current = null;
    }

    setUploadError(null);
    hasRevealedReadyRef.current = false;
    batchQueuedDuplicateRef.current = false;
    startExtractionAnimation();
    setIsScanning(true);
    selectActiveItem(queue[0].id);
    queue.forEach((item) => updateBatchItem(item.id, { status: 'extracting', error: null, preview: null }));
    setAuditActivity({
      fileName: queue.length > 1 ? `${queue.length} invoice files` : queue[0].fileName,
      invoiceLabel: 'Awaiting parse',
      stage: 'uploading',
    });

    let duplicateCount = 0;
    let failureCount = 0;
    const failureDetails: string[] = [];

    for (const item of queue) {
      updateAuditActivity({
        fileName: item.fileName,
        invoiceLabel: 'Awaiting parse',
        stage: 'uploading',
      });

      try {
        updateAuditActivity({ stage: 'parsing' });

        // Decode/compress in-browser so large invoices stay under the API's
        // serverless body limit without sending the original base64 bytes.
        const prepared = await prepareInvoiceUpload(item.file);

        const result = await extractInvoiceWithWorkflow({
          documentBlocks: prepared.documentBlocks,
          fileName: item.fileName,
          fileType: item.file.type || 'application/pdf',
          debtorEmail: item.email,
          debtorPhone: item.phone,
          customer_uid: loggedInUid,
          userEmail: effectiveUserEmail,
          userTier: effectiveUserTier,
          userName: effectiveUserName,
          userCompany: effectiveUserCompany,
          userCurrency: accountCurrency,
          sequence: storedCadence?.sequence || defaultRecoverySequence,
          totalDays: storedCadence?.totalDays,
        });

        const preview = buildPreviewFromExtraction(item, result);
        updateAuditActivity({
          invoiceLabel: preview.invoiceNumber || item.fileName,
          stage: 'parsed',
        });
        updateBatchItem(item.id, { status: 'ready', preview, error: null });
        // Reveal the first finished invoice as soon as it is available; later
        // completions stay in the batch list so the user does not lose context.
        if (!hasRevealedReadyRef.current) {
          hasRevealedReadyRef.current = true;
          selectActiveItem(item.id);
        }
        if (result.duplicate) duplicateCount += 1;
      } catch (err: any) {
        console.warn('Invoice extraction error:', err);
        if (err?.code === 'AI_NOT_CONFIGURED' || err?.status === 428) {
          // Keep the file queued so it can be extracted right after the user
          // connects a provider and key.
          const setupMessage =
            err?.message || 'Connect an AI provider (model + API key) in Configure Channels before uploading invoices.';
          updateBatchItem(item.id, { status: 'queued', error: null });
          setUploadError(setupMessage);
          requestAiSetup(setupMessage);
          break;
        }
        const reason = err?.message || 'Extraction failed for this file.';
        failureCount += 1;
        failureDetails.push(`${item.fileName}: ${reason}`);
        updateBatchItem(item.id, {
          status: 'error',
          error: reason,
        });
      }
    }

    if (failureCount > 0) {
      setUploadError(
        failureCount === 1
          ? `Extraction failed — ${failureDetails[0]}`
          : `${failureCount} files failed extraction: ${failureDetails.slice(0, 2).join(' · ')}${failureCount > 2 ? ` (+${failureCount - 2} more)` : ''}`
      );
    } else if (duplicateCount) {
      setUploadError(`${duplicateCount} invoice(s) look like duplicates — review them before approving.`);
    }

    await stopExtractionAnimation();
    setIsScanning(false);
    scheduleAuditHide();
  };

  const handleApproveScanned = async () => {
    const itemId = activeIdRef.current;
    const preview = batchRef.current.find((item) => item.id === itemId)?.preview;
    if (!itemId || !preview) return;

    const sequence = resolvePreviewSequenceSteps(preview, caps, planTier, allowPreDueVoice);
    if (
      needsStartTodayConfirmation(preview.dueDate, sequence) &&
      preview.startFromToday === undefined
    ) {
      setPendingDueDateApproval({ preview, itemId });
      return;
    }
    await approvePreview(preview, itemId);
  };

  const resolveDueDateApproval = async (startFromToday: boolean) => {
    const pending = pendingDueDateApproval;
    if (!pending) return;
    setPendingDueDateApproval(null);
    const updatedPreview = { ...pending.preview, startFromToday };
    commitBatch(
      batchRef.current.map((item) =>
        item.id === pending.itemId ? { ...item, preview: updatedPreview } : item
      )
    );
    await approvePreview(updatedPreview, pending.itemId);
  };

  const setDueDateDecision = (startFromToday: boolean) => {
    setScannedResult((prev) => ({ ...prev, startFromToday }));
  };

  const selectPreviewPreset = (presetId: SequencePresetId) => {
    const preset = SEQUENCE_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    if (!caps.types[presetId]) {
      onUpgradePrompt(preset.requiredTier);
      return;
    }
    setUploadError(null);
    setScannedResult((prev) => ({
      ...prev,
      selectedSequenceType: presetId,
      isSequenceCustomized: false,
      isCustomizingSequence: false,
    }));
  };

  const selectPreviewCustom = () => {
    if (!caps.custom && scannedResult?.finalizedSequenceType !== 'custom') {
      onUpgradePrompt('growth');
      return;
    }
    setUploadError(null);
    setScannedResult((prev) => {
      const currentSteps = resolvePreviewSequenceSteps(prev, caps, planTier, allowPreDueVoice);
      const nextTemplateSteps =
        prev.selectedSequenceType === 'custom' && prev.customSteps.length > 0
          ? prev.customSteps
          : stepsFromSequence(currentSteps)
              .filter((step) => caps.channels[step.channel])
              .map((step, index) => ({
                ...step,
                id: `custom-${Date.now()}-${index}`,
              }));
      return {
        ...prev,
        selectedSequenceType: 'custom',
        customSteps: limitChannelCounts(nextTemplateSteps),
        isCustomizingSequence: caps.custom,
      };
    });
  };

  const toggleUploadCustomizer = () => {
    if (!caps.custom) {
      onUpgradePrompt('growth');
      return;
    }
    setScannedResult((prev) => {
      if (prev.isCustomizingSequence) {
        return { ...prev, isCustomizingSequence: false };
      }
      const currentSteps = resolvePreviewSequenceSteps(prev, caps, planTier, allowPreDueVoice);
      const nextTemplateSteps =
        prev.selectedSequenceType === 'custom' && prev.customSteps.length > 0
          ? prev.customSteps
          : stepsFromSequence(currentSteps)
              .filter((step) => caps.channels[step.channel])
              .map((step, index) => ({
                ...step,
                id: `custom-${Date.now()}-${index}`,
              }));
      return {
        ...prev,
        selectedSequenceType: 'custom',
        customSteps: limitChannelCounts(nextTemplateSteps),
        isCustomizingSequence: true,
      };
    });
  };

  const addPreviewCustomStep = () => {
    if (!caps.custom) {
      onUpgradePrompt('growth');
      return;
    }
    setScannedResult((prev) => {
      const preDue = buildPreDueTemplateSteps(prev.preDueWeeks, caps, planTier, allowPreDueVoice);
      const currentCounts = countSteps([...preDue, ...prev.customSteps]);
      const nextChannel = CHANNEL_META.find(
        (meta) => caps.channels[meta.id] && currentCounts[meta.id] < MAX_TOUCHES_PER_CHANNEL
      )?.id;
      if (!nextChannel) {
        setUploadError('All available channels have reached the maximum 10 touches.');
        return prev;
      }
      const nextDay = clamp(
        prev.customSteps.reduce((max, step) => Math.max(max, step.day), 0) + 1,
        1,
        caps.maxDays
      );
      setUploadError(null);
      return {
        ...prev,
        selectedSequenceType: 'custom',
        isSequenceCustomized: true,
        isCustomizingSequence: true,
        customSteps: [
          ...prev.customSteps,
          { id: `custom-${Date.now()}-${prev.customSteps.length}`, day: nextDay, channel: nextChannel },
        ],
      };
    });
  };

  const updatePreviewCustomStep = (
    id: string,
    patch: Partial<Pick<SequenceTemplateStep, 'day' | 'channel'>>
  ) => {
    setScannedResult((prev) => {
      if (patch.channel) {
        const existing = prev.customSteps.find((step) => step.id === id);
        const preDue = buildPreDueTemplateSteps(prev.preDueWeeks, caps, planTier, allowPreDueVoice);
        const currentCounts = countSteps([...preDue, ...prev.customSteps]);
        if (
          existing &&
          existing.channel !== patch.channel &&
          currentCounts[patch.channel] >= MAX_TOUCHES_PER_CHANNEL
        ) {
          setUploadError(
            `${CHANNEL_META.find((item) => item.id === patch.channel)?.label} already has the maximum 10 touches.`
          );
          return prev;
        }
      }
      const nextDay =
        patch.day === undefined ? undefined : clamp(Math.round(patch.day || 1), 1, caps.maxDays);
      setUploadError(null);
      return {
        ...prev,
        selectedSequenceType: 'custom',
        isSequenceCustomized: true,
        customSteps: prev.customSteps.map((step) =>
          step.id === id
            ? {
                ...step,
                ...patch,
                ...(nextDay === undefined ? {} : { day: nextDay }),
                id: /^custom-/i.test(step.id) ? step.id : `custom-${Date.now()}-${step.day}`,
              }
            : step
        ),
      };
    });
  };

  const removePreviewCustomStep = (id: string) => {
    setScannedResult((prev) => ({
      ...prev,
      selectedSequenceType: 'custom',
      isSequenceCustomized: true,
      customSteps: prev.customSteps.filter((step) => step.id !== id),
    }));
  };

  const setPreviewPreDueWeeks = (weeks: number) => {
    setScannedResult((prev) => ({
      ...prev,
      preDueWeeks: clamp(weeks, 0, Math.max(...PRE_DUE_WEEK_OPTIONS)),
      isSequenceCustomized: prev.selectedSequenceType === 'custom' ? true : prev.isSequenceCustomized,
    }));
  };

  const resetPreviewSequenceToFinalized = () => {
    setUploadError(null);
    setScannedResult((prev) => {
      const targetType: SequenceType =
        prev.finalizedSequenceType ||
        (caps.types[prev.recommendedSequence] ? prev.recommendedSequence : 'light');
      const sourceSteps =
        prev.finalizedSequence.length > 0
          ? stepsFromSequence(prev.finalizedSequence)
          : filterStepsForCaps(
              SEQUENCE_PRESETS.find((preset) => preset.id === prev.recommendedSequence)?.steps ||
                SEQUENCE_PRESETS[0].steps,
              caps
            );
      return {
        ...prev,
        selectedSequenceType: targetType,
        customSteps: limitChannelCounts(sourceSteps.filter((step) => caps.channels[step.channel])),
        preDueWeeks:
          prev.finalizedSequence.length > 0 ? preDueWeeksFromSequence(prev.finalizedSequence) : 0,
        isSequenceCustomized: false,
      };
    });
  };

  // Manual Form States
  const accountCurrency = getCurrencyCode(currentUser?.currency, 'INR');
  const accountCurrencySymbol = getCurrencySymbol(accountCurrency, '₹');
  const PHONE_COUNTRY_CODES = [
    { code: '+91', label: 'India (+91)' },
    { code: '+1', label: 'US/Canada (+1)' },
    { code: '+44', label: 'UK (+44)' },
    { code: '+61', label: 'Australia (+61)' },
    { code: '+65', label: 'Singapore (+65)' },
    { code: '+971', label: 'UAE (+971)' },
    { code: '+966', label: 'Saudi Arabia (+966)' },
    { code: '+974', label: 'Qatar (+974)' },
    { code: '+973', label: 'Bahrain (+973)' },
    { code: '+968', label: 'Oman (+968)' },
    { code: '+81', label: 'Japan (+81)' },
    { code: '+49', label: 'Germany (+49)' },
    { code: '+33', label: 'France (+33)' },
    { code: '+31', label: 'Netherlands (+31)' },
    { code: '+234', label: 'Nigeria (+234)' },
    { code: '+254', label: 'Kenya (+254)' },
    { code: '+27', label: 'South Africa (+27)' },
  ] as const;
  const splitPhoneCountryCode = (value: string | null | undefined) => {
    const raw = String(value || '').trim();
    if (!raw) return { dialCode: '+91', national: '' };
    const compact = raw.replace(/[\s()-]/g, '');
    if (compact.startsWith('+')) {
      const match = [...PHONE_COUNTRY_CODES]
        .map((c) => c.code)
        .sort((a, b) => b.length - a.length)
        .find((code) => compact.startsWith(code));
      if (match) return { dialCode: match, national: compact.slice(match.length) };
      const m = compact.match(/^(\+\d{1,4})(.*)$/);
      if (m) return { dialCode: m[1], national: (m[2] || '').replace(/\D/g, '') };
    }
    return { dialCode: '+91', national: compact.replace(/\D/g, '') };
  };
  const composeIntlPhone = (dialCode: string, national: string) => {
    const digits = String(national || '').replace(/\D/g, '');
    if (!digits) return '';
    const code = String(dialCode || '+91').trim() || '+91';
    return `${code.startsWith('+') ? code : `+${code.replace(/\D/g, '')}`}${digits}`;
  };

  const [manualInvoiceNo, setManualInvoiceNo] = useState('');
  const [manualGstin, setManualGstin] = useState('');
  const [manualCompany, setManualCompany] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [manualPhoneCountryCode, setManualPhoneCountryCode] = useState('+91');
  const [manualPhoneNational, setManualPhoneNational] = useState('');
  const manualPhone = composeIntlPhone(manualPhoneCountryCode, manualPhoneNational);
  const [manualAmount, setManualAmount] = useState<number>(50000);
  const [manualCurrency, setManualCurrency] = useState(() => accountCurrency);
  const [isManualCurrencyValid, setIsManualCurrencyValid] = useState(true);
  const [manualDueDate, setManualDueDate] = useState('2024-10-15');
  const [manualSequenceOverride, setManualSequenceOverride] = useState<SequencePresetId | null>(null);
  const [manualError, setManualError] = useState<string | null>(null);
  const [isSubmittingManual, setIsSubmittingManual] = useState(false);
  const manualInvoiceFieldRef = useRef<HTMLInputElement | null>(null);
  const manualGstinFieldRef = useRef<HTMLInputElement | null>(null);
  const manualEmailFieldRef = useRef<HTMLInputElement | null>(null);
  const manualPhoneFieldRef = useRef<HTMLInputElement | null>(null);

  const manualDuplicateMatch = useMemo(
    () => findMatchingDuplicateInvoice(existingInvoices, manualInvoiceNo, manualGstin),
    [existingInvoices, manualInvoiceNo, manualGstin]
  );

  const manualEmailError = useMemo(
    () => (manualEmail.trim() ? validateEmailFormat(manualEmail).error || null : null),
    [manualEmail]
  );

  const manualPhoneError = useMemo(
    () => (manualPhone.trim() ? validatePhoneNumber(manualPhone).error || null : null),
    [manualPhone]
  );

  useEffect(() => {
    setManualCurrency(accountCurrency);
    setIsManualCurrencyValid(true);
  }, [accountCurrency]);

  const getManualBucket = (dueDateStr: string): 'early' | '15+' | '30+' | '60+' => {
    const overdue = computeOverdueStatus({ due_date: dueDateStr }).overdueDays;
    if (overdue >= 60) return '60+';
    if (overdue >= 30) return '30+';
    if (overdue >= 15) return '15+';
    return 'early';
  };

  const manualRiskPreview = useMemo(
    () =>
      computeDeterministicRisk({
        due_date: manualDueDate,
        overdue_amount: manualAmount,
        currency_code: manualCurrency,
        gstin: manualGstin.trim() || null,
        email: manualEmail || null,
        phone: manualPhone || null,
      }),
    [manualDueDate, manualAmount, manualCurrency, manualGstin, manualEmail, manualPhone]
  );

  const handleEnrollManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingManual) return;
    setManualError(null);

    if (!manualInvoiceNo.trim()) {
      setManualError('Add the invoice number before adding this invoice.');
      manualInvoiceFieldRef.current?.focus();
      return;
    }

    if (!manualCompany.trim()) {
      setManualError('Add the customer or company name before adding this invoice.');
      return;
    }

    if (manualEmail.trim()) {
      const emailCheck = validateEmailFormat(manualEmail);
      if (!emailCheck.isValid) {
        setManualError(emailCheck.error || 'Enter a valid email address.');
        manualEmailFieldRef.current?.focus();
        return;
      }
    }

    if (manualPhone.trim()) {
      const phoneCheck = validatePhoneNumber(manualPhone);
      if (!phoneCheck.isValid) {
        setManualError(phoneCheck.error || 'Enter a valid phone number.');
        manualPhoneFieldRef.current?.focus();
        return;
      }
    }

    if (!isManualCurrencyValid) {
      setManualError('Select a valid currency before adding this invoice.');
      return;
    }

    if (!Number.isFinite(Number(manualAmount)) || Number(manualAmount) <= 0) {
      setManualError('Enter a valid amount greater than 0.');
      return;
    }

    if (!manualDueDate) {
      setManualError('Select a due date before adding this invoice.');
      return;
    }

    if (quota?.isInvoiceLimitReached) {
      const msg = `Monthly quota of ${quota.invoiceLimit} invoices reached for ${formatPlanName(planTier)} tier. Please upgrade your plan to continue.`;
      setManualError(msg);
      setUploadError(msg);
      if (onUpgradePrompt) {
        onUpgradePrompt(planTier === 'free' ? 'basic' : 'growth');
      }
      return;
    }

    setIsSubmittingManual(true);
    try {
      let finalAmount = Number(manualAmount);
      const rawOriginalAmount = Number(manualAmount);
      const chosenCode = getCurrencyCode(manualCurrency, accountCurrency);
      let convertedMeta: {
        originalAmount?: number;
        originalCurrency?: string;
        originalCurrencyCode?: string;
        fxRate?: number;
      } = {
        originalAmount: rawOriginalAmount,
        originalCurrency: getCurrencySymbol(chosenCode, chosenCode),
        originalCurrencyCode: chosenCode,
      };

      if (chosenCode !== accountCurrency) {
        const snapshot = await fetchLiveExchangeRates();
        const conv = convertCurrencyAmount(finalAmount, chosenCode, accountCurrency, snapshot.rates);
        if (conv.converted) {
          finalAmount = conv.amount;
          convertedMeta.fxRate = conv.rate;
        }
      }

      const bucket = getManualBucket(manualDueDate);
      const cadence: CadenceIntensity = manualSequenceOverride || manualRiskPreview.recommended_sequence;

      await onAddInvoice({
        invoiceNumber: manualInvoiceNo.trim(),
        ...(manualGstin.trim() ? { gstin: manualGstin.trim() } : {}),
        customerCompany: manualCompany.trim(),
        customerName: manualCompany.trim() || 'Accounts Payable',
        customerEmail: manualEmail.trim(),
        customerPhone: manualPhone.trim(),
        amount: finalAmount,
        currency: accountCurrencySymbol,
        ...convertedMeta,
        dueDate: manualDueDate,
        daysOverdue: manualRiskPreview.overdue_days,
        bucket: bucket,
        riskScore: manualRiskPreview.risk_score,
        riskTier: manualRiskPreview.risk_tier,
        riskReason: manualRiskPreview.risk_reason,
        cadence: cadence,
        status: 'active',
        currentStage: bucket === 'early' ? 'Friendly' : 'Firm',
      });

      setManualInvoiceNo('');
      setManualGstin('');
      setManualCompany('');
      setManualEmail('');
      setManualPhoneCountryCode('+91');
      setManualPhoneNational('');
      setManualAmount(50000);
      setManualCurrency(accountCurrency);
      setManualSequenceOverride(null);
      setManualError(null);
    } finally {
      setIsSubmittingManual(false);
    }
  };

  const renderExtractField = (config: {
    label: string;
    value: string | number | null;
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
    placeholder?: string;
    type?: 'text' | 'email' | 'tel' | 'number' | 'date';
    mono?: boolean;
    conflict?: boolean;
    missing?: boolean;
    invalidText?: string | null;
    inputRef?: React.Ref<HTMLInputElement>;
    prefix?: string;
  }) => {
    const isEmpty = config.value === null || config.value === '';
    const hasInvalid = Boolean(config.invalidText);

    return (
      <label className={`intake-field ${config.mono ? 'is-mono' : ''} ${isEmpty ? 'is-empty' : ''} ${config.conflict || hasInvalid ? 'is-conflict' : ''} ${config.missing ? 'is-missing' : ''}`}>
        <span className="intake-field-label">
          {config.label}
          {config.conflict && <span className="intake-conflict-badge">Duplicate</span>}
          {!config.conflict && hasInvalid && <span className="intake-invalid-badge">Invalid</span>}
          {config.missing && <span className="intake-missing-badge">Required</span>}
        </span>
        <span className="intake-field-control">
          {config.prefix && <span className="intake-field-prefix">{config.prefix}</span>}
          <input
            ref={config.inputRef}
            type={config.type || 'text'}
            value={config.value ?? ''}
            placeholder={config.placeholder}
            onChange={config.onChange}
          />
        </span>
        {config.invalidText && <span className="intake-field-error">{config.invalidText}</span>}
      </label>
    );
  };

  const renderUploadedDocument = (activeProcessing: boolean) => {
    const lowerName = (selectedFile?.name || '').toLowerCase();
    const isPdf = selectedFile?.type === 'application/pdf' || lowerName.endsWith('.pdf');
    const isImage = selectedFile?.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(lowerName);
    const isText = selectedFile?.type.startsWith('text/') || /\.(csv|txt)$/i.test(lowerName);

    return (
      <div className="intake-panel document-panel flex flex-col h-full min-h-0 overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-slate-200 dark:border-white/[0.08] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={resetUploadState}
              disabled={isScanning || isApproving}
              title="Back to upload page to choose or replace files"
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-semibold text-zinc-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-700 bg-white/80 dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>
            <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 bg-purple-600 text-white">
              <FileText className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-zinc-900 dark:text-white truncate">
                {batch.length > 1 ? `${batch.length} invoices · ${uploadedFileName}` : (uploadedFileName || 'Uploaded invoice')}
              </div>
              <div className="text-[10px] text-zinc-500 dark:text-zinc-400 font-mono truncate">
                {uploadedFileSize} • {isScanning
                  ? pendingCount > 0
                    ? `AI extraction · ${readyCount}/${batch.length} ready`
                    : 'AI extraction in progress'
                  : activeItem?.status === 'error'
                    ? 'Extraction failed'
                    : 'Uploaded document'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isScanning || isApproving}
              title="Add another invoice file"
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 border border-slate-200 dark:border-zinc-700 bg-white/80 dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Add</span>
            </button>
            {batch.length > 1 && activeItem && (
              <button
                type="button"
                onClick={() => removeBatchItem(activeItem.id)}
                disabled={isScanning || isApproving}
                title="Remove this file"
                className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {batch.length > 1 && (
          <div className="intake-batch-list shrink-0">
            {batch.map((item, index) => (
              <button
                key={item.id}
                type="button"
                onClick={() => selectActiveItem(item.id)}
                className={`intake-batch-item ${item.id === activeId ? 'is-active' : ''}`}
                title={item.fileName}
              >
                <span className="intake-batch-index">{index + 1}</span>
                <span className="min-w-0 flex-1 truncate">{item.fileName}</span>
                <span className={`intake-batch-status is-${item.status}`}>
                  {item.status === 'ready' ? 'Ready' : item.status === 'extracting' ? 'Parsing' : item.status === 'error' ? 'Failed' : 'Queued'}
                </span>
              </button>
            ))}
          </div>
        )}

        {!isScanning && batch.some((item) => item.status === 'queued' || item.status === 'error') && (
          <div className="shrink-0 px-3.5 py-2 border-b border-slate-200 dark:border-white/[0.08] bg-purple-50/40 dark:bg-purple-950/20">
            <button
              type="button"
              onClick={() => void handleProcessUpload()}
              className="w-full py-2 rounded-lg font-bold text-xs text-white bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 shadow-md shadow-purple-600/30 transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>
                {(() => {
                  const pending = batch.filter((item) => item.status === 'queued' || item.status === 'error').length;
                  return pending > 1 ? `Extract ${pending} Invoices & Review` : 'Extract & Review Invoice';
                })()}
              </span>
            </button>
          </div>
        )}

        <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
          <InvoiceDocumentViewer
            documentUrl={documentUrl}
            isPdf={isPdf}
            isImage={isImage}
            isText={isText}
            documentText={documentText}
          />
          {activeProcessing && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-zinc-950/95 dark:bg-black/95">
              <AiLoader />
              <span className="text-[10px] font-mono text-zinc-300">
                {isApproving ? 'Generating dates & saving...' : 'Extracting invoice details...'}
              </span>
            </div>
          )}
        </div>
      </div>
    );
  };

  const auditStageLabel = (stage: AuditStage) => {
    switch (stage) {
      case 'uploading': return 'Upload received · reading file';
      case 'parsing': return 'Parsing invoice fields';
      case 'parsed': return 'Invoice parsed';
      case 'updating': return 'Adding invoice & generating dates';
      case 'updated': return 'Invoice added & updated';
    }
  };

  const renderAuditActivity = () => {
    if (!auditActivity) return null;
    const isComplete = auditActivity.stage === 'parsed' || auditActivity.stage === 'updated';

    return (
      <div className="intake-audit-activity" role="status" aria-live="polite">
        <span className={`intake-audit-dot ${isComplete ? 'is-complete' : ''}`} />
        <div className="min-w-0">
          <div className="intake-audit-title">
            AUDIT · {auditActivity.invoiceLabel}
          </div>
          <div className="intake-audit-detail">
            {auditActivity.fileName} · {auditStageLabel(auditActivity.stage)}
          </div>
        </div>
      </div>
    );
  };

  const renderRiskAssessment = (compact = false) => {
    if (!scannedResult) return null;

    return (
      <div className={`${compact
        ? 'mt-2 rounded-lg border-purple-500/25 bg-purple-500/[0.06]'
        : 'rounded-xl border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-white/[0.025]'} border p-3 space-y-2`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="intake-field-label">Bucket</span>
            <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase border ${
              scannedResult.bucket === 'early'
                ? 'text-zinc-700 dark:text-zinc-300 bg-zinc-100 dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700'
                : scannedResult.bucket === '15+'
                ? 'text-amber-700 dark:text-amber-400 bg-amber-500/10 border-amber-500/20'
                : scannedResult.bucket === '30+'
                ? 'text-rose-600 dark:text-rose-400 bg-rose-500/10 border-rose-500/20'
                : 'text-rose-700 dark:text-rose-300 bg-rose-600/20 border-rose-600/30'
            }`}>
              {scannedResult.bucket} ({scannedResult.daysOverdue > 0
                ? `${scannedResult.daysOverdue}d overdue`
                : scannedResult.daysUntilDue > 0
                  ? `due in ${scannedResult.daysUntilDue}d`
                  : scannedResult.dueDate
                    ? 'due today'
                    : 'no due date'})
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-zinc-400" />
            <span className="intake-field-label">Risk Score</span>
            <span className={`px-2 py-0.5 rounded font-mono text-[10px] font-bold border ${
              scannedResult.riskTier === 'reliable'
                ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/25'
                : scannedResult.riskTier === 'watch'
                  ? 'text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/25'
                  : 'text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/25'
            }`}>
              {scannedResult.riskScore}/100 · {scannedResult.riskTier === 'reliable' ? 'Reliable' : scannedResult.riskTier === 'watch' ? 'Watch' : 'High Risk'}
            </span>
          </div>
        </div>

        <p className="text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-300">
          {scannedResult.riskReason}
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-zinc-200/70 dark:border-white/[0.06]">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-purple-700 dark:text-purple-300">
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span>
              Recommended based on risk score: <strong className="uppercase font-mono">{SEQUENCE_PRESET_SHORT_LABELS[scannedResult.recommendedSequence]}</strong>
            </span>
          </div>
          {scannedResult.selectedSequenceType !== scannedResult.recommendedSequence && (
            <button
              type="button"
              onClick={() => selectPreviewPreset(scannedResult.recommendedSequence)}
              className="px-2 py-1 rounded-md text-[10px] font-bold bg-purple-600 text-white hover:bg-purple-500 transition-colors cursor-pointer"
            >
              {caps.types[scannedResult.recommendedSequence]
                ? `Apply ${SEQUENCE_PRESET_SHORT_LABELS[scannedResult.recommendedSequence]}`
                : `Unlock ${SEQUENCE_PRESET_SHORT_LABELS[scannedResult.recommendedSequence]}`}
            </button>
          )}
        </div>
      </div>
    );
  };

  const mainContent = (
    <div className={`intake-shell h-[calc(100vh-70px)] min-h-0 flex flex-col ${activeTab === 'smart_upload' ? 'overflow-hidden' : 'overflow-y-auto'}`}>
      {/* Unified compact toolbar: title + quota + mode switcher */}
      <div className="intake-toolbar">
        <div className="intake-toolbar-title">
          <span className="intake-title-icon"><FileText className="w-4 h-4" /></span>
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-zinc-900 dark:text-white tracking-tight leading-none">Invoice Intake</h2>
            <p className="text-[10px] text-zinc-500 dark:text-zinc-400 mt-1 font-mono uppercase tracking-wider">Extract · Verify · Approve</p>
          </div>
        </div>

        {quota && (
          <div
            className={`intake-quota ${
              quota.isInvoiceLimitReached
                ? 'is-danger'
                : quota.invoicePercent > 80
                ? 'is-warning'
                : ''
            }`}
          >
            {quota.isInvoiceLimitReached ? (
              <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
            ) : (
              <FileText className="w-3.5 h-3.5 text-purple-500 shrink-0" />
            )}
            <span className="font-semibold text-zinc-700 dark:text-zinc-200">Quota</span>
            <span className="font-mono tabular-nums font-bold text-zinc-900 dark:text-white">
              {quota.invoicesUsed}/{quota.isCustom ? 'âˆž' : quota.invoiceLimit}
            </span>
            <span className="text-zinc-500 dark:text-zinc-400 hidden xl:inline">
              {quota.isCustom
                ? 'Unlimited'
                : quota.isInvoiceLimitReached
                ? 'Limit reached'
                : `${quota.invoicePercent}% · ${quota.invoicesRemaining} left`}
            </span>

            {quota.isInvoiceLimitReached && onUpgradePrompt && (
              <button
                type="button"
                onClick={() => onUpgradePrompt(planTier === 'free' ? 'basic' : 'growth')}
                className="ml-1 px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white font-bold transition-colors cursor-pointer shadow-xs"
              >
                Upgrade
              </button>
            )}
          </div>
        )}

        {/* Mode switcher — handlers and labels preserved */}
        <div className="intake-mode-switch">
          <button
            onClick={() => setActiveTab('smart_upload')}
            className={`intake-mode-btn ${
              activeTab === 'smart_upload' ? 'is-active' : ''
            }`}
          >
            Smart Invoice Intake
          </button>
          <button
            onClick={() => setActiveTab('manual_form')}
            className={`intake-mode-btn ${
              activeTab === 'manual_form' ? 'is-active' : ''
            }`}
          >
            Manual
          </button>
        </div>
      </div>

      {activeTab === 'smart_upload' &&
        uploadError &&
        !(scannedResult?.isDuplicate && Boolean(scannedResult?.invoiceNumber?.trim())) && (
        <div className="intake-inline-error">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{uploadError}</span>
        </div>
      )}

      {/* TAB 1: SMART AI UPLOAD & OCR */}
      {activeTab === 'smart_upload' && (
        <div
          className={`intake-workspace ${showSchedulePanel ? 'has-schedule' : ''} ${
            showSchedulePanel && !schedulePanelOpen ? 'schedule-collapsed' : ''
          }`}
        >
          {/* Hidden real file input (kept mounted in both upload and review modes) */}
          <input
            type="file"
            ref={fileInputRef}
            multiple
            accept=".pdf,.png,.jpg,.jpeg,.webp,.csv,.txt"
            onChange={(e) => {
              if (e.target.files) handleFilesPicked(e.target.files);
            }}
            className="hidden"
          />
          {isScanning || batch.length > 0 ? (
            <div className="intake-workspace-pane document-pane">{renderUploadedDocument(isActiveItemProcessing)}</div>
          ) : (
          <div className="intake-workspace-pane form-pane">
            {aiLocked ? (
              <div className="flex h-full items-center justify-center p-3 sm:p-5">
                <div className="intake-panel relative w-full max-w-[420px] overflow-hidden px-6 py-7 text-center sm:px-8">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -top-24 left-1/2 h-48 w-48 -translate-x-1/2 rounded-full bg-purple-500/20 blur-3xl dark:bg-purple-500/25"
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -bottom-24 -right-16 h-44 w-44 rounded-full bg-indigo-500/15 blur-3xl dark:bg-indigo-500/20"
                  />

                  <div className="relative">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-purple-200/70 bg-purple-50/80 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-purple-700 dark:border-purple-500/30 dark:bg-purple-500/10 dark:text-purple-300">
                      <Lock className="h-3 w-3" />
                      {aiNeedsReconnect ? 'AI reconnect required' : 'AI setup required'}
                    </span>

                    <div className="relative mx-auto mt-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-purple-600 via-indigo-600 to-purple-600 text-white shadow-lg shadow-purple-600/30">
                      <Sparkles className="h-6 w-6" />
                      <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border-2 border-white bg-amber-400 text-zinc-900 shadow-sm dark:border-[#0B0C14]">
                        <Lock className="h-2.5 w-2.5" />
                      </span>
                    </div>

                    <h3 className="mt-4 text-lg font-extrabold tracking-tight text-zinc-900 dark:text-white">
                      {aiNeedsReconnect ? 'Reconnect your AI key' : 'Unlock smart invoice intake'}
                    </h3>
                    <p className="mx-auto mt-1.5 max-w-[300px] text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                      {aiNeedsReconnect
                        ? 'Your saved key can no longer be decrypted. Re-enter your API key in Configure Channels to restore invoice extraction.'
                        : 'Connect your own AI provider once. Every upload then runs on your account with your key.'}
                    </p>

                    <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
                      {['OpenAI', 'Anthropic', 'Google Gemini'].map((provider) => (
                        <span
                          key={provider}
                          className="rounded-full border border-zinc-200/80 bg-white/70 px-2 py-0.5 text-[10px] font-semibold text-zinc-600 dark:border-zinc-700/70 dark:bg-zinc-900/60 dark:text-zinc-300"
                        >
                          {provider}
                        </span>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => requestAiSetup()}
                      className="mt-5 inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 px-4 py-2.5 text-xs font-bold text-white shadow-lg shadow-purple-600/25 transition-all hover:opacity-95 hover:shadow-purple-600/35"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      {aiNeedsReconnect ? 'Reconnect AI' : 'Configure AI'}
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>

                    <p className="mt-3 flex items-center justify-center gap-1.5 text-[10px] text-zinc-400 dark:text-zinc-500">
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                      Encrypted with AES-256 · only used for this account
                    </p>
                  </div>
                </div>
              </div>
            ) : (
            <div className="intake-panel intake-form-card p-4">
              <div>
                <h3 className="text-sm font-bold text-zinc-900 dark:text-white">Smart Invoice Intake</h3>
              </div>

              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Drop one invoice or many at once. Each file gets its own review card; missing contacts are highlighted before approval.
              </p>

              <form onSubmit={handleProcessUpload} className="space-y-3.5">
                {/* Upload one or many invoice files */}
                <div>
                  <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                    Invoice Documents (PDF, Image, CSV, TXT) <span className="text-purple-600 dark:text-purple-400 font-bold">*</span>
                  </label>

                  {/* Dropzone / Selected File Card */}
                  {!selectedFile ? (
                    <div
                      onClick={() => fileInputRef.current?.click()}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setIsDragOver(true);
                      }}
                      onDragLeave={(e) => {
                        e.preventDefault();
                        setIsDragOver(false);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        setIsDragOver(false);
                        if (e.dataTransfer.files?.length) handleFilesPicked(e.dataTransfer.files);
                      }}
                      className={`intake-dropzone border-2 border-dashed rounded-xl p-4 transition-all text-center cursor-pointer group select-none ${
                        isDragOver
                          ? 'border-purple-500 bg-purple-50/20 dark:bg-purple-950/20 scale-[1.01]'
                          : 'border-zinc-300 dark:border-zinc-700 hover:border-purple-500/60 dark:hover:border-purple-400/60 bg-zinc-50/70 dark:bg-[#0D0E16]'
                      }`}
                    >
                      <div className="w-10 h-10 rounded-xl bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800/40 text-purple-600 dark:text-purple-400 flex items-center justify-center mx-auto mb-2 group-hover:scale-105 transition-transform">
                        <Upload className="w-5 h-5" />
                      </div>
                      <div className="text-xs font-semibold text-zinc-900 dark:text-white">
                        Drop invoice files or <span className="underline font-bold text-purple-600 dark:text-purple-400">browse files</span>
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">
                        Select one or many files · PDF, PNG, JPG, JPEG, WEBP, CSV and TXT · Large files are compressed in your browser
                      </div>
                    </div>
                  ) : (
                    <div className="p-3.5 rounded-xl border border-purple-500/30 bg-purple-50/20 dark:bg-purple-950/20 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-lg bg-purple-600 text-white flex items-center justify-center shrink-0">
                          <Files className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-zinc-900 dark:text-white truncate">
                            {batch.length === 1 ? uploadedFileName : `${batch.length} invoices selected`}
                          </div>
                          <div className="text-[10px] text-zinc-500 dark:text-zinc-400 font-mono">
                            {batch.length === 1 ? uploadedFileSize : batchSizeLabel} • Ready for extraction
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="p-1 rounded-md text-zinc-400 hover:text-purple-600 dark:hover:text-purple-300 hover:bg-zinc-200 dark:hover:bg-zinc-800 transition-colors"
                          title="Add more files"
                        >
                          <Plus className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={resetUploadState}
                          className="p-1 rounded-md text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 hover:bg-zinc-200 dark:hover:bg-zinc-800 transition-colors"
                          title="Remove all files"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={isScanning || batch.length === 0 || aiLocked}
                  className="w-full py-2.5 rounded-xl font-bold text-xs text-white bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 shadow-md shadow-purple-600/30 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isScanning ? (
                    <span>Extracting invoice details...</span>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>
                        {batch.length > 1
                          ? `Extract ${batch.length} Invoices & Review`
                          : 'Extract & Review Invoice'}
                      </span>
                    </>
                  )}
                </button>
              </form>
            </div>
            )}
          </div>
          )}

          {/* AI Extraction Output */}
          <div className="intake-workspace-pane output-pane">
            <div className="intake-panel output-panel flex flex-col h-full min-h-0">
              <div className="flex-1 min-h-0 overflow-y-auto px-3.5 pb-3.5 flex flex-col">
                <div className="intake-output-sticky">
                  <div className="intake-output-header">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-white">
                      <Sparkles className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
                      <span>Extraction Output</span>
                    </div>
                    {isScanning && readyCount > 0 ? (
                      <span className="intake-output-badge">
                        {readyCount}/{batch.length} ready · extracting {pendingCount}
                      </span>
                    ) : auditActivity ? (
                      renderAuditActivity()
                    ) : showComparison ? (
                      <span className="intake-output-badge">Editable</span>
                    ) : null}
                  </div>

                  {showComparison && scannedResult?.isDuplicate && Boolean(scannedResult.invoiceNumber?.trim()) && (
                    <div className="duplicate-alert" role="alert">
                      <span className="duplicate-alert-pulse" />
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <div className="duplicate-alert-content">
                        <div className="duplicate-alert-title">
                          {scannedResult.gstin?.trim()
                            ? 'Duplicate Invoice Detected — Fix Invoice # or GSTIN, or approve to review in Approvals'
                            : 'Duplicate Invoice # Detected — Update Invoice #, or approve to review in Approvals'}
                        </div>
                        {uploadError && <div className="duplicate-detail">{uploadError}</div>}
                      </div>
                      <div className="duplicate-alert-actions">
                        <button
                          type="button"
                          onClick={() => invoiceFieldRef.current?.focus()}
                          className="duplicate-alert-btn"
                        >
                          Fix Invoice #
                        </button>
                        {scannedResult.gstin?.trim() && (
                          <button
                            type="button"
                            onClick={() => gstinFieldRef.current?.focus()}
                            className="duplicate-alert-btn"
                          >
                            Fix GSTIN
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {isActiveItemProcessing && (
                  <div className="flex-1 flex flex-col items-center justify-center py-10" role="status" aria-live="polite">
                    <div className="text-[11px] text-zinc-600 dark:text-zinc-300 font-mono">
                      {isApproving ? 'Adding invoice & generating dates...' : 'Extracting invoice details...'}
                    </div>
                  </div>
                )}

                {!isActiveItemProcessing && !scannedResult && activeItem?.status === 'error' && (
                  <div className="flex-1 flex flex-col items-center justify-center text-center space-y-3 py-8 px-4">
                    <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-600 dark:text-rose-400 flex items-center justify-center">
                      <AlertCircle className="w-5 h-5" />
                    </div>
                    <div className="space-y-1 max-w-sm">
                      <div className="text-xs font-bold text-zinc-900 dark:text-white">
                        Upload or extraction failed
                      </div>
                      <div className="rounded-lg border border-rose-200 dark:border-rose-500/30 bg-rose-50/80 dark:bg-rose-500/10 px-3 py-2 text-[11px] font-medium text-rose-800 dark:text-rose-200 leading-relaxed break-words">
                        {activeItem.error || 'Unknown error while reading or extracting this file.'}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={resetUploadState}
                        disabled={isScanning}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-zinc-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Back to upload</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleProcessUpload()}
                        disabled={isScanning}
                        className="px-3 py-1.5 rounded-lg text-[11px] font-semibold text-purple-700 dark:text-purple-300 border border-purple-500/30 bg-purple-500/[0.06] hover:bg-purple-500/[0.12] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        Retry extraction
                      </button>
                      {batch.length > 1 && activeItem && (
                        <button
                          type="button"
                          onClick={() => removeBatchItem(activeItem.id)}
                          disabled={isScanning}
                          className="px-3 py-1.5 rounded-lg text-[11px] font-semibold text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30 bg-rose-50/60 dark:bg-rose-500/10 hover:bg-rose-100 dark:hover:bg-rose-500/20 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          Remove file
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {!isActiveItemProcessing && !scannedResult && activeItem?.status !== 'error' && (
                  <div className="flex-1 flex flex-col items-center justify-center text-center text-zinc-500 dark:text-zinc-400 space-y-1 py-10">
                    <FileText className="w-8 h-8 mx-auto text-zinc-400 dark:text-zinc-600" />
                    <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">No invoice scanned</div>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Select an invoice file on the left and click Submit to extract details.</p>
                  </div>
                )}

                {showComparison && scannedResult && (
                  <div className="space-y-3">
                    <div className={`intake-status-strip flex items-center justify-between text-[11px] ${
                      scannedResult.isAiExtracted
                        ? 'bg-emerald-500/10 border-emerald-500/20'
                        : 'bg-zinc-100 dark:bg-zinc-900/60 border-zinc-200 dark:border-zinc-800'
                    }`}>
                      <div className="flex items-center gap-1.5 font-medium">
                        <CheckCircle2 className={`w-3.5 h-3.5 ${
                          scannedResult.isAiExtracted 
                            ? 'text-emerald-600 dark:text-emerald-400' 
                            : 'text-zinc-400'
                        }`} />
                        <span className={
                          scannedResult.isAiExtracted 
                            ? 'text-emerald-700 dark:text-emerald-300' 
                            : 'text-zinc-600 dark:text-zinc-400'
                        }>
                          {scannedResult.isAiExtracted
                            ? 'Invoice Details Ready'
                            : 'Extracted Preview — Not Saved Yet'}
                        </span>
                      </div>
                      <span className="text-[10px] font-mono font-bold text-zinc-500">EDITABLE</span>
                    </div>

                    <p className="intake-hint">
                      Preview only — nothing is saved until approval. Pre-due reminders appear before the due date; the rest follow your saved sequence from the day after.
                    </p>

                    {scannedResult.originalCurrencyCode && scannedResult.originalAmount !== null && scannedResult.originalAmount !== undefined && (
                      <div className="rounded-xl border border-purple-200 dark:border-purple-500/30 bg-purple-50/80 dark:bg-purple-500/10 px-3 py-2 text-[11px] text-purple-800 dark:text-purple-200 flex items-center justify-between gap-2 flex-wrap">
                        <span>
                          Converted from{' '}
                          <strong>
                            {scannedResult.originalCurrency || scannedResult.originalCurrencyCode}
                            {Number(scannedResult.originalAmount).toLocaleString('en-US', { maximumFractionDigits: 2 })} ({scannedResult.originalCurrencyCode})
                          </strong>{' '}
                          â†’{' '}
                          <strong>
                            {scannedResult.currency}
                            {Number(scannedResult.amount ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 })} ({scannedResult.currencyCode})
                          </strong>
                        </span>
                        {scannedResult.fxRate && (
                          <span className="font-mono text-[10px] text-purple-600 dark:text-purple-300">
                            1 {scannedResult.originalCurrencyCode} = {Number(scannedResult.fxRate).toFixed(4)} {scannedResult.currencyCode} ({scannedResult.fxSource === 'live' ? 'live' : 'baseline'})
                          </span>
                        )}
                      </div>
                    )}

                    <div className="intake-field-grid">
                      {renderExtractField({
                        label: 'Invoice #',
                        value: scannedResult.invoiceNumber,
                        placeholder: 'Add invoice number',
                        onChange: (e) =>
                          setScannedResult(
                            refreshDuplicateFlag({
                              ...scannedResult,
                              invoiceNumber: e.target.value.trim() || null,
                            })
                          ),
                        mono: true,
                        missing: !scannedResult.invoiceNumber?.trim(),
                        conflict: Boolean(scannedResult.isDuplicate && scannedResult.invoiceNumber?.trim()),
                        inputRef: invoiceFieldRef,
                      })}
                      {renderExtractField({
                        label: 'GSTIN',
                        value: scannedResult.gstin,
                        placeholder: 'Add buyer GSTIN',
                        onChange: (e) =>
                          setScannedResult(
                            refreshDuplicateFlag({
                              ...scannedResult,
                              gstin: e.target.value.trim() || null,
                            })
                          ),
                        mono: true,
                        conflict: Boolean(scannedResult.isDuplicate && scannedResult.gstin?.trim()),
                        inputRef: gstinFieldRef,
                      })}
                      {renderExtractField({
                        label: 'Company',
                        value: scannedResult.customerCompany,
                        placeholder: 'Add buyer company',
                        onChange: (e) => setScannedResult({ ...scannedResult, customerCompany: e.target.value.trim() || null }),
                      })}
                      {renderExtractField({
                        label: 'Email',
                        value: scannedResult.customerEmail,
                        placeholder: 'Add debtor email',
                        onChange: (e) => setScannedResult({ ...scannedResult, customerEmail: e.target.value.trim() || null }),
                        type: 'email',
                        missing: !scannedResult.customerEmail?.trim(),
                        invalidText: scannedResult.customerEmail?.trim()
                          ? validateEmailFormat(scannedResult.customerEmail).error || null
                          : null,
                        inputRef: emailFieldRef,
                      })}
                      {(() => {
                        const phoneRaw = String(scannedResult.customerPhone || '');
                        const parsedPhone = splitPhoneCountryCode(phoneRaw);
                        const phoneInvalid = scannedResult.customerPhone?.trim()
                          ? validatePhoneNumber(scannedResult.customerPhone).error || null
                          : null;
                        const phoneMissing = !scannedResult.customerPhone?.trim();
                        return (
                          <div className={`intake-field ${phoneMissing ? 'is-empty is-missing' : ''} ${phoneInvalid ? 'is-conflict' : ''}`}>
                            <span className="intake-field-label">
                              Phone
                              {phoneInvalid && <span className="intake-invalid-badge">Invalid</span>}
                              {phoneMissing && <span className="intake-missing-badge">Required</span>}
                            </span>
                            <div className="intake-field-control" style={{ gap: 6 }}>
                              <select
                                aria-label="Country code"
                                value={parsedPhone.dialCode}
                                onChange={(e) => {
                                  const next = composeIntlPhone(e.target.value, parsedPhone.national);
                                  setScannedResult({ ...scannedResult, customerPhone: next || null });
                                }}
                                style={{ width: 110, minWidth: 110, background: 'transparent', border: 0, outline: 'none', fontSize: 11, cursor: 'pointer' }}
                                className="text-zinc-900 dark:text-white"
                              >
                                {PHONE_COUNTRY_CODES.map((c) => (
                                  <option key={`${c.code}-${c.label}`} value={c.code} className="bg-white dark:bg-zinc-900 text-zinc-900 dark:text-white">
                                    {c.label}
                                  </option>
                                ))}
                                {!PHONE_COUNTRY_CODES.some((c) => c.code === parsedPhone.dialCode) && parsedPhone.dialCode && (
                                  <option value={parsedPhone.dialCode} className="bg-white dark:bg-zinc-900 text-zinc-900 dark:text-white">
                                    {parsedPhone.dialCode}
                                  </option>
                                )}
                              </select>
                              <input
                                ref={phoneFieldRef}
                                type="tel"
                                value={parsedPhone.national}
                                placeholder="1234567890"
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  if (raw.trim().startsWith('+')) {
                                    const parsed = splitPhoneCountryCode(raw);
                                    setScannedResult({ ...scannedResult, customerPhone: composeIntlPhone(parsed.dialCode, parsed.national) || null });
                                    return;
                                  }
                                  const national = raw.replace(/[^\d\s-]/g, '');
                                  setScannedResult({ ...scannedResult, customerPhone: composeIntlPhone(parsedPhone.dialCode, national) || null });
                                }}
                              />
                            </div>
                            {phoneInvalid && <span className="intake-field-error">{phoneInvalid}</span>}
                            {!phoneInvalid && phoneRaw.trim() && (
                              <span className="intake-field-error" style={{ color: 'inherit', opacity: 0.7 }}>
                                Saved as {composeIntlPhone(parsedPhone.dialCode, parsedPhone.national)}
                              </span>
                            )}
                          </div>
                        );
                      })()}
                      <div className="intake-field">
                        <span className="intake-field-label">
                          {scannedResult.originalCurrencyCode ? 'Billed Currency' : 'Invoice Currency'}
                        </span>
                        <div className="intake-field-control">
                          <CurrencySelect
                            ariaLabel="Invoice currency"
                            compact
                            showSymbolInOption={false}
                            value={
                              scannedResult.originalCurrencyCode ||
                              scannedResult.currencyCode ||
                              getCurrencyCode(scannedResult.currency, accountCurrency)
                            }
                            selectClassName="w-full h-6 min-w-0 bg-transparent border-0 outline-none text-[11px] font-semibold text-zinc-900 dark:text-white cursor-pointer"
                            inputClassName="intake-iso-input w-full min-w-0 text-zinc-900 dark:text-white focus:outline-none"
                            optionClassName="bg-white dark:bg-zinc-900 text-zinc-900 dark:text-white"
                            onChange={async (code) => {
                              const nextBilledCode = getCurrencyCode(code, accountCurrency);
                              const nextBilledSymbol = getCurrencySymbol(nextBilledCode, nextBilledCode);
                              const rawSource =
                                scannedResult.originalAmount !== null && scannedResult.originalAmount !== undefined
                                  ? Number(scannedResult.originalAmount)
                                  : scannedResult.amount !== null && scannedResult.amount !== undefined
                                    ? Number(scannedResult.amount)
                                    : null;

                              if (nextBilledCode === accountCurrency) {
                                setScannedResult((prev) => ({
                                  ...prev,
                                  currency: accountCurrencySymbol,
                                  currencyCode: accountCurrency,
                                  amount:
                                    prev.originalAmount !== null && prev.originalAmount !== undefined
                                      ? Number(prev.originalAmount)
                                      : prev.amount,
                                  originalCurrency: null,
                                  originalCurrencyCode: null,
                                  originalAmount: null,
                                  fxRate: null,
                                  fxSource: null,
                                }));
                                return;
                              }

                              setScannedResult((prev) => ({
                                ...prev,
                                originalCurrency: nextBilledSymbol,
                                originalCurrencyCode: nextBilledCode,
                                originalAmount:
                                  prev.originalAmount !== null && prev.originalAmount !== undefined
                                    ? Number(prev.originalAmount)
                                    : prev.amount,
                              }));

                              if (rawSource === null || !Number.isFinite(rawSource)) return;

                              try {
                                const snapshot = await fetchLiveExchangeRates();
                                const conv = convertCurrencyAmount(rawSource, nextBilledCode, accountCurrency, snapshot.rates);
                                if (conv.converted) {
                                  setScannedResult((prev) => {
                                    const activeBilled = prev.originalCurrencyCode || prev.currencyCode;
                                    if (activeBilled !== nextBilledCode) return prev;
                                    return {
                                      ...prev,
                                      currency: accountCurrencySymbol,
                                      currencyCode: accountCurrency,
                                      amount: conv.amount,
                                      originalCurrency: nextBilledSymbol,
                                      originalCurrencyCode: nextBilledCode,
                                      originalAmount: rawSource,
                                      fxRate: conv.rate,
                                      fxSource: snapshot.source,
                                    };
                                  });
                                }
                              } catch (err) {
                                console.warn('Preview FX conversion unavailable:', err);
                              }
                            }}
                          />
                        </div>
                      </div>
                      {renderExtractField({
                        label: scannedResult.originalCurrencyCode ? `Amount (${accountCurrency})` : 'Amount',
                        value: scannedResult.amount,
                        placeholder: 'Add payable amount',
                        onChange: (e) => setScannedResult({ ...scannedResult, amount: e.target.value ? Number(e.target.value) : null }),
                        type: 'number',
                        mono: true,
                        prefix: getCurrencySymbol(scannedResult.currency, '₹'),
                      })}
                      <div
                        ref={dueDatePickerRef}
                        className={`intake-field is-mono is-date ${!scannedResult.dueDate ? 'is-empty' : ''} ${dueDatePickerOpen ? 'is-open' : ''}`}
                      >
                        <span className="intake-field-label">Due Date</span>
                        <button
                          ref={dueDateTriggerRef}
                          type="button"
                          className="intake-date-trigger"
                          onClick={openDueDatePicker}
                          aria-haspopup="dialog"
                          aria-expanded={dueDatePickerOpen}
                        >
                          <Calendar className="w-3.5 h-3.5" />
                          <span>{formatDueDate(scannedResult.dueDate)}</span>
                        </button>
                        {scannedResult.dueDateSource === 'payment_terms' && scannedResult.dueDate && (
                          <span className="intake-due-hint">
                            Calculated from {scannedResult.paymentTerms || `${scannedResult.paymentTermsDays ?? 0} days`}
                          </span>
                        )}

                        {dueDatePickerOpen && typeof document !== 'undefined' && createPortal(
                          <div
                            ref={dueDateCalendarRef}
                            className="intake-calendar"
                            role="dialog"
                            aria-label="Choose due date"
                            style={{ top: dueDatePos.top, left: dueDatePos.left }}
                          >
                            <div className="intake-calendar-header">
                              <button
                                type="button"
                                className="intake-calendar-nav"
                                aria-label="Previous month"
                                onClick={() => setDueDateMonth(new Date(calendarYear, calendarMonthIndex - 1, 1))}
                              >
                                <ChevronLeft className="w-3.5 h-3.5" />
                              </button>
                              <span className="intake-calendar-title">
                                {new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(dueDateMonth)}
                              </span>
                              <button
                                type="button"
                                className="intake-calendar-nav"
                                aria-label="Next month"
                                onClick={() => setDueDateMonth(new Date(calendarYear, calendarMonthIndex + 1, 1))}
                              >
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            <div className="intake-calendar-grid">
                              {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((label, index) => (
                                <span key={`${label}-${index}`} className="intake-calendar-weekday">{label}</span>
                              ))}
                              {calendarCells.map((day, index) => {
                                if (!day) {
                                  return <span key={`blank-${index}`} className="intake-calendar-day is-blank" />;
                                }
                                const iso = `${calendarYear}-${String(calendarMonthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                                const selected = scannedResult.dueDate === iso;
                                return (
                                  <button
                                    type="button"
                                    key={iso}
                                    className={`intake-calendar-day ${selected ? 'is-selected' : ''} ${iso === todayIso ? 'is-today' : ''}`}
                                    onClick={() => {
                                      setScannedResult({
                                        ...scannedResult,
                                        dueDate: iso,
                                        dueDateSource: 'due_date',
                                        startFromToday: undefined,
                                      });
                                      setDueDatePickerOpen(false);
                                    }}
                                  >
                                    {day}
                                  </button>
                                );
                              })}
                            </div>

                            <div className="intake-calendar-footer">
                              <button
                                type="button"
                                className="intake-calendar-action"
                                onClick={() => {
                                  setScannedResult({
                                    ...scannedResult,
                                    dueDate: todayIso,
                                    startFromToday: undefined,
                                  });
                                  setDueDatePickerOpen(false);
                                }}
                              >
                                Today
                              </button>
                              <button
                                type="button"
                                className="intake-calendar-action is-clear"
                                onClick={() => {
                                  setScannedResult({
                                    ...scannedResult,
                                    dueDate: null,
                                    startFromToday: undefined,
                                  });
                                  setDueDatePickerOpen(false);
                                }}
                              >
                                Clear
                              </button>
                            </div>
                          </div>,
                          document.body
                        )}
                      </div>
                      {scannedResult.summary && (
                        <div className="intake-summary">
                          <span className="intake-field-label">Summary</span>
                          <span className="text-[11px] text-zinc-700 dark:text-zinc-300 leading-relaxed">{scannedResult.summary}</span>
                        </div>
                      )}

                      <div className="col-span-full space-y-2.5 pt-2 border-t border-zinc-200/80 dark:border-white/[0.08]">
                        {/* Bucket + Risk Score Assessment */}
                        <div className="rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-white/[0.025] p-3 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="intake-field-label">Bucket</span>
                              <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase border ${
                                scannedResult.bucket === 'early'
                                  ? 'text-zinc-700 dark:text-zinc-300 bg-zinc-100 dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700'
                                  : scannedResult.bucket === '15+'
                                  ? 'text-amber-700 dark:text-amber-400 bg-amber-500/10 border-amber-500/20'
                                  : scannedResult.bucket === '30+'
                                  ? 'text-rose-600 dark:text-rose-400 bg-rose-500/10 border-rose-500/20'
                                  : 'text-rose-700 dark:text-rose-300 bg-rose-600/20 border-rose-600/30'
                              }`}>
                                {scannedResult.bucket} ({scannedResult.daysOverdue > 0
                                  ? `${scannedResult.daysOverdue}d overdue`
                                  : scannedResult.daysUntilDue > 0
                                    ? `due in ${scannedResult.daysUntilDue}d`
                                    : scannedResult.dueDate
                                      ? 'due today'
                                      : 'no due date'})
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5">
                              <Activity className="w-3.5 h-3.5 text-zinc-400" />
                              <span className="intake-field-label">Risk Score</span>
                              <span className={`px-2 py-0.5 rounded font-mono text-[10px] font-bold border ${
                                scannedResult.riskTier === 'reliable'
                                  ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/25'
                                  : scannedResult.riskTier === 'watch'
                                    ? 'text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/25'
                                    : 'text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/25'
                              }`}>
                                {scannedResult.riskScore}/100 · {scannedResult.riskTier === 'reliable' ? 'Reliable' : scannedResult.riskTier === 'watch' ? 'Watch' : 'High Risk'}
                              </span>
                            </div>
                          </div>

                          <p className="text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                            {scannedResult.riskReason}
                          </p>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-zinc-200/70 dark:border-white/[0.06]">
                            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-purple-700 dark:text-purple-300">
                              <Sparkles className="w-3.5 h-3.5 shrink-0" />
                              <span>
                                Recommended based on risk score: <strong className="uppercase font-mono">{SEQUENCE_PRESET_SHORT_LABELS[scannedResult.recommendedSequence]}</strong>
                              </span>
                            </div>
                            {scannedResult.selectedSequenceType !== scannedResult.recommendedSequence && (
                              <button
                                type="button"
                                onClick={() => selectPreviewPreset(scannedResult.recommendedSequence)}
                                className="px-2 py-1 rounded-md text-[10px] font-bold bg-purple-600 text-white hover:bg-purple-500 transition-colors cursor-pointer"
                              >
                                {caps.types[scannedResult.recommendedSequence]
                                  ? `Apply ${SEQUENCE_PRESET_SHORT_LABELS[scannedResult.recommendedSequence]}`
                                  : `Unlock ${SEQUENCE_PRESET_SHORT_LABELS[scannedResult.recommendedSequence]}`}
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Recovery Sequence Selector: Light, Moderate, Extreme, Custom (Finalized) */}
                        <div className="rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-white/[0.025] p-3 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <span className="intake-field-label">Recovery Sequence</span>
                              <p className="text-[10px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                                Choose Light, Moderate, Extreme, or your finalized sequence — customize steps for this upload anytime.
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={toggleUploadCustomizer}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold border transition-colors cursor-pointer ${
                                scannedResult.isCustomizingSequence
                                  ? 'border-purple-500 bg-purple-600 text-white'
                                  : 'border-purple-500/30 bg-purple-500/10 text-purple-700 dark:text-purple-300 hover:bg-purple-500/20'
                              }`}
                            >
                              <Sliders className="w-3 h-3" />
                              <span>{scannedResult.isCustomizingSequence ? 'Hide Customizer' : 'Customize Steps'}</span>
                            </button>
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            {SEQUENCE_PRESETS.map((preset) => {
                              const allowed = caps.types[preset.id];
                              const active = scannedResult.selectedSequenceType === preset.id;
                              const isRecommended = scannedResult.recommendedSequence === preset.id;
                              const isFinalized = scannedResult.finalizedSequenceType === preset.id;
                              const Icon = preset.icon;
                              const presetCount = limitChannelCounts(filterStepsForCaps(preset.steps, caps)).length;

                              return (
                                <button
                                  key={preset.id}
                                  type="button"
                                  onClick={() => selectPreviewPreset(preset.id)}
                                  className={`relative flex flex-col gap-1 rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
                                    active
                                      ? 'border-purple-500 bg-purple-500/10 ring-1 ring-purple-500/30'
                                      : 'border-zinc-200 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/50 hover:border-purple-400/50'
                                  } ${!allowed ? 'opacity-65' : ''}`}
                                >
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-zinc-900 dark:text-white">
                                      <Icon className="w-3.5 h-3.5 text-purple-600 dark:text-purple-300" />
                                      <span>{preset.shortLabel}</span>
                                    </span>
                                    {active ? (
                                      <span className="flex h-4 w-4 items-center justify-center rounded-full bg-purple-600 text-white">
                                        <Check className="w-2.5 h-2.5" />
                                      </span>
                                    ) : !allowed ? (
                                      <Lock className="w-3.5 h-3.5 text-zinc-400" />
                                    ) : null}
                                  </div>

                                  <div className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                                    {presetCount} touches · 30d
                                  </div>

                                  <div className="flex flex-wrap gap-1 mt-0.5">
                                    {isRecommended && (
                                      <span className="px-1.5 py-0.5 rounded text-[8px] font-bold uppercase tracking-wider bg-purple-600/15 text-purple-700 dark:text-purple-300 border border-purple-500/25">
                                        Recommended
                                      </span>
                                    )}
                                    {isFinalized && (
                                      <span className="px-1.5 py-0.5 rounded text-[8px] font-bold uppercase tracking-wider bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                                        Finalized
                                      </span>
                                    )}
                                    {!allowed && (
                                      <span className="px-1.5 py-0.5 rounded text-[8px] font-bold tracking-wider bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                        {formatPlanName(preset.requiredTier)}+
                                      </span>
                                    )}
                                  </div>
                                </button>
                              );
                            })}

                            {/* 4th Card: Finalized / Custom */}
                            {(() => {
                              const isCustomSelected = scannedResult.selectedSequenceType === 'custom';
                              const hasFinalizedCustom = scannedResult.finalizedSequenceType === 'custom' && scannedResult.finalizedSequence.length > 0;
                              const customAllowed = caps.custom || hasFinalizedCustom;
                              const activeCount = isCustomSelected
                                ? previewSequence.length
                                : hasFinalizedCustom
                                  ? scannedResult.finalizedSequence.length
                                  : scannedResult.customSteps.length;

                              return (
                                <button
                                  type="button"
                                  onClick={selectPreviewCustom}
                                  className={`relative flex flex-col gap-1 rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
                                    isCustomSelected
                                      ? 'border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500/30'
                                      : 'border-zinc-200 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/50 hover:border-emerald-400/50'
                                  } ${!customAllowed ? 'opacity-65' : ''}`}
                                >
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-zinc-900 dark:text-white">
                                      <Sliders className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                      <span>{hasFinalizedCustom ? 'Custom (Finalized)' : 'Custom'}</span>
                                    </span>
                                    {isCustomSelected ? (
                                      <span className="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-600 text-white">
                                        <Check className="w-2.5 h-2.5" />
                                      </span>
                                    ) : !customAllowed ? (
                                      <Lock className="w-3.5 h-3.5 text-zinc-400" />
                                    ) : null}
                                  </div>

                                  <div className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                                    {activeCount} touches · {scannedResult.isSequenceCustomized ? 'Modified' : hasFinalizedCustom ? 'Saved in Studio' : 'Edit steps'}
                                  </div>

                                  <div className="flex flex-wrap gap-1 mt-0.5">
                                    {hasFinalizedCustom && (
                                      <span className="px-1.5 py-0.5 rounded text-[8px] font-bold uppercase tracking-wider bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                                        Finalized
                                      </span>
                                    )}
                                    {scannedResult.isSequenceCustomized && (
                                      <span className="px-1.5 py-0.5 rounded text-[8px] font-bold uppercase tracking-wider bg-purple-600/15 text-purple-700 dark:text-purple-300 border border-purple-500/25">
                                        Customized
                                      </span>
                                    )}
                                    {!caps.custom && (
                                      <span className="px-1.5 py-0.5 rounded text-[8px] font-bold tracking-wider bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                        Growth+
                                      </span>
                                    )}
                                  </div>
                                </button>
                              );
                            })()}
                          </div>

                          {quota && (quota.isVoiceLimitReached || quota.isPreDueVoiceLimitReached) && (
                            <div className="mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[10px] text-amber-800 dark:text-amber-200">
                              {quota.isVoiceLimitReached
                                ? `Monthly AI call limit reached (${quota.voiceCallsUsed}/${quota.isCustom ? `${quota.voiceCallsLimit}+` : quota.voiceCallsLimit}). Voice call steps are hidden/paused; Email & WhatsApp stay active.`
                                : `Pre-due AI call cap (25%: ${quota.preDueVoiceCallsUsed}/${quota.preDueVoiceCallsLimit}) reached. Pre-due reminders will use Email/WhatsApp.`}
                            </div>
                          )}

                          {/* Inline Per-Upload Step Customizer */}
                          {scannedResult.isCustomizingSequence && caps.custom && (() => {
                            const preDueSteps = buildPreDueTemplateSteps(scannedResult.preDueWeeks, caps, planTier, allowPreDueVoice);
                            const stepCounts = countSteps([...preDueSteps, ...scannedResult.customSteps]);

                            return (
                              <div className="mt-2 rounded-xl border border-purple-500/25 bg-white/90 dark:bg-zinc-900/70 p-2.5 space-y-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-700 dark:text-zinc-200">
                                    Customize for this invoice ({totalCount(stepCounts)} steps)
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    {(scannedResult.isSequenceCustomized || scannedResult.finalizedSequence.length > 0) && (
                                      <button
                                        type="button"
                                        onClick={resetPreviewSequenceToFinalized}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-semibold text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                                      >
                                        <RotateCcw className="w-3 h-3" />
                                        <span>Reset</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={addPreviewCustomStep}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-bold text-white bg-purple-600 hover:bg-purple-500 cursor-pointer"
                                    >
                                      <Plus className="w-3 h-3" />
                                      <span>Add step</span>
                                    </button>
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400 mr-1">
                                    Pre-due:
                                  </span>
                                  {PRE_DUE_WEEK_OPTIONS.map((weeks) => (
                                    <button
                                      key={weeks}
                                      type="button"
                                      onClick={() => setPreviewPreDueWeeks(weeks)}
                                      className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border transition-colors cursor-pointer ${
                                        scannedResult.preDueWeeks === weeks
                                          ? 'border-purple-500 bg-purple-600 text-white'
                                          : 'border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-purple-400'
                                      }`}
                                    >
                                      {weeks === 0 ? 'None' : `${weeks}w prior`}
                                    </button>
                                  ))}
                                </div>

                                {scannedResult.customSteps.length > 0 ? (
                                  <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                                    {scannedResult.customSteps.map((step, index) => (
                                      <div
                                        key={step.id}
                                        className="grid grid-cols-[auto_112px_minmax(0,1fr)_auto] items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 p-1.5"
                                      >
                                        <span className="px-1 font-mono text-[10px] font-bold text-zinc-400">
                                          #{index + 1}
                                        </span>
                                        <NumberStepper
                                          value={step.day}
                                          min={1}
                                          max={caps.maxDays}
                                          onChange={(day) => updatePreviewCustomStep(step.id, { day })}
                                          label={`Day for step ${index + 1}`}
                                          compact
                                        />
                                        <ChannelSelect
                                          value={step.channel}
                                          options={CHANNEL_META.filter((meta) => caps.channels[meta.id]).map((meta) => meta.id)}
                                          counts={stepCounts}
                                          onChange={(channel) => updatePreviewCustomStep(step.id, { channel })}
                                          label={`Channel for step ${index + 1}`}
                                        />
                                        <button
                                          type="button"
                                          onClick={() => removePreviewCustomStep(step.id)}
                                          aria-label={`Remove step ${index + 1}`}
                                          className="flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 hover:bg-rose-500/10 hover:text-rose-500 cursor-pointer"
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <p className="text-[10px] text-center text-zinc-500 dark:text-zinc-400 py-2">
                                    No post-due steps yet — click &ldquo;Add step&rdquo; above.
                                  </p>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      </div>

                    </div>
                  </div>
                )}
              </div>

              {showComparison && scannedResult && (
                <div className="intake-approval-footer shrink-0">
                  <button
                    onClick={handleApproveScanned}
                    disabled={isApproving || !scannedResult.draftToken}
                    className="w-full py-2.5 rounded-lg font-semibold text-xs text-white bg-zinc-900 dark:bg-white dark:text-zinc-900 hover:opacity-90 transition-opacity flex items-center justify-center gap-1.5 cursor-pointer shadow-sm disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {isApproving ? (
                      <>
                        <div className="w-3.5 h-3.5 border-2 border-zinc-500/30 border-t-zinc-700 dark:border-t-zinc-900 rounded-full animate-spin" />
                        <span>Generating dates & saving...</span>
                      </>
                    ) : (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>
                          {batch.length > 1 ? `Approve & Next (${batch.length} remaining)` : 'Approve'}
                        </span>
                      </>
                    )}
                  </button>
                  {(!scannedResult.invoiceNumber?.trim() ||
                    !scannedResult.customerEmail?.trim() ||
                    !scannedResult.customerPhone?.trim() ||
                    !validateEmailFormat(scannedResult.customerEmail).isValid ||
                    !validatePhoneNumber(scannedResult.customerPhone).isValid) && (
                    <p className="text-[10px] text-amber-600 dark:text-amber-400 text-center">
                      {!scannedResult.invoiceNumber?.trim() ||
                      !scannedResult.customerEmail?.trim() ||
                      !scannedResult.customerPhone?.trim()
                        ? 'Fill the highlighted required fields before approving.'
                        : 'Fix the highlighted email or phone format before approving.'}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {showSchedulePanel && (
            <div className="intake-workspace-pane schedule-pane">
              {schedulePanelOpen ? (
                <div className="intake-panel intake-schedule-panel flex flex-col h-full min-h-0">
                  <div className="intake-schedule-panel-head">
                    <button
                      type="button"
                      className="intake-schedule-toggle"
                      onClick={() => setSchedulePanelOpen(false)}
                      title="Collapse recovery schedule"
                      aria-label="Collapse recovery schedule"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3">
                    <div className="intake-schedule">
                      <div className="intake-schedule-head">
                        <div className="min-w-0">
                          <div className="intake-schedule-title">
                            <Calendar className="w-3.5 h-3.5" />
                            <span>Channel-wise Recovery Schedule</span>
                          </div>
                          <div className="intake-schedule-meta">
                            Due {formatDueDate(scannedResult?.dueDate ?? null)} · First touch{' '}
                            {recoverySchedule?.firstStep
                              ? formatScheduleDate(recoverySchedule.firstStep.scheduled_date)
                              : '—'}{' '}
                            · {recoverySchedule?.steps.length || 0} steps
                          </div>
                        </div>
                        <span className="intake-schedule-source">
                          {scannedResult?.isSequenceCustomized
                            ? 'Custom (this upload)'
                            : scannedResult?.selectedSequenceType === 'custom'
                              ? 'Finalized custom'
                              : `${SEQUENCE_PRESET_SHORT_LABELS[scannedResult?.selectedSequenceType || 'light']}${
                                  scannedResult?.finalizedSequenceType === scannedResult?.selectedSequenceType
                                    ? ' · Finalized'
                                    : ''
                                }`}
                        </span>
                      </div>

                      {scannedResult?.startFromToday === true && dueIsTodayOrPast(scannedResult?.dueDate) ? (
                        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-purple-300/60 bg-purple-50/70 px-2.5 py-1.5 dark:border-purple-500/30 dark:bg-purple-500/10">
                          <span className="text-[10px] font-semibold text-purple-800 dark:text-purple-200">
                            Starting from tomorrow — applies to any sequence
                          </span>
                          <button
                            type="button"
                            onClick={() => setDueDateDecision(false)}
                            className="shrink-0 text-[10px] font-bold text-purple-700 underline hover:opacity-80 dark:text-purple-300 cursor-pointer"
                          >
                            Use due date
                          </button>
                        </div>
                      ) : dueDateNeedsRestart && scannedResult?.startFromToday === undefined ? (
                        <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 dark:border-amber-500/30 dark:bg-amber-500/10">
                          <div className="flex gap-2">
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-300" />
                            <div className="min-w-0">
                              <p className="text-[11px] font-bold text-amber-800 dark:text-amber-200">
                                Due date is today or already past
                              </p>
                              <p className="mt-0.5 text-[10px] leading-relaxed text-amber-700 dark:text-amber-300/80">
                                This sequence would schedule one or more touches in the past.
                                Start from tomorrow to anchor the first remaining touch to tomorrow.
                              </p>
                            </div>
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5 pl-5">
                            <button
                              type="button"
                              onClick={() => setDueDateDecision(true)}
                              className="rounded-md bg-amber-600 px-2 py-1 text-[10px] font-bold text-white transition-opacity hover:opacity-90 cursor-pointer"
                            >
                              Start from tomorrow
                            </button>
                            <button
                              type="button"
                              onClick={() => setDueDateDecision(false)}
                              className="rounded-md border border-amber-300 bg-white px-2 py-1 text-[10px] font-bold text-amber-700 transition-colors hover:bg-amber-100 dark:border-amber-500/30 dark:bg-zinc-900 dark:text-amber-200 cursor-pointer"
                            >
                              Keep original dates
                            </button>
                          </div>
                        </div>
                      ) : dueDateNeedsRestart && scannedResult?.startFromToday === false ? (
                        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-amber-300/60 bg-amber-50/70 px-2.5 py-1.5 dark:border-amber-500/25 dark:bg-amber-500/10">
                          <span className="text-[10px] font-semibold text-amber-800 dark:text-amber-200">
                            Using original due-date schedule
                          </span>
                          <button
                            type="button"
                            onClick={() => setDueDateDecision(true)}
                            className="shrink-0 text-[10px] font-bold text-amber-700 underline hover:opacity-80 dark:text-amber-300 cursor-pointer"
                          >
                            Start from tomorrow
                          </button>
                        </div>
                      ) : null}

                      <div className="mt-2 max-h-none overflow-visible pr-1">
                        <div className="relative">
                          <div className="pointer-events-none absolute bottom-3 left-[13px] top-3 w-px bg-gradient-to-b from-purple-400 via-zinc-300 to-rose-400 dark:from-purple-300 dark:via-zinc-700 dark:to-rose-500" />
                          <div className="space-y-1.5">
                            {recoverySchedule?.steps.map((step, index) => {
                              const ChannelIcon = getChannelIcon(step.channels[0]);
                              const beforeDue = step.day < 0;
                              const showDueMarker =
                                !beforeDue && recoverySchedule.steps[index - 1]?.day < 0;

                              return (
                                <React.Fragment
                                  key={`${step.id || step.day}-${step.scheduled_date}`}
                                >
                                  {showDueMarker && (
                                    <div className="relative flex items-center gap-2 py-1">
                                      <span className="z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 border-amber-400 bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-300">
                                        <Calendar className="w-3.5 h-3.5" />
                                      </span>
                                      <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-300">
                                        Due date
                                      </span>
                                    </div>
                                  )}

                                  <div
                                    className={`relative flex items-center gap-2 rounded-lg border px-1.5 py-1.5 ${
                                      index === 0
                                        ? 'border-purple-500/30 bg-purple-500/[0.06]'
                                        : 'border-zinc-200 bg-white/70 dark:border-zinc-800 dark:bg-zinc-900/50'
                                    }`}
                                  >
                                    <span
                                      title={step.channels.map(getChannelLabel).join(' / ')}
                                      className={`z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 bg-white dark:bg-zinc-900 ${
                                        beforeDue
                                          ? 'border-purple-400 text-purple-600 dark:text-purple-300'
                                          : 'border-zinc-300 text-zinc-600 dark:border-zinc-600 dark:text-zinc-300'
                                      }`}
                                    >
                                      <ChannelIcon className="w-3.5 h-3.5" />
                                    </span>
                                    <span className="min-w-0 flex-1 truncate font-mono text-[10px] font-bold text-zinc-700 dark:text-zinc-200">
                                      {formatRecoveryStepBadge(step.day)}
                                    </span>
                                    <span className="shrink-0 font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                                      {formatScheduleDate(step.scheduled_date)}
                                    </span>
                                    <span className="intake-schedule-step-channel shrink-0 text-[9px] font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                                      {step.channels.map(getChannelLabel).join(' / ')}
                                    </span>
                                  </div>
                                </React.Fragment>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="intake-panel intake-schedule-rail"
                  onClick={() => setSchedulePanelOpen(true)}
                  title="Open recovery schedule"
                  aria-label="Open recovery schedule"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Schedule</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: MANUAL FORM */}
      {activeTab === 'manual_form' && (
        <div className="intake-secondary-panel max-w-3xl mx-auto my-4 p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-zinc-900 dark:text-white">Manual Entry</h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">Ageing bucket and sequence are assigned automatically.</p>
          </div>

          {manualError && (
            <div className="intake-inline-error">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{manualError}</span>
            </div>
          )}

          {Boolean(manualInvoiceNo.trim() && manualDuplicateMatch) && (
            <div className="duplicate-alert" role="alert">
              <span className="duplicate-alert-pulse" />
              <AlertCircle className="w-4 h-4 shrink-0" />
              <div className="duplicate-alert-content">
                <div className="duplicate-alert-title">
                  {manualGstin.trim()
                    ? 'Duplicate Invoice Detected — Fix Invoice # or GSTIN, or add to review in Approvals'
                    : 'Duplicate Invoice # Detected — Update Invoice #, or add to review in Approvals'}
                </div>
                <div className="duplicate-detail">
                  Matches existing invoice {manualDuplicateMatch?.invoiceNumber}
                  {manualDuplicateMatch?.customerCompany ? ` (${manualDuplicateMatch.customerCompany})` : ''}. Adding it will send it to Approvals to keep both or remove one.
                </div>
              </div>
              <div className="duplicate-alert-actions">
                <button
                  type="button"
                  onClick={() => manualInvoiceFieldRef.current?.focus()}
                  className="duplicate-alert-btn"
                >
                  Fix Invoice #
                </button>
                {manualGstin.trim() && (
                  <button
                    type="button"
                    onClick={() => manualGstinFieldRef.current?.focus()}
                    className="duplicate-alert-btn"
                  >
                    Fix GSTIN
                  </button>
                )}
              </div>
            </div>
          )}

          <form noValidate onSubmit={handleEnrollManual} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="flex items-center gap-1.5 text-zinc-700 dark:text-zinc-300 font-mono mb-1">
                  <span>Invoice Number</span>
                  {!manualInvoiceNo.trim() && <span className="intake-missing-badge">Required</span>}
                  {Boolean(manualInvoiceNo.trim() && manualDuplicateMatch) && (
                    <span className="intake-conflict-badge">Duplicate</span>
                  )}
                </label>
                <input
                  ref={manualInvoiceFieldRef}
                  type="text"
                  required
                  placeholder="INV-2024-001"
                  value={manualInvoiceNo}
                  onChange={(e) => {
                    setManualInvoiceNo(e.target.value);
                    if (manualError) setManualError(null);
                  }}
                  className={`w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-900 border text-zinc-900 dark:text-white placeholder-zinc-400 dark:placeholder-zinc-600 focus:outline-none font-mono ${
                    Boolean(manualInvoiceNo.trim() && manualDuplicateMatch)
                      ? 'border-rose-400 dark:border-rose-500/70 focus:border-rose-500'
                      : !manualInvoiceNo.trim()
                        ? 'border-amber-400/80 dark:border-amber-500/60 focus:border-amber-500'
                        : 'border-zinc-200 dark:border-zinc-800 focus:border-zinc-400 dark:focus:border-zinc-600'
                  }`}
                />
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-zinc-700 dark:text-zinc-300 font-mono mb-1">
                  <span>GSTIN</span>
                  {Boolean(manualGstin.trim() && manualDuplicateMatch) && (
                    <span className="intake-conflict-badge">Duplicate</span>
                  )}
                </label>
                <input
                  ref={manualGstinFieldRef}
                  type="text"
                  placeholder="Optional buyer GSTIN"
                  value={manualGstin}
                  onChange={(e) => {
                    setManualGstin(e.target.value);
                  }}
                  className={`w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-900 border text-zinc-900 dark:text-white placeholder-zinc-400 dark:placeholder-zinc-600 focus:outline-none font-mono ${
                    Boolean(manualGstin.trim() && manualDuplicateMatch)
                      ? 'border-rose-400 dark:border-rose-500/70 focus:border-rose-500'
                      : 'border-zinc-200 dark:border-zinc-800 focus:border-zinc-400 dark:focus:border-zinc-600'
                  }`}
                />
              </div>

              <div>
                <label className="block text-zinc-700 dark:text-zinc-300 font-mono mb-1">Customer / Company</label>
                <input
                  type="text"
                  required
                  placeholder="Company Name"
                  value={manualCompany}
                  onChange={(e) => {
                    setManualCompany(e.target.value);
                    if (manualError) setManualError(null);
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-white placeholder-zinc-400 dark:placeholder-zinc-600 focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600"
                />
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-zinc-700 dark:text-zinc-300 font-mono mb-1">
                  <span>Email</span>
                  {manualEmailError && <span className="intake-invalid-badge">Invalid</span>}
                </label>
                <input
                  ref={manualEmailFieldRef}
                  type="email"
                  placeholder="ap@company.com or name@gmail.com"
                  value={manualEmail}
                  onChange={(e) => {
                    setManualEmail(e.target.value);
                    if (manualError) setManualError(null);
                  }}
                  className={`w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-900 border text-zinc-900 dark:text-white placeholder-zinc-400 dark:placeholder-zinc-600 focus:outline-none ${
                    manualEmailError
                      ? 'border-rose-400 dark:border-rose-500/70 focus:border-rose-500'
                      : 'border-zinc-200 dark:border-zinc-800 focus:border-zinc-400 dark:focus:border-zinc-600'
                  }`}
                />
                {manualEmailError && (
                  <p className="mt-1 text-[10px] font-medium text-rose-600 dark:text-rose-400">
                    {manualEmailError}
                  </p>
                )}
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-zinc-700 dark:text-zinc-300 font-mono mb-1">
                  <span>WhatsApp / Phone</span>
                  {manualPhoneError && <span className="intake-invalid-badge">Invalid</span>}
                </label>
                <div className={`flex rounded-lg border bg-zinc-50 dark:bg-zinc-900 overflow-hidden ${
                  manualPhoneError
                    ? 'border-rose-400 dark:border-rose-500/70'
                    : 'border-zinc-200 dark:border-zinc-800 focus-within:border-zinc-400 dark:focus-within:border-zinc-600'
                }`}>
                  <select
                    aria-label="Country code"
                    value={manualPhoneCountryCode}
                    onChange={(e) => {
                      setManualPhoneCountryCode(e.target.value);
                      if (manualError) setManualError(null);
                    }}
                    className="px-2 py-2 bg-transparent text-zinc-900 dark:text-white text-xs font-mono outline-none border-r border-zinc-200 dark:border-zinc-800 cursor-pointer max-w-[132px]"
                  >
                    {PHONE_COUNTRY_CODES.map((c) => (
                      <option key={`${c.code}-${c.label}`} value={c.code} className="bg-white dark:bg-zinc-900 text-zinc-900 dark:text-white">
                        {c.label}
                      </option>
                    ))}
                    {!PHONE_COUNTRY_CODES.some((c) => c.code === manualPhoneCountryCode) && manualPhoneCountryCode && (
                      <option value={manualPhoneCountryCode} className="bg-white dark:bg-zinc-900 text-zinc-900 dark:text-white">
                        {manualPhoneCountryCode}
                      </option>
                    )}
                  </select>
                  <input
                    ref={manualPhoneFieldRef}
                    type="tel"
                    placeholder="1234567890"
                    value={manualPhoneNational}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw.trim().startsWith('+')) {
                        const parsed = splitPhoneCountryCode(raw);
                        setManualPhoneCountryCode(parsed.dialCode);
                        setManualPhoneNational(parsed.national);
                      } else {
                        setManualPhoneNational(raw.replace(/[^\d\s-]/g, ''));
                      }
                      if (manualError) setManualError(null);
                    }}
                    className="w-full px-3 py-2 bg-transparent text-zinc-900 dark:text-white placeholder-zinc-400 dark:placeholder-zinc-600 focus:outline-none font-mono"
                  />
                </div>
                {manualPhoneError && (
                  <p className="mt-1 text-[10px] font-medium text-rose-600 dark:text-rose-400">
                    {manualPhoneError}
                  </p>
                )}
                <p className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                  Saved as {manualPhone || `${manualPhoneCountryCode}...`}
                </p>
              </div>

              <div>
                <label className="block text-zinc-700 dark:text-zinc-300 font-mono mb-1">Currency</label>
                <CurrencySelect
                  ariaLabel="Manual invoice currency"
                  showSymbolInOption={false}
                  value={manualCurrency}
                  onChange={setManualCurrency}
                  onValidityChange={(valid) => setIsManualCurrencyValid(valid)}
                  selectClassName="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-white focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600 font-mono cursor-pointer"
                  inputClassName="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-white focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600 font-mono uppercase text-xs"
                  optionClassName="bg-white dark:bg-zinc-900 text-zinc-900 dark:text-white"
                  helperClassName="text-zinc-500 dark:text-zinc-400"
                />
              </div>

              <div>
                <label className="block text-zinc-700 dark:text-zinc-300 font-mono mb-1">Amount ({getCurrencySymbol(manualCurrency)})</label>
                <input
                  type="number"
                  min="1"
                  required
                  value={manualAmount}
                  onChange={(e) => setManualAmount(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-white placeholder-zinc-400 dark:placeholder-zinc-600 focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600 font-mono"
                />
                {manualCurrency !== accountCurrency && isManualCurrencyValid && (
                  <p className="mt-1 text-[10px] text-purple-600 dark:text-purple-300 font-medium">
                    Will auto-convert from {manualCurrency} to {accountCurrency} using live FX rate when added.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-zinc-700 dark:text-zinc-300 font-mono mb-1">Due Date</label>
                <input
                  type="date"
                  required
                  value={manualDueDate}
                  onChange={(e) => setManualDueDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-white focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600 font-mono"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-zinc-700 dark:text-zinc-300 font-mono mb-1">Risk & Recommended Sequence</label>
                <div className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase border ${
                        getManualBucket(manualDueDate) === 'early'
                          ? 'text-zinc-700 dark:text-zinc-300 bg-zinc-100 dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700'
                          : getManualBucket(manualDueDate) === '15+'
                          ? 'text-amber-700 dark:text-amber-400 bg-amber-500/10 border-amber-500/20'
                          : getManualBucket(manualDueDate) === '30+'
                          ? 'text-rose-600 dark:text-rose-400 bg-rose-500/10 border-rose-500/20'
                          : 'text-rose-700 dark:text-rose-300 bg-rose-600/20 border-rose-600/30'
                      }`}>
                        {getManualBucket(manualDueDate)}
                      </span>
                      <span className={`px-2 py-0.5 rounded font-mono text-[10px] font-bold border ${
                        manualRiskPreview.risk_tier === 'reliable'
                          ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/25'
                          : manualRiskPreview.risk_tier === 'watch'
                            ? 'text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/25'
                            : 'text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/25'
                      }`}>
                        Risk {manualRiskPreview.risk_score}/100
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {SEQUENCE_PRESETS.map((preset) => {
                        const active = (manualSequenceOverride || manualRiskPreview.recommended_sequence) === preset.id;
                        const isRec = manualRiskPreview.recommended_sequence === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => setManualSequenceOverride(preset.id)}
                            className={`px-2 py-1 rounded-md text-[10px] font-bold border transition-colors cursor-pointer ${
                              active
                                ? 'border-purple-500 bg-purple-600 text-white'
                                : 'border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-purple-400'
                            }`}
                          >
                            {preset.shortLabel}{isRec ? ' â˜…' : ''}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {manualRiskPreview.risk_reason}
                  </p>
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 flex justify-end">
              <button
                type="submit"
                disabled={isSubmittingManual}
                className="px-4 py-2 rounded-xl font-bold text-xs text-white bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 shadow-md shadow-purple-600/30 transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isSubmittingManual ? 'Saving...' : 'Add Invoice'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );

  const dueDateModalSequence = pendingDueDateApproval
    ? resolvePreviewSequenceSteps(pendingDueDateApproval.preview, caps, planTier, allowPreDueVoice)
    : (storedCadence?.sequence || defaultRecoverySequence);
  const dueDateModalHasPreDue = dueDateModalSequence.some(
    (step: any) => Number(step?.day) < 0
  );
  const dueDateModalFirstPreDue = Math.min(
    ...dueDateModalSequence
      .map((step: any) => Number(step?.day))
      .filter((day: number) => Number.isFinite(day) && day < 0)
  );

  return (
    <>
      {mainContent}
      {pendingDueDateApproval && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-5 shadow-2xl dark:border-zinc-800 dark:bg-zinc-950">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300">
                <AlertCircle className="h-4 w-4" />
              </span>
              <div>
                <h3 className="text-sm font-bold text-zinc-900 dark:text-white">
                  Due date is today or already past
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  {dueDateModalHasPreDue ? (
                    <>
                      The saved sequence has {formatRecoveryStepBadge(dueDateModalFirstPreDue)} outreach.
                      Those dates are in the past for this invoice.
                    </>
                  ) : (
                    <>This due date has already passed, so the normal schedule would place outreach in the past.</>
                  )}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  {dueDateModalHasPreDue
                    ? 'Would you like to skip the pre-due outreach and start the first post-due touch tomorrow?'
                    : 'Would you like to start the first outreach touch tomorrow instead?'}
                </p>
              </div>
            </div>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDueDateApproval(null)}
                className="rounded-lg border border-zinc-200 px-3 py-2 text-xs font-semibold text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void resolveDueDateApproval(false)}
                className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-700 hover:bg-amber-50 dark:border-amber-500/30 dark:bg-transparent dark:text-amber-200 dark:hover:bg-amber-500/10"
              >
                Keep original dates
              </button>
              <button
                type="button"
                onClick={() => void resolveDueDateApproval(true)}
                className="rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 px-3 py-2 text-xs font-bold text-white shadow-md shadow-purple-600/25 hover:opacity-95"
              >
                Start from tomorrow
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
};
