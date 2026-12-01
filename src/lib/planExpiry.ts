/** Billing cycles used by account plans. */
export type BillingCycle = 'monthly' | 'annual';

/**
 * Returns the end date of the current billing period, one cycle after the
 * given start date. Day-of-month is clamped so a 31 January monthly plan
 * expires on 28/29 February rather than spilling into March.
 */
export function nextPlanExpiry(
  startDate?: string | Date | null,
  cycle: BillingCycle = 'monthly'
): string {
  const source = startDate instanceof Date
    ? new Date(startDate.getTime())
    : new Date(startDate || Date.now());
  if (Number.isNaN(source.getTime())) source.setTime(Date.now());

  const day = source.getDate();
  const next = new Date(source.getTime());
  next.setDate(1);
  if (cycle === 'annual') {
    next.setFullYear(next.getFullYear() + 1);
  } else {
    next.setMonth(next.getMonth() + 1);
  }
  const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
  next.setDate(Math.min(day, lastDay));
  return next.toISOString();
}
