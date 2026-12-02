import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChannelAnalytics,
  buildStageFunnelFromInvoices,
  extractChannelTelemetryFromRows,
} from '../src/dashboard/utils/pipelineAnalytics.mjs';

test('extractChannelTelemetryFromRows reads sent, scheduled, opened, and reply columns accurately', () => {
  const rows = [
    {
      id: 33,
      status: 'Active',
      closed: 'no',
      email_1_date: '2026-11-27 - Done',
      email_1_status: 'sent',
      email_1_sent_at: '2026-11-27T08:44:10.273Z',
      email_2_date: '2026-12-06',
      wa_1_date: '2026-12-02',
      call_1_date: '2026-12-10',
    },
    {
      id: 34,
      status: 'Paid',
      closed: 'yes',
      wa_1_date: '2026-11-23 - Done',
      wa_1_status: 'read',
      wa_1_reply: 'Paid via NEFT today',
    },
  ];

  const telemetry = extractChannelTelemetryFromRows(rows);

  assert.equal(telemetry.email.sent, 1);
  assert.equal(telemetry.email.delivered, 1);
  assert.equal(telemetry.email.scheduled, 1);
  assert.equal(telemetry.whatsapp.sent, 1);
  assert.equal(telemetry.whatsapp.openedOrConnected, 1);
  assert.equal(telemetry.whatsapp.replied, 1);
  assert.equal(telemetry.whatsapp.scheduled, 1);
  assert.equal(telemetry.voice.sent, 0);
  assert.equal(telemetry.voice.scheduled, 1);
});

test('buildStageFunnelFromInvoices and buildChannelAnalytics aggregate live ledger stages and channel yields', () => {
  const invoices = [
    { id: '1', invoiceNumber: 'INV-1', amount: 50000, status: 'active', currentStage: 'Friendly', lastTouch: { channel: 'email' } },
    { id: '2', invoiceNumber: 'INV-2', amount: 75000, status: 'active', currentStage: 'Firm', lastTouch: { channel: 'whatsapp' } },
    { id: '3', invoiceNumber: 'INV-3', amount: 120000, status: 'paid', currentStage: 'Done', lastTouch: { channel: 'whatsapp' } },
  ];
  const payments = [
    { id: 'pay-3', invoiceId: '3', invoiceNumber: 'INV-3', amount: 120000, status: 'verified' },
  ];

  const funnel = buildStageFunnelFromInvoices(invoices);
  assert.equal(funnel.find((s) => s.id === 'Friendly')?.count, 1);
  assert.equal(funnel.find((s) => s.id === 'Friendly')?.amount, 50000);
  assert.equal(funnel.find((s) => s.id === 'Firm')?.count, 1);
  assert.equal(funnel.find((s) => s.id === 'Done')?.count, 1);
  assert.equal(funnel.find((s) => s.id === 'Done')?.amount, 120000);
  assert.equal(funnel.find((s) => s.id === 'Escalation')?.count, 0);

  const telemetry = {
    email: { sent: 2, delivered: 2, openedOrConnected: 1, replied: 0, scheduled: 3 },
    whatsapp: { sent: 4, delivered: 4, openedOrConnected: 3, replied: 2, scheduled: 1 },
    voice: { sent: 0, delivered: 0, openedOrConnected: 0, replied: 0, scheduled: 2 },
  };
  const { channels, totalYield } = buildChannelAnalytics(invoices, payments, telemetry);
  assert.equal(totalYield, 120000);
  const wa = channels.find((c) => c.channel === 'whatsapp');
  assert.equal(wa?.touchesSent, 4);
  assert.equal(wa?.deliveredPct, 100);
  assert.equal(wa?.openOrReadPct, 75);
  assert.equal(wa?.replyOrAnswerPct, 50);
  assert.equal(wa?.recoveredAmount, 120000);
  assert.equal(wa?.scheduledCount, 1);
  assert.equal(wa?.activeWorkflows, 1);
});
