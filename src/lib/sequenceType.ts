export type LedgerSequenceType = 'light' | 'standard' | 'intensive' | 'custom';

/** Ledger wording: the intensive preset is what users call the "extreme" one. */
export const LEDGER_SEQUENCE_LABELS: Record<LedgerSequenceType, string> = {
  light: 'Light',
  standard: 'Standard',
  intensive: 'Extreme',
  custom: 'Custom',
};

const PRESET_DAYS: Record<Exclude<LedgerSequenceType, 'custom'>, number[]> = {
  light: [1, 4, 8, 12, 16, 21, 26, 30],
  standard: [1, 3, 5, 7, 10, 13, 16, 19, 22, 25, 28, 30],
  intensive: [1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15, 17, 18, 19, 21, 23, 25, 27, 29, 30],
};

interface SequenceStepLike {
  id?: string;
  day: number;
  channels?: string[];
}

interface InvoiceSequenceLike {
  outreachSequence?: { steps?: SequenceStepLike[] } | null;
  cadence?: string;
}

const isSubsequence = (days: number[], preset: number[]) => {
  let cursor = 0;
  for (const day of days) {
    while (cursor < preset.length && preset[cursor] < day) cursor += 1;
    if (cursor >= preset.length || preset[cursor] !== day) return false;
    cursor += 1;
  }
  return true;
};

/**
 * Works out which sequence preset was applied to an invoice from the saved
 * outreach steps. Step IDs carry the preset name; days are checked as well so
 * a hand-edited preset is reported as Custom. Older records without a saved
 * flow fall back to the invoice's cadence.
 */
export function getInvoiceSequenceType(invoice: InvoiceSequenceLike): LedgerSequenceType | null {
  const steps = (invoice.outreachSequence?.steps || []).filter((step) => Number(step?.day) > 0);

  if (steps.length > 0) {
    const ids = steps.map((step) => String(step?.id || '')).join('|');
    const days = steps.map((step) => Number(step.day)).sort((a, b) => a - b);

    if (/custom-/i.test(ids)) return 'custom';

    const preset: LedgerSequenceType | null = /light-/i.test(ids)
      ? 'light'
      : /(intense|intensive)-/i.test(ids)
        ? 'intensive'
        : /standard-/i.test(ids)
          ? 'standard'
          : null;

    if (preset && isSubsequence(days, PRESET_DAYS[preset])) {
      return preset;
    }
    const matched = (Object.keys(PRESET_DAYS) as Array<Exclude<LedgerSequenceType, 'custom'>>).find(
      (candidate) => isSubsequence(days, PRESET_DAYS[candidate])
    );
    return matched || 'custom';
  }

  if (invoice.cadence === 'light' || invoice.cadence === 'standard' || invoice.cadence === 'intensive') {
    return invoice.cadence;
  }
  return null;
}
