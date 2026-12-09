import type { Invoice, PaymentRecord, AgeingBucketId } from '../dashboard/types/dashboard';

export interface LedgerCsvOptions {
  getCurrencyCode?: (raw?: string | null) => string;
  getSequenceLabel?: (inv: Invoice) => string;
}

export const LEDGER_CSV_HEADERS: string[];
export function escapeCsvCell(value: unknown, options?: { isNumeric?: boolean }): string;
export function buildLedgerCsv(
  invoices: Invoice[],
  payments?: PaymentRecord[],
  options?: LedgerCsvOptions
): string;
export function buildLedgerExportFilename(options?: {
  viewTab?: 'active' | 'settled';
  selectedBucket?: AgeingBucketId;
  dateIso?: string;
}): string;
