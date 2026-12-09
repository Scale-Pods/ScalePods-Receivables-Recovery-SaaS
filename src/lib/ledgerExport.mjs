const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

const FALLBACK_SYMBOL_TO_CODE = {
  '₹': 'INR',
  '$': 'USD',
  '€': 'EUR',
  '£': 'GBP',
  'د.إ': 'AED',
  '﷼': 'SAR',
  S$: 'SGD',
  A$: 'AUD',
  C$: 'CAD',
  '¥': 'JPY',
};

function defaultCurrencyCode(raw, fallback = 'INR') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return fallback;
  if (/^[A-Za-z]{3}$/.test(trimmed)) return trimmed.toUpperCase();
  return FALLBACK_SYMBOL_TO_CODE[trimmed] || trimmed;
}

function defaultSequenceLabel(inv) {
  const cadence = String(inv?.cadence || '').trim().toLowerCase();
  if (cadence === 'light') return 'Light';
  if (cadence === 'standard') return 'Moderate';
  if (cadence === 'intensive') return 'Extreme';
  return cadence || '';
}

export function escapeCsvCell(value, options = {}) {
  if (value === null || value === undefined) return '';
  const { isNumeric = false } = options;
  let str = String(value);

  if (!isNumeric && CSV_FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }

  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export const LEDGER_CSV_HEADERS = [
  'Invoice #',
  'Customer Company',
  'Contact Name',
  'Email',
  'Phone',
  'GSTIN',
  'Currency',
  'Amount',
  'Paid Amount',
  'Original Billed Amount',
  'Original Currency',
  'Due Date',
  'Days Overdue',
  'Ageing Bucket',
  'Status',
  'Current Stage',
  'Sequence',
  'Risk Score',
  'Risk Tier',
  'Promised Date',
  'Pause Until',
  'Pause Reason',
  'Dispute Reason',
  'Last Touch / Settlement',
  'Payment Methods',
  'Payment Notes',
  'Next Scheduled Step',
];

function formatBucketLabel(bucket) {
  switch (bucket) {
    case 'early':
      return 'Early (0-14d)';
    case '15+':
      return '15+ Days';
    case '30+':
      return '30+ Days';
    case '60+':
      return '60+ Days';
    default:
      return bucket || '';
  }
}

function formatStatusLabel(status, currentStage) {
  if (status === 'paid' || currentStage === 'Done') return 'Settled';
  if (status === 'disputed') return 'Disputed';
  if (status === 'promise') return 'Promised';
  if (status === 'paused') return 'Paused';
  return 'Active';
}

export function buildLedgerCsvRows(invoices = [], payments = [], options = {}) {
  const getCurrency = options.getCurrencyCode || defaultCurrencyCode;
  const getSequence = options.getSequenceLabel || defaultSequenceLabel;

  return invoices.map((inv) => {
    const currencyCode = getCurrency(inv.currency);
    const sequenceLabel = getSequence(inv) || '';
    const invPayments = (payments || []).filter(
      (p) => p.invoiceId === inv.id || p.invoiceNumber === inv.invoiceNumber
    );
    const paymentMethods = Array.from(
      new Set(
        [
          ...(inv.paymentHistory || []).map((t) => t.paymentMethod),
          ...invPayments.map((p) => p.paymentMethod),
        ].filter(Boolean)
      )
    ).join(', ');
    const paymentNotes = Array.from(
      new Set(
        [
          ...(inv.paymentHistory || []).map((t) => t.paymentNote),
          ...invPayments.map((p) => p.paymentNote),
        ].filter(Boolean)
      )
    ).join(' | ');

    const lastTouchSummary = inv.lastTouch?.action
      ? `${inv.lastTouch.action}${inv.lastTouch.timestamp ? ` (${inv.lastTouch.timestamp})` : ''}`
      : '';

    return [
      { value: inv.invoiceNumber || '' },
      { value: inv.customerCompany || '' },
      { value: inv.customerName || '' },
      { value: inv.customerEmail || '' },
      { value: inv.customerPhone || '' },
      { value: inv.gstin || '' },
      { value: currencyCode },
      { value: Number(inv.amount ?? 0), isNumeric: true },
      { value: inv.paidAmount !== undefined ? Number(inv.paidAmount) : '', isNumeric: true },
      {
        value: inv.originalAmount !== undefined ? Number(inv.originalAmount) : '',
        isNumeric: true,
      },
      { value: inv.originalCurrencyCode || '' },
      { value: inv.dueDate || '' },
      { value: Number(inv.daysOverdue ?? 0), isNumeric: true },
      { value: formatBucketLabel(inv.bucket) },
      { value: formatStatusLabel(inv.status, inv.currentStage) },
      { value: inv.currentStage || '' },
      { value: sequenceLabel },
      { value: inv.riskScore ?? '', isNumeric: true },
      { value: inv.riskTier || '' },
      { value: inv.promisedDate || '' },
      { value: inv.pauseUntil || '' },
      { value: inv.pauseReason || '' },
      { value: inv.hasDispute ? inv.disputeReason || 'Disputed' : '' },
      { value: lastTouchSummary },
      { value: paymentMethods },
      { value: paymentNotes },
      { value: inv.nextScheduledStep || '' },
    ];
  });
}

export function buildLedgerCsv(invoices = [], payments = [], options = {}) {
  const headerLine = LEDGER_CSV_HEADERS.map((h) => escapeCsvCell(h)).join(',');
  const dataLines = buildLedgerCsvRows(invoices, payments, options).map((row) =>
    row.map((cell) => escapeCsvCell(cell.value, { isNumeric: cell.isNumeric })).join(',')
  );
  return [headerLine, ...dataLines].join('\r\n');
}

export function buildLedgerExportFilename({
  viewTab = 'active',
  selectedBucket = 'all',
  dateIso = new Date().toISOString().slice(0, 10),
} = {}) {
  const safeTab = String(viewTab || 'active').replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'active';
  const safeBucket =
    String(selectedBucket || 'all')
      .replace(/\+/g, 'plus')
      .replace(/[^a-z0-9_-]/gi, '')
      .toLowerCase() || 'all';
  return `scalepods-ledger-${safeTab}-${safeBucket}-${dateIso}.csv`;
}
