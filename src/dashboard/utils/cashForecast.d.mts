import type { CashForecastWeek, Invoice, PaymentRecord } from '../types/dashboard';

export interface ComputedForecastWeek extends CashForecastWeek {
  rangeLabel: string;
  weightedAmount: number;
}

export interface MonthlyRecoveryPoint {
  key: string;
  month: string;
  fullMonth: string;
  recovered: number;
  rate: number;
}

export interface ComputedCashForecastSummary {
  weeks: ComputedForecastWeek[];
  totalProjectedAmount: number;
  weightedForecastAmount: number;
  totalExpectedSettlements: number;
  weightedConfidencePct: number;
  monthlyHistory: MonthlyRecoveryPoint[];
  peakMonth: MonthlyRecoveryPoint;
  totalRecovered: number;
  totalOpenAmount: number;
  settledCount: number;
  totalInvoicesCount: number;
  portfolioCollectionPct: number;
}

export function isSettledInvoice(invoice: Invoice): boolean;
export function estimateInvoiceConfidence(invoice: Invoice): number;
export function buildCashForecastFromLedger(
  invoices: Invoice[],
  payments: PaymentRecord[],
  options?: {
    today?: string | Date;
    formatCompact?: (amount: number) => string;
  }
): ComputedCashForecastSummary;
