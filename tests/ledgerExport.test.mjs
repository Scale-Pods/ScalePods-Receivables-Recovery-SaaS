import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildLedgerCsv,
  buildLedgerExportFilename,
  escapeCsvCell,
  LEDGER_CSV_HEADERS,
} from '../src/lib/ledgerExport.mjs';

test('escapeCsvCell neutralizes spreadsheet formula prefixes and quotes commas/quotes/newlines', () => {
  assert.equal(escapeCsvCell('=CMD|calc'), "'=CMD|calc");
  assert.equal(escapeCsvCell('+SUM(A1:A2)'), "'+SUM(A1:A2)");
  assert.equal(escapeCsvCell(-125, { isNumeric: true }), '-125');
  assert.equal(escapeCsvCell('Acme, "Pvt" Ltd'), '"Acme, ""Pvt"" Ltd"');
  assert.equal(escapeCsvCell(null), '');
});

test('buildLedgerCsv emits header and formatted invoice + settlement columns', () => {
  const invoices = [
    {
      id: '101',
      invoiceNumber: 'INV-101',
      customerCompany: 'Acme, Pvt Ltd',
      customerName: 'Rohan',
      customerEmail: 'ap@acme.in',
      customerPhone: '+91 98200 11223',
      gstin: '27AABCK1234F1Z9',
      currency: '₹',
      amount: 45000,
      paidAmount: 15000,
      originalAmount: 550,
      originalCurrencyCode: 'USD',
      dueDate: '2026-11-01',
      daysOverdue: 38,
      bucket: '30+',
      status: 'promise',
      currentStage: 'Firm',
      cadence: 'standard',
      riskScore: 68,
      riskTier: 'watch',
      promisedDate: '2026-12-15',
      hasDispute: false,
      lastTouch: {
        channel: 'email',
        action: 'Day 3 Reminder',
        timestamp: '2026-12-01',
      },
      paymentHistory: [
        {
          id: 'pay-1',
          amount: 15000,
          paymentMethod: 'NEFT',
          paymentNote: 'Part settlement',
          settledAt: '2026-12-02T10:00:00Z',
          isPartial: true,
        },
      ],
      nextScheduledStep: 'Follow up after promise',
    },
  ];

  const csv = buildLedgerCsv(invoices, []);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0].split(',').length, LEDGER_CSV_HEADERS.length);
  assert.ok(lines[1].includes('INV-101'));
  assert.ok(lines[1].includes('"Acme, Pvt Ltd"'));
  assert.ok(lines[1].includes('INR,45000,15000,550,USD'));
  assert.ok(lines[1].includes('Promised'));
  assert.ok(lines[1].includes('Moderate'));
  assert.ok(lines[1].includes('NEFT'));
  assert.ok(lines[1].includes('Part settlement'));
});

test('buildLedgerExportFilename normalizes bucket and tab names cleanly', () => {
  assert.equal(
    buildLedgerExportFilename({ viewTab: 'active', selectedBucket: '30+', dateIso: '2026-12-09' }),
    'scalepods-ledger-active-30plus-2026-12-09.csv'
  );
  assert.equal(
    buildLedgerExportFilename({ viewTab: 'settled', selectedBucket: 'all', dateIso: '2026-12-09' }),
    'scalepods-ledger-settled-all-2026-12-09.csv'
  );
});
