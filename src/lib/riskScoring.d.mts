export type RiskTier = 'reliable' | 'watch' | 'high_risk';
export type RecommendedSequenceId = 'light' | 'standard' | 'intensive';

export interface RiskFactor {
  label: string;
  points: number;
  detail: string | null;
}

export interface DeterministicRiskInput {
  due_date?: string | null;
  oldest_due_date?: string | null;
  transaction_date?: string | null;
  payment_terms?: string | null;
  payment_terms_days?: number | null;
  max_overdue_days?: number | null;
  overdue_amount?: number | null;
  Final_Amount?: number | null;
  running_balance?: number | null;
  currency?: string | null;
  currency_code?: string | null;
  gstin?: string | null;
  email?: string | null;
  customer_email?: string | null;
  phone?: string | null;
  dispute?: string | null;
  sentiment?: string | null;
  sentiment_score?: number | null;
}

export interface DeterministicRiskResult {
  risk_score: number;
  risk_tier: RiskTier;
  recommended_sequence: RecommendedSequenceId;
  risk_reason: string;
  overdue_days: number;
  days_until_due: number;
  inr_amount: number;
  factors: RiskFactor[];
}

export function todayInKolkataIso(): string;
export function clampRiskScore(value: unknown): number;
export function getRiskTierFromScore(score: number): RiskTier;
export function recommendSequenceForRiskScore(score: number): RecommendedSequenceId;
export function resolveCurrencyCode(currencyCode?: unknown, currencySymbol?: unknown): string;
export function normalizeAmountToInr(amount: unknown, currencyCode?: unknown, currencySymbol?: unknown): number;
export function computeOverdueStatus(
  extracted: DeterministicRiskInput,
  todayIso?: string
): { dueDate: string | null; overdueDays: number; daysUntilDue: number };
export function computeDeterministicRisk(
  extracted: DeterministicRiskInput,
  history?: Array<Record<string, unknown>>,
  options?: { today?: string }
): DeterministicRiskResult;
