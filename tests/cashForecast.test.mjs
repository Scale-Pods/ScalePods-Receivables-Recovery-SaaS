import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCashForecastFromLedger,
  estimateInvoiceConfidence,
} from '../src/dashboard/utils/cashForecast.mjs';

test('buildCashForecastFromLedger returns zeroed rolling windows on an empty ledger', () => {
  const result = buildCashForecastFromLedger([], [], { today: '2026-12-02' });

  assert.equal(result.weeks.length, 4);
  assert.equal(result.totalProjectedAmount, 0);
  assert.equal(result.weightedForecastAmount, 0);
  assert.equal(result.totalExpectedSettlements, 0);
  assert.equal(result.weightedConfidencePct, 0);
  assert.equal(result.peakMonth.recovered, 0);
  assert.equal(result.portfolioCollectionPct, 0);
  assert.equal(result.monthlyHistory.length, 5);
  assert.deepEqual(
    result.monthlyHistory.map((m) => m.month),
    ['Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  );
});

test('buildCashForecastFromLedger buckets open invoices by promises, due dates, and ageing, while aggregating real monthly collections', () => {
  const invoices = [
    {
      id: '1',
      invoiceNumber: 'INV-1',
      customerCompany: 'Acme Global',
      amount: 100000,
      dueDate: '2026-12-04',
      status: 'promise',
      promisedDate: '2026-12-05',
      riskScore: 80,
      bucket: 'early',
      currentStage: 'Friendly',
    },
    {
      id: '2',
      invoiceNumber: 'INV-2',
      customerCompany: 'Beta Corp',
      amount: 50000,
      dueDate: '2026-11-10',
      status: 'active',
      riskScore: 60,
      bucket: '15+',
      currentStage: 'Firm',
    },
    {
      id: '3',
      invoiceNumber: 'INV-3',
      customerCompany: 'Gamma Disputed',
      amount: 80000,
      dueDate: '2026-09-20',
      status: 'disputed',
      hasDispute: true,
      riskScore: 40,
      bucket: '60+',
      currentStage: 'Escalation',
    },
    {
      id: '4',
      invoiceNumber: 'INV-4',
      customerCompany: 'Naina Impex',
      amount: 120000,
      dueDate: '2026-09-10',
      promisedDate: '2026-11-25',
      status: 'paid',
      riskScore: 42,
      bucket: 'early',
      currentStage: 'Done',
    },
  ];

  const payments = [
    {
      id: 'pay-4',
      invoiceId: '4',
      invoiceNumber: 'INV-4',
      amount: 120000,
      status: 'verified',
      settledAt: '2026-11-25T15:56:31.520Z',
    },
  ];

  const summary = buildCashForecastFromLedger(invoices, payments, {
    today: '2026-12-02',
    formatCompact: (amt) => `$${Math.round(amt / 1000)}k`,
  });

  // Settled invoice is excluded from future forecast
  assert.equal(summary.totalProjectedAmount, 230000);
  assert.equal(summary.totalExpectedSettlements, 3);

  // Week 1 has Acme Global (promise in 3 days, risk 80 + 10 = 90%)
  assert.equal(summary.weeks[0].projectedAmount, 100000);
  assert.equal(summary.weeks[0].confidencePct, 90);
  assert.deepEqual(summary.weeks[0].highPayerNames, ['Acme Global ($100k)']);

  // Week 2 has Beta Corp (15+ overdue)
  assert.equal(summary.weeks[1].projectedAmount, 50000);
  assert.equal(summary.weeks[1].confidencePct, 60);

  // Week 4 has Gamma Disputed (60+ & disputed: risk 40 - 20 = 20%)
  assert.equal(summary.weeks[3].projectedAmount, 80000);
  assert.equal(summary.weeks[3].confidencePct, 20);

  // Real monthly recovery captures Nov payment cleanly without double counting
  const nov = summary.monthlyHistory.find((m) => m.key === '2026-11');
  assert.equal(nov?.recovered, 120000);
  assert.equal(summary.peakMonth.key, '2026-11');
  assert.equal(summary.totalRecovered, 120000);
  assert.equal(summary.settledCount, 1);
  assert.equal(summary.totalInvoicesCount, 4);
  assert.equal(estimateInvoiceConfidence({ riskScore: 80, hasProofFile: true }), 95);
});
