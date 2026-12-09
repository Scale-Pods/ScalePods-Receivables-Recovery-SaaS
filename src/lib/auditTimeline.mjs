export const OUTREACH_TIMELINE_TYPES = new Set([
  'email_sent',
  'email_opened',
  'whatsapp_sent',
  'whatsapp_read',
  'voice_call',
]);

export function isOutreachTimelineType(type) {
  return OUTREACH_TIMELINE_TYPES.has(String(type || '').toLowerCase().trim());
}

export function normalizeTimelineTimestamp(value, fallbackIso = new Date().toISOString()) {
  const raw = String(value || '').trim();
  if (!raw || raw.toLowerCase() === 'just now') return fallbackIso;
  return raw;
}

export function sortTimelineChronological(events = []) {
  return [...events].sort((a, b) => {
    const timeA = new Date(a?.timestamp || '').getTime();
    const timeB = new Date(b?.timestamp || '').getTime();
    if (Number.isNaN(timeA) || Number.isNaN(timeB)) return 0;
    return timeA - timeB;
  });
}

export function filterLifecycleTimelineEvents(events = []) {
  if (!Array.isArray(events)) return [];
  return events.filter(
    (evt) =>
      evt &&
      typeof evt === 'object' &&
      !isOutreachTimelineType(evt.type) &&
      (evt.title || evt.description)
  );
}

export function normalizeAuditLog(raw, fallbackIso = new Date().toISOString()) {
  let items = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) items = parsed;
    } catch {
      return [];
    }
  }

  const seenIds = new Set();
  const normalized = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || typeof item !== 'object') continue;
    if (isOutreachTimelineType(item.type)) continue;
    const title = String(item.title || '').trim();
    const description = String(item.description || '').trim();
    if (!title && !description) continue;

    const id = String(item.id || `evt-audit-${i}-${title.slice(0, 20)}`).trim();
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    normalized.push({
      ...item,
      id,
      timestamp: normalizeTimelineTimestamp(item.timestamp, fallbackIso),
      type: String(item.type || 'owner_action').trim(),
      title: title || 'Lifecycle Update',
      description,
    });
  }

  return sortTimelineChronological(normalized);
}

export function serializeAuditLog(timeline, fallbackIso = new Date().toISOString()) {
  const cleaned = normalizeAuditLog(timeline, fallbackIso);
  return cleaned.slice(-100);
}

export function buildLifecycleTimelineFromRow(row, options = {}) {
  const {
    status = 'active',
    amount = 0,
    currency = '₹',
    invoiceNumber = '',
    partyName = 'Client',
    escalationValue = '',
    paymentHistory = [],
    pauseUntilValue,
    pauseReasonValue,
    promisedDateValue,
  } = options;

  const fallbackNow = row?.updated_at || row?.created_at || new Date().toISOString();
  const timeline = [...normalizeAuditLog(row?.audit_log, fallbackNow)];

  const hasMatchingEvent = (evt) => {
    const sig = `${evt.type}|${String(evt.title || '').toLowerCase()}|${String(evt.description || '').toLowerCase()}`;
    return timeline.some(
      (existing) =>
        existing.id === evt.id ||
        `${existing.type}|${String(existing.title || '').toLowerCase()}|${String(existing.description || '').toLowerCase()}` ===
          sig
    );
  };

  const pushUnique = (evt) => {
    if (!evt || isOutreachTimelineType(evt.type)) return;
    if (!hasMatchingEvent(evt)) timeline.push(evt);
  };

  const issuedDate = row?.transaction_date || row?.oldest_due_date;
  if (
    issuedDate &&
    !timeline.some((e) => e.id.startsWith('evt-tx-') || e.title === 'Invoice Issued')
  ) {
    pushUnique({
      id: `evt-tx-${row.id}`,
      timestamp: issuedDate,
      type: 'invoice_due',
      title: 'Invoice Issued',
      description: `Bill #${invoiceNumber} for ${currency}${Number(amount || 0).toLocaleString('en-IN')} issued to ${partyName}`,
    });
  }

  const hasUploadMilestone = timeline.some(
    (e) =>
      e.id.startsWith('evt-upload-') ||
      /uploaded|enrolled|duplicate/i.test(String(e.title || ''))
  );
  if (!hasUploadMilestone) {
    if (escalationValue && /duplicate/i.test(String(escalationValue))) {
      pushUnique({
        id: `evt-upload-${row.id}`,
        timestamp: row?.created_at || row?.updated_at || new Date().toISOString(),
        type: 'owner_action',
        title: 'Duplicate Invoice Sent to Approvals',
        description: String(escalationValue),
      });
    } else if (row?.created_at) {
      pushUnique({
        id: `evt-upload-${row.id}`,
        timestamp: row.created_at,
        type: 'owner_action',
        title: 'Invoice Uploaded & Enrolled',
        description: `Uploaded #${invoiceNumber} for ${partyName} (${currency}${Number(amount || 0).toLocaleString('en-IN')}) into recovery.`,
      });
    }
  }

  if (
    (row?.intent || row?.summary) &&
    !timeline.some(
      (e) =>
        e.id.startsWith('evt-ai-summary-') ||
        e.title === 'AI Invoice Summary' ||
        (row?.intent &&
          e.type === 'customer_reply' &&
          String(e.title || '').includes(String(row.intent)))
    )
  ) {
    pushUnique({
      id: `evt-ai-summary-${row.id}`,
      timestamp: row.intent
        ? row.updated_at || row.created_at || new Date().toISOString()
        : row.created_at || row.transaction_date || row.updated_at || new Date().toISOString(),
      type: 'customer_reply',
      title: row.intent ? `AI Debtor Intent: ${row.intent}` : 'AI Invoice Summary',
      description: row.summary || `Intent registered: ${row.intent}`,
    });
  }

  const isDisputed =
    row?.dispute === 'yes' || row?.dispute === 'true' || status === 'disputed';
  if (isDisputed && !timeline.some((e) => e.type === 'dispute_opened')) {
    pushUnique({
      id: `evt-dispute-${row.id}`,
      timestamp: row?.updated_at || row?.created_at || new Date().toISOString(),
      type: 'dispute_opened',
      title: 'Invoice Disputed',
      description:
        row?.dispute_reason ||
        'Dispute flagged on this invoice; automated outreach held pending resolution.',
    });
  }

  if (
    status !== 'paid' &&
    (promisedDateValue || status === 'promise') &&
    !timeline.some((e) => e.type === 'promise_made')
  ) {
    pushUnique({
      id: `evt-promise-${row.id}`,
      timestamp: row?.updated_at || row?.created_at || new Date().toISOString(),
      type: 'promise_made',
      title: 'Promise to Pay Recorded',
      description: promisedDateValue
        ? `Debtor committed to settle by ${promisedDateValue}. Automated nudges paused.`
        : 'Debtor promised settlement. Automated nudges paused.',
    });
  }

  if (
    status === 'paused' &&
    (pauseUntilValue || pauseReasonValue) &&
    !timeline.some(
      (e) =>
        String(e.title || '').startsWith('Outreach Paused') ||
        String(e.title || '').includes('Payment Verification') ||
        String(e.title || '').includes('Duplicate')
    )
  ) {
    pushUnique({
      id: `evt-pause-${row.id}`,
      timestamp: row?.updated_at || row?.created_at || new Date().toISOString(),
      type: 'owner_action',
      title: `Outreach Paused${pauseUntilValue ? ` (until ${pauseUntilValue})` : ''}`,
      description: pauseReasonValue || 'Outreach paused by owner.',
    });
  }

  if (Array.isArray(paymentHistory) && paymentHistory.length > 0) {
    paymentHistory.forEach((entry, idx) => {
      const trancheTitle = entry.isPartial
        ? `Partial Payment (${entry.paymentMethod})`
        : `Payment Recorded (${entry.paymentMethod})`;
      const trancheDesc = `Received ${currency}${Number(entry.amount).toLocaleString('en-IN')} via ${entry.paymentMethod}${entry.paymentNote ? `. Note: ${entry.paymentNote}` : ''}`;
      const alreadyRecorded = timeline.some(
        (e) =>
          (entry.id && e.id === entry.id) ||
          (e.type === 'payment_verified' &&
            (String(e.description || '').includes(
              Number(entry.amount).toLocaleString('en-IN')
            ) ||
              e.title === trancheTitle))
      );
      if (!alreadyRecorded) {
        pushUnique({
          id: entry.id || `evt-pay-${row.id}-${idx}`,
          timestamp: entry.settledAt || row?.Payment_Date || new Date().toISOString(),
          type: 'payment_verified',
          title: trancheTitle,
          description: trancheDesc,
        });
      }
    });
  } else {
    const rawClosed = String(row?.closed || '').toLowerCase().trim();
    const isPaidOrClosed = status === 'paid' || rawClosed === 'yes' || rawClosed === 'true';
    if (isPaidOrClosed && !timeline.some((e) => e.type === 'payment_verified')) {
      const settledAmount = Number(row?.Final_Amount || amount || 0);
      pushUnique({
        id: `evt-pay-${row.id}`,
        timestamp: row?.Payment_Date || row?.updated_at || new Date().toISOString(),
        type: 'payment_verified',
        title: 'Payment Recorded',
        description:
          settledAmount > 0
            ? `Received Final Amount ${currency}${settledAmount.toLocaleString('en-IN')}`
            : 'Invoice marked as Paid and closed in recovery ledger.',
      });
    }
  }

  return sortTimelineChronological(timeline);
}
