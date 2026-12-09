import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildLifecycleTimelineFromRow,
  filterLifecycleTimelineEvents,
  isOutreachTimelineType,
  normalizeAuditLog,
  serializeAuditLog,
} from '../src/lib/auditTimeline.mjs';

test('outreach event types are filtered out of audit timeline helpers', () => {
  assert.equal(isOutreachTimelineType('email_sent'), true);
  assert.equal(isOutreachTimelineType('whatsapp_sent'), true);
  assert.equal(isOutreachTimelineType('voice_call'), true);
  assert.equal(isOutreachTimelineType('promise_made'), false);
  assert.equal(isOutreachTimelineType('dispute_opened'), false);
  assert.equal(isOutreachTimelineType('payment_verified'), false);

  const filtered = filterLifecycleTimelineEvents([
    { id: '1', type: 'email_sent', title: 'Email', description: 'Sent', timestamp: '2026-12-01T10:00:00Z' },
    { id: '2', type: 'whatsapp_sent', title: 'WA', description: 'Sent', timestamp: '2026-12-02T10:00:00Z' },
    { id: '3', type: 'voice_call', title: 'Call', description: 'Dialed', timestamp: '2026-12-03T10:00:00Z' },
    { id: '4', type: 'promise_made', title: 'Promise', description: 'Promised', timestamp: '2026-12-04T10:00:00Z' },
  ]);

  assert.deepEqual(
    filtered.map((e) => e.id),
    ['4']
  );
});

test('serializeAuditLog strips outreach events, replaces Just now, and sorts chronologically', () => {
  const serialized = serializeAuditLog(
    [
      {
        id: 'evt-paid',
        type: 'payment_verified',
        title: 'Payment Received',
        description: 'Paid in full',
        timestamp: 'Just now',
      },
      {
        id: 'evt-email',
        type: 'email_sent',
        title: 'Day 1 Email',
        description: 'Dispatched',
        timestamp: '2026-12-01T09:00:00Z',
      },
      {
        id: 'evt-upload',
        type: 'invoice_due',
        title: 'Invoice Uploaded & Enrolled',
        description: 'Uploaded #INV-101',
        timestamp: '2026-12-01T08:00:00Z',
      },
    ],
    '2026-12-09T12:00:00Z'
  );

  assert.deepEqual(
    serialized.map((e) => e.id),
    ['evt-upload', 'evt-paid']
  );
  assert.equal(serialized[1].timestamp, '2026-12-09T12:00:00Z');
});

test('buildLifecycleTimelineFromRow reconstructs lifecycle from upload through paid without outreach steps', () => {
  const legacyRow = {
    id: 77,
    bill_no: 'INV-77',
    party_name: 'Acme Industries',
    transaction_date: '2026-11-01',
    created_at: '2026-11-15T10:00:00Z',
    updated_at: '2026-12-05T15:00:00Z',
    email_1_sent_at: '2026-11-16T09:00:00Z',
    wa_1_sent_at: '2026-11-18T09:00:00Z',
    call_1_sent_at: '2026-11-20T09:00:00Z',
    wa_conversation: 'Hello, checking invoice status',
    email_conversation: 'Automated reminder body',
    summary: 'Billed ₹50,000 for software services',
    dispute: 'yes',
    dispute_reason: 'Quantity mismatch on PO',
    promised_date: '2026-12-10',
    pause_until: '2026-12-12',
    pause_reason: 'Waiting on revised credit note',
    status: 'Paused',
    Final_Amount: '50000',
    Payment_Date: '2026-12-05T14:30:00Z',
    closed: 'no',
    payment_history: [
      {
        id: 'pay-1',
        amount: 20000,
        paymentMethod: 'NEFT',
        settledAt: '2026-11-28T11:00:00Z',
        isPartial: true,
      },
    ],
  };

  const timeline = buildLifecycleTimelineFromRow(legacyRow, {
    status: 'paused',
    amount: 30000,
    currency: '₹',
    invoiceNumber: 'INV-77',
    partyName: 'Acme Industries',
    paymentHistory: legacyRow.payment_history,
    pauseUntilValue: '2026-12-12',
    pauseReasonValue: 'Waiting on revised credit note',
    promisedDateValue: '2026-12-10',
  });

  const types = timeline.map((e) => e.type);
  assert.ok(!types.some((t) => isOutreachTimelineType(t)));
  assert.ok(timeline.some((e) => e.title === 'Invoice Issued'));
  assert.ok(timeline.some((e) => e.title === 'Invoice Uploaded & Enrolled'));
  assert.ok(timeline.some((e) => e.title === 'AI Invoice Summary' && e.description.includes('50,000')));
  assert.ok(timeline.some((e) => e.type === 'dispute_opened' && e.description.includes('Quantity mismatch')));
  assert.ok(timeline.some((e) => e.type === 'promise_made' && e.description.includes('2026-12-10')));
  assert.ok(timeline.some((e) => e.title.startsWith('Outreach Paused') && e.description.includes('credit note')));
  assert.ok(timeline.some((e) => e.type === 'payment_verified' && e.title.includes('Partial Payment')));
});

test('buildLifecycleTimelineFromRow preserves persisted audit_log through Paid without duplicating fallback events', () => {
  const row = {
    id: 88,
    bill_no: 'INV-88',
    party_name: 'Zenith Labs',
    transaction_date: '2026-11-01',
    created_at: '2026-11-05T10:00:00Z',
    updated_at: '2026-12-08T16:00:00Z',
    status: 'Paid',
    closed: 'yes',
    Final_Amount: '45000',
    Payment_Date: '2026-12-08T16:00:00Z',
    payment_history: [
      {
        id: 'pay-final',
        amount: 45000,
        paymentMethod: 'RTGS',
        settledAt: '2026-12-08T16:00:00Z',
        isPartial: false,
      },
    ],
    audit_log: [
      {
        id: 'evt-upload-INV-88',
        timestamp: '2026-11-05T10:00:00Z',
        type: 'invoice_due',
        title: 'Invoice Uploaded & Enrolled',
        description: 'Uploaded #INV-88 for Zenith Labs',
      },
      {
        id: 'evt-promise-1',
        timestamp: '2026-11-20T12:00:00Z',
        type: 'promise_made',
        title: 'Promise to Pay Recorded',
        description: 'Promised by 2026-12-08',
      },
      {
        id: 'evt-pause-1',
        timestamp: '2026-11-25T14:00:00Z',
        type: 'owner_action',
        title: 'Outreach Paused (3 days · until 2026-11-28)',
        description: 'Owner paused touches: Month-end AP cycle.',
      },
      {
        id: 'evt-pay-final',
        timestamp: '2026-12-08T16:00:00Z',
        type: 'payment_verified',
        title: 'Payment Received — Leaves Bucket',
        description: 'Payment of ₹45,000 received via RTGS.',
      },
    ],
  };

  const timeline = buildLifecycleTimelineFromRow(row, {
    status: 'paid',
    amount: 45000,
    currency: '₹',
    invoiceNumber: 'INV-88',
    partyName: 'Zenith Labs',
    paymentHistory: row.payment_history,
  });

  assert.equal(normalizeAuditLog(row.audit_log).length, 4);
  assert.equal(
    timeline.filter((e) => e.type === 'payment_verified').length,
    1,
    'should not duplicate final payment event when audit_log already records it'
  );
  assert.deepEqual(
    timeline.map((e) => e.title),
    [
      'Invoice Issued',
      'Invoice Uploaded & Enrolled',
      'Promise to Pay Recorded',
      'Outreach Paused (3 days · until 2026-11-28)',
      'Payment Received — Leaves Bucket',
    ]
  );
});
