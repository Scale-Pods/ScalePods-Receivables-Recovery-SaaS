/**
 * Client bridge for the in-code replacement of the invoice n8n workflow.
 *
 * Extraction never writes to Supabase. The server returns a short-lived signed
 * draft token; Supabase insert + date generation only happen on explicit approval.
 */

export interface ExtractedInvoiceDraft {
  party_name: string | null;
  customer_name: string | null;
  customer_email: string | null;
  email: string | null;
  phone: string | null;
  gstin: string | null;
  bill_no: string | null;
  voucher_no: string | null;
  transaction_date: string | null;
  due_date: string | null;
  /** 'due_date' when printed on the invoice, 'payment_terms' when derived from credit days. */
  due_date_source?: 'due_date' | 'payment_terms' | null;
  payment_terms?: string | null;
  payment_terms_days?: number | null;
  /** Display symbol detected from the invoice (for example ₹, $, €). */
  currency?: string | null;
  /** ISO 4217 code detected from the invoice (for example INR, USD, EUR). */
  currency_code?: string | null;
  original_currency?: string | null;
  original_currency_code?: string | null;
  original_amount?: number | null;
  fx_rate?: number | null;
  fx_source?: string | null;
  fx_updated_at?: string | null;
  overdue_amount: number | null;
  running_balance: number | null;
  debit: number | null;
  credit: number | null;
  Final_Amount: number | null;
  Payment_Date: string | null;
  current_stage: string | null;
  next_action: string | null;
  status: string | null;
  dispute: string | null;
  founder_review: string | null;
  /** Drives the Approvals queue; empty means the invoice is not queued. */
  Escalation?: string | null;
  cycle_started_date: string | null;
  oldest_due_date: string | null;
  max_overdue_days: number | null;
  sentiment: string | null;
  sentiment_score: number | null;
  intent: string | null;
  summary: string | null;
}

export interface ExtractDuplicateInfo {
  id: string | number;
  bill_no?: string | null;
  gstin?: string | null;
  party_name?: string | null;
  overdue_amount?: number | string | null;
  currency?: string | null;
  due_date?: string | null;
  status?: string | null;
}

export interface InvoiceRiskAssessment {
  risk_score: number;
  risk_tier?: 'reliable' | 'watch' | 'high_risk';
  recommended_sequence?: 'light' | 'standard' | 'intensive';
  risk_reason: string;
}

export interface InvoiceSchedulePreview {
  start_date: string;
  next_action: string | null;
  next_action_date: string | null;
  steps: ScheduledSequenceStep[];
  sequence: unknown[];
  source: string;
}

export interface InvoiceExtractionResult {
  success: boolean;
  draftToken: string;
  extracted: ExtractedInvoiceDraft;
  risk?: InvoiceRiskAssessment | null;
  duplicate: ExtractDuplicateInfo | null;
  schedule_preview?: InvoiceSchedulePreview;
  expiresInMinutes: number;
}

export interface ScheduledSequenceStep {
  id?: string;
  day: number;
  stage: string;
  channels: string[];
  headline: string;
  scheduled_date: string;
}

export interface InvoiceApprovalResult {
  success: boolean;
  inserted: boolean;
  duplicate: boolean;
  /** Which copy the owner chose during the first approval, when supplied. */
  duplicate_decision?: DuplicateResolutionDecision | null;
  /** Existing row removed by a `keep_new` first-approval decision. */
  removed_existing_id?: string | number | null;
  duplicate_of?: ExtractDuplicateInfo | null;
  message?: string;
  row?: Record<string, any>;
  extracted?: ExtractedInvoiceDraft;
  start_date?: string;
  next_action?: string;
  next_action_date?: string;
  scheduled_steps?: ScheduledSequenceStep[];
  sequence_source?: string;
  pre_due_skipped?: number;
}

export type DuplicateResolutionDecision = 'keep_both' | 'keep_new' | 'keep_existing';

export interface DuplicateResolutionRequest {
  newInvoiceId: string | number;
  existingInvoiceId?: string | number | null;
  decision: DuplicateResolutionDecision;
  customer_uid?: string;
  userEmail?: string;
}

export interface DuplicateResolutionResult {
  success: boolean;
  decision: DuplicateResolutionDecision;
  keptIds: string[];
  removedIds: string[];
  row?: Record<string, any> | null;
}

export interface InvoiceApprovalOptions {
  /** Restart post-due outreach on today and discard pre-due reminders. */
  startFromToday?: boolean;
  /** Per-invoice sequence chosen or customized during upload review. */
  sequence?: unknown[];
  /** Label describing where the chosen sequence came from (preset, studio, upload-custom). */
  sequenceSource?: string;
  /**
   * Duplicate choice made on the upload review screen. When present the server
   * resolves the duplicate immediately instead of pausing the row for Approvals.
   */
  duplicateDecision?: DuplicateResolutionDecision;
}

export type InvoiceDocumentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mediaType: 'image/webp' | 'image/jpeg' | 'image/png'; data: string };

export interface InvoiceExtractionRequest {
  /** Raw file bytes are only used when no pre-compressed blocks are supplied. */
  fileBase64?: string;
  /** Browser-prepared text/image blocks, kept under the serverless body limit. */
  documentBlocks?: InvoiceDocumentBlock[];
  fileName: string;
  fileType: string;
  debtorEmail: string;
  debtorPhone: string;
  customer_uid?: string;
  userEmail: string;
  userTier: string;
  userName?: string;
  userCompany?: string;
  userCurrency?: string;
  cycleStartedDate?: string | null;
  sequence?: unknown[];
  totalDays?: number;
}

export interface SequenceSaveRequest {
  userEmail: string;
  customer_uid?: string;
  tier: string;
  totalDays: number;
  sequence: unknown[];
}

/**
 * Serverless hosts (e.g. Vercel) reject request bodies above ~4.5 MB. This is
 * the base64 payload budget used by the browser-side compressor; raw files are
 * decoded/re-encoded here before they ever reach the API.
 */
export const MAX_INVOICE_FILE_BYTES = 3 * 1024 * 1024;

export function formatFileSizeLabel(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function postJson<T>(url: string, payload: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (err: any) {
    throw new Error(
      err?.message && err.message !== 'Failed to fetch'
        ? `Network error: ${err.message}`
        : 'Could not reach the server. Check your internet connection and try again.'
    );
  }

  const rawText = await response.text().catch(() => '');
  let data: any = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = {};
    }
  }

  if (!response.ok || data?.success === false) {
    if (response.status === 413) {
      throw new Error('Invoice is too large to upload even after compression. Try a smaller file or fewer pages.');
    }
    const textFallback = rawText && !rawText.trim().startsWith('<') ? rawText.trim().slice(0, 180) : '';
    const error = Object.assign(
      new Error(data?.message || data?.error || textFallback || `Request failed (HTTP ${response.status})`),
      {
        status: response.status,
        code: typeof data?.code === 'string' ? data.code : undefined,
      }
    );
    throw error;
  }
  return data as T;
}

export async function extractInvoiceWithWorkflow(
  request: InvoiceExtractionRequest
): Promise<InvoiceExtractionResult> {
  return postJson<InvoiceExtractionResult>('/api/invoice-extract', request);
}

export async function approveInvoiceDraft(
  draftToken: string,
  edits: Partial<ExtractedInvoiceDraft>,
  options: InvoiceApprovalOptions = {}
): Promise<InvoiceApprovalResult> {
  return postJson<InvoiceApprovalResult>('/api/invoice-approve', {
    draftToken,
    edits,
    startFromToday: options.startFromToday === true,
    ...(Array.isArray(options.sequence) && options.sequence.length > 0
      ? { sequence: options.sequence }
      : {}),
    ...(options.sequenceSource ? { sequenceSource: options.sequenceSource } : {}),
    ...(options.duplicateDecision ? { duplicateDecision: options.duplicateDecision } : {}),
  });
}

export async function saveSequenceToSupabase(request: SequenceSaveRequest): Promise<{ success: boolean; steps: number }> {
  return postJson<{ success: boolean; steps: number }>('/api/sequence-save', request);
}

export async function resolveDuplicateInvoice(
  request: DuplicateResolutionRequest
): Promise<DuplicateResolutionResult> {
  return postJson<DuplicateResolutionResult>('/api/invoice-resolve-duplicate', request);
}

/**
 * Reads the user's locally saved cadence so date generation can still use their
 * chosen sequence if the Supabase Credentials row has not been synced yet.
 */
export function readStoredSequence(userId?: string): { sequence: unknown[]; totalDays: number } | null {
  try {
    const scopedKey = userId ? `recovr_custom_sequence_${userId}` : null;
    const scopedDaysKey = userId ? `recovr_sequence_total_days_${userId}` : null;
    const raw =
      (scopedKey && localStorage.getItem(scopedKey)) ||
      localStorage.getItem('recovr_custom_sequence');
    const rawDays =
      (scopedDaysKey && localStorage.getItem(scopedDaysKey)) ||
      localStorage.getItem('recovr_sequence_total_days');

    if (!raw) return null;
    const sequence = JSON.parse(raw);
    if (!Array.isArray(sequence) || sequence.length === 0) return null;
    return {
      sequence,
      totalDays: Math.max(1, Number(rawDays) || 21),
    };
  } catch {
    return null;
  }
}
