import type { TimelineEvent } from '../dashboard/types/dashboard';

export const OUTREACH_TIMELINE_TYPES: Set<string>;
export function isOutreachTimelineType(type?: string): boolean;
export function normalizeTimelineTimestamp(value: unknown, fallbackIso?: string): string;
export function sortTimelineChronological(events?: TimelineEvent[]): TimelineEvent[];
export function filterLifecycleTimelineEvents(events?: TimelineEvent[]): TimelineEvent[];
export function normalizeAuditLog(raw: unknown, fallbackIso?: string): TimelineEvent[];
export function serializeAuditLog(timeline?: TimelineEvent[], fallbackIso?: string): TimelineEvent[];
export function buildLifecycleTimelineFromRow(
  row: Record<string, any>,
  options: {
    status: string;
    amount: number;
    currency: string;
    invoiceNumber: string;
    partyName: string;
    escalationValue?: string | null;
    paymentHistory?: Array<{
      id?: string;
      amount: number;
      paymentMethod: string;
      paymentNote?: string;
      settledAt?: string;
      isPartial?: boolean;
    }>;
    pauseUntilValue?: string;
    pauseReasonValue?: string;
    promisedDateValue?: string;
  }
): TimelineEvent[];
