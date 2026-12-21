import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysToDate,
  buildRecoveryRow,
  buildStartTodaySchedule,
  convertExtractedCurrency,
  dueIsTodayOrPast,
  findDuplicate,
  findDuplicateStrict,
  formatDuplicateEscalationValue,
  generateSchedule,
  getScheduleStartDate,
  hasPreDueSteps,
  needsStartTodayConfirmation,
  normalizeCurrency,
  normalizeDate,
  normalizeExtracted,
  normalizePreparedBlocks,
  normalizeSequence,
  parsePaymentTermsDays,
  resolveDuplicateAction,
} from '../server/invoiceWorkflow.js';
import { convertAmountWithRates, fetchLiveRates } from '../server/fxRates.js';
import {
  computeDeterministicRisk,
  computeOverdueStatus,
  getRiskTierFromScore,
  recommendSequenceForRiskScore,
} from '../src/lib/riskScoring.mjs';

test('normalizeDate handles ISO and Indian date formats', () => {
  assert.equal(normalizeDate('2024-06-12'), '2024-06-12');
  assert.equal(normalizeDate('12/06/2024'), '2024-06-12');
  assert.equal(normalizeDate('12-06-24'), '2024-06-12');
});

test('normalizeCurrency accepts codes and symbols without assuming INR', () => {
  assert.deepEqual(normalizeCurrency('USD')?.code, 'USD');
  assert.equal(normalizeCurrency('USD')?.symbol, '$');
  assert.equal(normalizeCurrency('€')?.code, 'EUR');
  assert.equal(normalizeCurrency({ currency_code: 'AED', symbol: 'د.إ' })?.code, 'AED');
  assert.equal(normalizeCurrency('$1,200')?.code, 'USD');
  assert.equal(normalizeCurrency('unknown'), null);
});

test('normalizeExtracted keeps the currency detected on the invoice', () => {
  const extracted = normalizeExtracted({
    currency: 'USD',
    Final_Amount: 1200,
    summary: 'Invoice total $1,200',
  });

  assert.equal(extracted.currency, '$');
  assert.equal(extracted.currency_code, 'USD');
  assert.equal(extracted.overdue_amount, 1200);
});

test('normalizeExtracted falls back to the summary when currency is missing', () => {
  const extracted = normalizeExtracted({
    Final_Amount: 500,
    summary: 'Grand total €500 payable within 30 days',
  });

  assert.equal(extracted.currency, '€');
  assert.equal(extracted.currency_code, 'EUR');
});

test('normalizeExtracted leaves currency null when the document has no currency', () => {
  const extracted = normalizeExtracted({ Final_Amount: 500, summary: 'Grand total 500' });
  assert.equal(extracted.currency, null);
  assert.equal(extracted.currency_code, null);
});

test('parsePaymentTermsDays reads common credit terms', () => {
  assert.equal(parsePaymentTermsDays('Net 30'), 30);
  assert.equal(parsePaymentTermsDays('2/10 Net 30'), 30);
  assert.equal(parsePaymentTermsDays('N/60'), 60);
  assert.equal(parsePaymentTermsDays('Payment within 15 days of invoice date'), 15);
  assert.equal(parsePaymentTermsDays('Credit period: 45 days'), 45);
  assert.equal(parsePaymentTermsDays('30'), 30);
  assert.equal(parsePaymentTermsDays('Due on receipt'), 0);
  assert.equal(parsePaymentTermsDays('End of following month'), null);
  assert.equal(parsePaymentTermsDays(null), null);
});

test('due date is calculated from payment terms when the invoice has no printed due date', () => {
  const extracted = normalizeExtracted({
    transaction_date: '2024-05-01',
    payment_terms: 'Net 30',
    payment_terms_days: 30,
  });

  assert.equal(extracted.due_date, '2024-05-31');
  assert.equal(extracted.oldest_due_date, '2024-05-31');
  assert.equal(extracted.due_date_source, 'payment_terms');
  assert.equal(getScheduleStartDate({ dueDate: extracted.due_date }), '2024-06-01');
});

test('payment terms without an invoice date do not invent a due date', () => {
  const extracted = normalizeExtracted({ payment_terms: 'Net 30' });

  assert.equal(extracted.due_date, null);
  assert.equal(extracted.due_date_source, null);
});

test('an explicit due date always wins over payment terms', () => {
  const extracted = normalizeExtracted({
    transaction_date: '2024-05-01',
    due_date: '2024-05-10',
    payment_terms: 'Net 30',
  });

  assert.equal(extracted.due_date, '2024-05-10');
  assert.equal(extracted.due_date_source, 'due_date');
  assert.equal(extracted.payment_terms_days, 30);
});

test('re-normalizing a calculated draft keeps its source, but a manual override does not', () => {
  const extracted = normalizeExtracted({
    transaction_date: '2024-05-01',
    payment_terms: 'Net 30',
  });
  const again = normalizeExtracted(extracted);
  assert.equal(again.due_date, '2024-05-31');
  assert.equal(again.due_date_source, 'payment_terms');

  const overridden = normalizeExtracted({ ...extracted, due_date: '2024-06-15' });
  assert.equal(overridden.due_date, '2024-06-15');
  assert.equal(overridden.due_date_source, 'due_date');
});

test('addDaysToDate applies sequence day offsets', () => {
  assert.equal(addDaysToDate('2024-06-12', 1), '2024-06-13');
  assert.equal(addDaysToDate('2024-06-12', 10), '2024-06-22');
});

test('schedule starts the day after the due date and overrides legacy cycle starts', () => {
  assert.equal(
    getScheduleStartDate({
      dueDate: '2024-06-12',
      cycleStartedDate: '2024-01-01',
    }),
    '2024-06-13'
  );
  assert.equal(getScheduleStartDate({ cycleStartedDate: '2024-06-12' }), '2024-06-12');
});

test('first scheduled action is derived from the due date anchor', () => {
  const startDate = getScheduleStartDate({ dueDate: '2024-06-12' });
  const sequence = normalizeSequence([
    { day: 1, stage: 'Friendly', channels: ['email'], headline: 'Day 1 Reminder' },
    { day: 3, stage: 'Firm', channels: ['whatsapp', 'voice'], headline: 'Day 3 Escalation' },
  ]);
  const schedule = generateSchedule(sequence, startDate);

  assert.equal(startDate, '2024-06-13');
  assert.equal(schedule.firstStep.headline, 'Day 1 Reminder');
  assert.equal(schedule.firstStep.scheduled_date, '2024-06-13');
  assert.equal(schedule.rowDates.email_1_date, '2024-06-13');
  assert.equal(schedule.scheduledSteps[1].scheduled_date, '2024-06-15');
  assert.deepEqual(schedule.scheduledSteps[1].channels, ['whatsapp', 'voice']);
  assert.equal(schedule.rowDates.wa_1_date, '2024-06-15');
  assert.equal(schedule.rowDates.call_1_date, '2024-06-15');
});

test('generateSchedule writes channel counters and first action date', () => {
  const sequence = normalizeSequence([
    { day: 1, stage: 'Friendly', channels: ['email'], headline: 'First email' },
    { day: 3, stage: 'Firm', channels: ['wa', 'voice', 'email'], headline: 'Multi touch' },
  ]);
  const schedule = generateSchedule(sequence, '2024-06-12');

  assert.equal(schedule.firstStep.headline, 'First email');
  assert.equal(schedule.firstStep.scheduled_date, '2024-06-12');
  assert.equal(schedule.rowDates.email_1_date, '2024-06-12');
  assert.equal(schedule.rowDates.email_2_date, '2024-06-14');
  assert.equal(schedule.rowDates.wa_1_date, '2024-06-14');
  assert.equal(schedule.rowDates.call_1_date, '2024-06-14');
});

test('pre-due steps are scheduled before the due date and keep their phase', () => {
  const sequence = normalizeSequence([
    {
      day: -21,
      phase: 'before_due',
      stage: 'Pre-due',
      channels: ['email'],
      headline: '3 weeks before due date: Early payment reminder',
    },
    {
      day: -7,
      phase: 'before_due',
      stage: 'Pre-due',
      channels: ['whatsapp'],
      headline: '1 week before due date: Gentle payment heads-up',
    },
    { day: 1, stage: 'Friendly', channels: ['email'], headline: 'Day 1 Reminder' },
  ]);

  assert.deepEqual(
    sequence.map((step) => step.day),
    [-21, -7, 1]
  );
  assert.equal(sequence[0].phase, 'before_due');

  const schedule = generateSchedule(sequence, getScheduleStartDate({ dueDate: '2024-06-12' }));
  assert.deepEqual(
    schedule.scheduledSteps.map((step) => step.scheduled_date),
    ['2024-05-22', '2024-06-05', '2024-06-13']
  );
  assert.equal(schedule.rowDates.email_1_date, '2024-05-22');
  assert.equal(schedule.rowDates.wa_1_date, '2024-06-05');
  assert.equal(schedule.rowDates.email_2_date, '2024-06-13');
  assert.equal(schedule.firstStep.phase, 'before_due');
});

test('approval row stores pre-due channel dates before the due date', () => {
  const dueDate = '2026-12-16';
  const sequence = normalizeSequence([
    { day: -7, stage: 'Pre-due', channels: ['email'], headline: 'Email 1 week before' },
    { day: -5, stage: 'Pre-due', channels: ['email'], headline: 'Email 5 days before' },
    { day: -3, stage: 'Pre-due', channels: ['whatsapp'], headline: 'WhatsApp 3 days before' },
    { day: 1, stage: 'Friendly', channels: ['email'], headline: 'Day 1 Reminder' },
  ]);
  const startDate = getScheduleStartDate({ dueDate });
  const schedule = generateSchedule(sequence, startDate);
  const row = buildRecoveryRow({
    extracted: { due_date: dueDate, oldest_due_date: dueDate, overdue_amount: 100 },
    context: {},
    sequenceInfo: { source: 'Credentials' },
    schedule,
    risk: { risk_score: 50, risk_reason: 'test' },
    startDate,
  });

  assert.equal(row.cycle_started_date, '2026-12-17');
  assert.equal(row.next_action_date, '2026-12-09');
  assert.equal(row.email_1_date, '2026-12-09');
  assert.equal(row.email_2_date, '2026-12-11');
  assert.equal(row.wa_1_date, '2026-12-13');
  assert.equal(row.email_3_date, '2026-12-17');
});

test('day zero is rejected as a sequence step', () => {
  const sequence = normalizeSequence([
    { day: 0, channels: ['email'] },
    { day: -7, channels: ['email'] },
    { day: 1, channels: ['email'] },
  ]);
  assert.deepEqual(
    sequence.map((step) => step.day),
    [-7, 1]
  );
});

test('customer provided contact details override extracted values', () => {
  const extracted = normalizeExtracted(
    { email: 'extracted@example.com', phone: '9999999999', bill_no: 'INV-1', overdue_amount: '₹1,25,000' },
    { customerEmail: 'typed@example.com', customerPhone: '8888888888' }
  );

  assert.equal(extracted.email, 'typed@example.com');
  assert.equal(extracted.phone, '8888888888');
  assert.equal(extracted.overdue_amount, 125000);
});

test('buildRecoveryRow maps approval data to recovery_outreach columns', () => {
  const extracted = normalizeExtracted(
    {
      party_name: 'Acme Pvt Ltd',
      gstin: '27AABCK1234F1Z9',
      bill_no: 'INV-2024-01',
      overdue_amount: 50000,
      due_date: '2024-05-20',
      transaction_date: '2024-05-01',
      max_overdue_days: 23,
    },
    { customerEmail: 'owner@scalepods.co', customerPhone: '8888888888' }
  );
  const context = {
    userEmail: 'owner@scalepods.co',
    userTier: 'enterprise',
    customer_uid: 'cust-1',
    userCompany: 'ScalePods',
  };
  const sequenceInfo = { source: 'Credentials', tier: 'enterprise' };
  const schedule = generateSchedule(
    normalizeSequence([{ day: 1, stage: 'Friendly', channels: ['email'], headline: 'Day 1 Reminder' }]),
    '2024-06-12'
  );
  const row = buildRecoveryRow({
    extracted,
    context,
    sequenceInfo,
    schedule,
    startDate: getScheduleStartDate({ dueDate: '2024-05-20' }),
    risk: { risk_score: 72, risk_reason: 'baseline' },
  });

  assert.equal(row.gstin, '27AABCK1234F1Z9');
  assert.equal(row.bill_no, 'INV-2024-01');
  assert.equal(row.email, 'owner@scalepods.co');
  assert.equal(row.overdue_amount, '50000');
  assert.equal(row.next_action, 'Day 1 Reminder');
  assert.equal(row.next_action_date, '2024-06-12');
  assert.equal(row.cycle_started_date, '2024-05-21');
  assert.equal(row.email_1_date, '2024-06-12');
  assert.equal(row.risk_score, 72);
});

function createDuplicateSupabase(rows) {
  const queries = [];

  return {
    queries,
    from() {
      return {
        filters: [],
        select() {
          return this;
        },
        eq(column, value) {
          this.filters.push([column, value]);
          return this;
        },
        limit() {
          return this;
        },
        async maybeSingle() {
          queries.push([...this.filters]);
          const match = rows.find((row) =>
            this.filters.every(([column, value]) => String(row[column] ?? '') === String(value ?? ''))
          );
          return { data: match || null, error: null };
        },
      };
    },
  };
}

test('duplicate lookup is scoped to the logged-in account', async () => {
  const gstin = '33FDRPS0542E1ZH';
  const billNo = 'SP-758/2/26-27';
  const supabase = createDuplicateSupabase([
    {
      id: 'row-1',
      bill_no: billNo,
      gstin,
      customer_uid: 'account-a',
      customer_email: 'owner-a@example.com',
    },
  ]);
  const extracted = { bill_no: billNo, gstin };

  const ownDuplicate = await findDuplicateStrict(supabase, extracted, {
    customer_uid: 'account-a',
    userEmail: 'owner-a@example.com',
  });
  assert.equal(ownDuplicate?.id, 'row-1');

  const otherAccountDuplicate = await findDuplicateStrict(supabase, extracted, {
    customer_uid: 'account-b',
    userEmail: 'owner-b@example.com',
  });
  assert.equal(otherAccountDuplicate, null);

  assert.ok(supabase.queries.length > 0);
  assert.ok(
    supabase.queries.every((filters) =>
      filters.some(([column]) => column === 'customer_uid' || column === 'customer_email')
    ),
    'every duplicate query must include an account scope'
  );
});

test('duplicate lookup falls back to the logged-in account email', async () => {
  const supabase = createDuplicateSupabase([
    {
      id: 'row-2',
      bill_no: 'INV-100',
      gstin: '27AABCK1234F1Z9',
      customer_uid: null,
      customer_email: 'owner@example.com',
    },
  ]);

  const duplicate = await findDuplicate(
    supabase,
    { bill_no: 'INV-100', gstin: '27AABCK1234F1Z9' },
    { userEmail: '  OWNER@EXAMPLE.COM  ' }
  );

  assert.equal(duplicate?.id, 'row-2');
  assert.ok(
    supabase.queries.every((filters) =>
      filters.some(([column]) => column === 'customer_uid' || column === 'customer_email')
    )
  );
});

test('prepared browser blocks are accepted and normalized for Anthropic', () => {
  const blocks = normalizePreparedBlocks([
    { type: 'text', text: 'Invoice 123\nTotal 5000' },
    {
      type: 'image',
      mediaType: 'image/webp',
      data: 'data:image/webp;base64,UklGRiQAAABJRU5E',
    },
    { type: 'document', source: { type: 'base64', data: 'ignored' } },
  ]);

  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].type, 'text');
  assert.equal(blocks[1].type, 'image');
  assert.equal(blocks[1].source.media_type, 'image/webp');
  assert.equal(blocks[1].source.data, 'UklGRiQAAABJRU5E');
});

test('prepared blocks reject unsupported media types and empty input', () => {
  assert.equal(normalizePreparedBlocks(null), null);
  assert.equal(normalizePreparedBlocks([]), null);
  assert.equal(
    normalizePreparedBlocks([{ type: 'image', mediaType: 'application/pdf', data: 'abc' }]),
    null
  );
});

const preDueSequence = [
  { id: 'pre-due-21d-w3-0', day: -21, stage: 'Pre-due', channels: ['email'], headline: '3 weeks before' },
  { id: 'pre-due-7d-w1-0', day: -7, stage: 'Pre-due', channels: ['whatsapp'], headline: '1 week before' },
  { id: 'light-1', day: 1, stage: 'Friendly', channels: ['email'], headline: 'Day 1 Reminder' },
  { id: 'light-4', day: 4, stage: 'Friendly', channels: ['whatsapp'], headline: 'Day 4 Reminder' },
];

test('past and today due dates with pre-due steps need a start-today confirmation', () => {
  assert.equal(hasPreDueSteps(preDueSequence), true);
  assert.equal(dueIsTodayOrPast('2026-12-01', '2026-12-01'), true);
  assert.equal(dueIsTodayOrPast('2026-11-30', '2026-12-01'), true);
  assert.equal(dueIsTodayOrPast('2026-12-02', '2026-12-01'), false);
  assert.equal(needsStartTodayConfirmation('2026-12-01', preDueSequence, '2026-12-01'), true);
  assert.equal(needsStartTodayConfirmation('2026-12-02', preDueSequence, '2026-12-01'), false);
  assert.equal(
    needsStartTodayConfirmation(
      '2026-12-01',
      [{ day: 1, channels: ['email'] }],
      '2026-12-01'
    ),
    false
  );
});

test('start-today schedule drops pre-due steps and places the first touch on tomorrow', () => {
  const today = '2026-12-01';
  const tomorrow = '2026-12-02';
  const schedule = buildStartTodaySchedule(preDueSequence, today);

  assert.equal(schedule.preDueSkipped, 2);
  assert.deepEqual(
    schedule.scheduledSteps.map((step) => step.day),
    [1, 4]
  );
  assert.deepEqual(
    schedule.scheduledSteps.map((step) => step.scheduled_date),
    [tomorrow, '2026-12-05']
  );
  assert.equal(schedule.startDate, tomorrow);
  assert.equal(schedule.firstStep.scheduled_date, tomorrow);
  assert.equal(schedule.rowDates.email_1_date, tomorrow);
  assert.equal(schedule.rowDates.wa_1_date, '2026-12-05');
  assert.ok(
    Object.values(schedule.rowDates).every((date) => date >= tomorrow),
    'no generated outreach date may be in the past'
  );

  // The saved sequence is not mutated by the per-invoice override.
  assert.deepEqual(
    normalizeSequence(preDueSequence).map((step) => step.day),
    [-21, -7, 1, 4]
  );
});

test('start-today schedule rejects a sequence without post-due steps', () => {
  assert.throws(
    () => buildStartTodaySchedule([{ day: -21, channels: ['email'] }], '2026-12-01'),
    /no post-due outreach steps/
  );
});

test('start-today schedule also anchors post-due-only presets when switching sequences', () => {
  const today = '2026-12-01';
  const tomorrow = '2026-12-02';
  const moderatePreset = [
    { id: 'standard-1', day: 1, stage: 'Friendly', channels: ['email'] },
    { id: 'standard-3', day: 3, stage: 'Friendly', channels: ['whatsapp'] },
    { id: 'standard-5', day: 5, stage: 'Firm', channels: ['voice'] },
  ];
  const schedule = buildStartTodaySchedule(moderatePreset, today);
  assert.equal(schedule.preDueSkipped, 0);
  assert.equal(schedule.startDate, tomorrow);
  assert.deepEqual(
    schedule.scheduledSteps.map((step) => step.scheduled_date),
    [tomorrow, '2026-12-04', '2026-12-06']
  );
});

test('risk scoring reflects real overdue age, exposure, currency, and GSTIN history', () => {
  const today = '2026-12-01';

  const currentReliable = computeDeterministicRisk(
    {
      due_date: '2026-12-16',
      transaction_date: '2026-11-16',
      payment_terms: 'Net 30',
      overdue_amount: 45000,
      currency_code: 'INR',
      gstin: '27AABCK1234F1Z9',
      email: 'ap@acme.in',
      phone: '+91 98200 12345',
    },
    [],
    { today }
  );
  assert.ok(currentReliable.risk_score >= 85 && currentReliable.risk_score <= 97);
  assert.equal(currentReliable.risk_tier, 'reliable');
  assert.equal(currentReliable.recommended_sequence, 'light');
  assert.equal(currentReliable.overdue_days, 0);
  assert.equal(currentReliable.days_until_due, 15);

  const watchModerate = computeDeterministicRisk(
    {
      due_date: '2026-11-19',
      transaction_date: '2026-10-20',
      payment_terms: 'Net 30',
      overdue_amount: 250000,
      currency_code: 'INR',
      gstin: '27AABCK1234F1Z9',
      email: 'ap@acme.in',
      phone: '+91 98200 12345',
    },
    [],
    { today }
  );
  assert.ok(watchModerate.risk_score >= 55 && watchModerate.risk_score < 80);
  assert.equal(watchModerate.risk_tier, 'watch');
  assert.equal(watchModerate.recommended_sequence, 'standard');
  assert.equal(watchModerate.overdue_days, 12);

  const highRiskOverdue = computeDeterministicRisk(
    {
      due_date: '2026-10-20',
      overdue_amount: 650000,
      currency_code: 'INR',
      gstin: null,
      email: 'ap@risk.in',
      phone: '+91 98200 12345',
      dispute: 'yes',
    },
    [],
    { today }
  );
  assert.ok(highRiskOverdue.risk_score < 40);
  assert.equal(highRiskOverdue.risk_tier, 'high_risk');
  assert.equal(highRiskOverdue.recommended_sequence, 'intensive');

  // Repeat customers who paid promptly on prior invoices score higher than open/disputed ones
  const paidHistory = computeDeterministicRisk(
    {
      due_date: '2026-11-23',
      overdue_amount: 85000,
      currency_code: 'INR',
      gstin: '27AABCK1234F1Z9',
      email: 'ap@acme.in',
      phone: '+91 98200 12345',
      payment_terms: 'Net 30',
    },
    [
      { status: 'Paid', closed: 'yes', dispute: 'no', max_overdue_days: 4 },
      { status: 'Paid', closed: 'yes', dispute: 'no', max_overdue_days: 2 },
    ],
    { today }
  );
  const openHistory = computeDeterministicRisk(
    {
      due_date: '2026-11-23',
      overdue_amount: 85000,
      currency_code: 'INR',
      gstin: '27AABCK1234F1Z9',
      email: 'ap@acme.in',
      phone: '+91 98200 12345',
      payment_terms: 'Net 30',
    },
    [
      { status: 'Active', closed: 'no', dispute: 'yes', max_overdue_days: 48 },
    ],
    { today }
  );
  assert.ok(paidHistory.risk_score > openHistory.risk_score);

  // Non-INR invoices normalize FX exposure and do not penalize missing Indian GSTIN
  const usdInvoice = computeDeterministicRisk(
    {
      due_date: '2026-11-25',
      overdue_amount: 10000,
      currency_code: 'USD',
      gstin: null,
      email: 'ap@global.com',
      phone: '+1 415 555 0100',
      payment_terms: 'Net 30',
    },
    [],
    { today }
  );
  assert.equal(usdInvoice.inr_amount, 850000);
  assert.ok(!usdInvoice.risk_reason.includes('missing buyer GSTIN'));
});

test('risk tier and sequence recommendations map consistently across thresholds', () => {
  assert.equal(getRiskTierFromScore(80), 'reliable');
  assert.equal(recommendSequenceForRiskScore(80), 'light');
  assert.equal(getRiskTierFromScore(79), 'watch');
  assert.equal(recommendSequenceForRiskScore(79), 'standard');
  assert.equal(getRiskTierFromScore(55), 'watch');
  assert.equal(recommendSequenceForRiskScore(55), 'standard');
  assert.equal(getRiskTierFromScore(54), 'high_risk');
  assert.equal(recommendSequenceForRiskScore(54), 'intensive');

  const computed = computeOverdueStatus({ due_date: '2026-11-20' }, '2026-12-01');
  assert.equal(computed.overdueDays, 11);
  assert.equal(computed.daysUntilDue, 0);
});

test('normalizeCurrency accepts unlisted ISO 4217 codes while rejecting non-currency strings', () => {
  const nzd = normalizeCurrency('NZD');
  assert.equal(nzd?.code, 'NZD');
  assert.ok(Boolean(nzd?.symbol));

  const brl = normalizeCurrency('brl');
  assert.equal(brl?.code, 'BRL');

  assert.equal(normalizeCurrency('unknown'), null);
  assert.equal(normalizeCurrency('ZZZ'), null);
});

test('convertAmountWithRates and convertExtractedCurrency convert USD invoices to user currency', async () => {
  const rates = { USD: 1, INR: 86.5, EUR: 0.92, NZD: 1.7 };
  const direct = convertAmountWithRates(100, 'USD', 'INR', rates);
  assert.equal(direct.converted, true);
  assert.equal(direct.amount, 8650);
  assert.equal(direct.rate, 86.5);

  const extracted = normalizeExtracted({
    currency: 'USD',
    Final_Amount: 1000,
    overdue_amount: 1000,
    running_balance: 1000,
    debit: 1000,
    credit: 0,
    summary: 'Total $1,000 USD',
  });

  const converted = await convertExtractedCurrency(extracted, 'INR', { rates, rateSource: 'live' });
  assert.equal(converted.currency_code, 'INR');
  assert.equal(converted.currency, '₹');
  assert.equal(converted.overdue_amount, 86500);
  assert.equal(converted.Final_Amount, 86500);
  assert.equal(converted.original_currency_code, 'USD');
  assert.equal(converted.original_amount, 1000);
  assert.equal(converted.fx_rate, 86.5);

  const unchanged = await convertExtractedCurrency(converted, 'INR', { rates, rateSource: 'live' });
  assert.equal(unchanged.overdue_amount, 86500);

  const schedule = generateSchedule(
    normalizeSequence([{ day: 1, stage: 'Friendly', channels: ['email'], headline: 'Day 1 Reminder' }]),
    '2024-06-12'
  );
  const row = buildRecoveryRow({
    extracted: converted,
    context: { userEmail: 'owner@scalepods.co', userTier: 'growth' },
    sequenceInfo: { source: 'Credentials', tier: 'growth' },
    schedule,
    risk: { risk_score: 70, risk_reason: 'fx' },
    startDate: '2024-06-12',
  });
  assert.equal(row.overdue_amount, '86500');
  assert.equal(row.currency, 'INR');
  assert.equal('currency_code' in row, false);
  assert.equal(row.original_amount, '1000');
  assert.equal(row.original_currency, 'USD');
  assert.equal('original_currency_code' in row, false);
  assert.equal(row.fx_rate, 86.5);
});

test('fetchLiveRates reads daily USD rates from Supabase exchange_rates before external APIs', async () => {
  const calls = [];
  const fakeFetcher = async (url, init) => {
    calls.push({ url: String(url), headers: init?.headers || {} });
    return {
      ok: true,
      async json() {
        return [
          {
            base: 'USD',
            rates: { USD: 1, INR: 87.25, EUR: 0.91 },
            updated_at: '2026-12-02T01:00:00Z',
          },
        ];
      },
    };
  };

  const snapshot = await fetchLiveRates({
    forceRefresh: true,
    env: {
      SUPABASE_URL: 'https://demo.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'anon-key',
    },
    fetcher: fakeFetcher,
  });

  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.includes('/rest/v1/exchange_rates?base=eq.USD'));
  assert.equal(snapshot.source, 'live');
  assert.equal(snapshot.provider, 'supabase:exchange_rates');
  assert.equal(snapshot.rates.INR, 87.25);
  assert.equal(snapshot.updatedAt, '2026-12-02T01:00:00Z');
});

function createMutableRecoverySupabase(initialRows) {
  const rows = initialRows.map((r) => ({ ...r }));

  return {
    rows,
    from() {
      const state = {
        op: null,
        patch: null,
        filters: [],
      };
      return {
        update(patch) {
          state.op = 'update';
          state.patch = { ...patch };
          return this;
        },
        delete() {
          state.op = 'delete';
          return this;
        },
        eq(col, val) {
          state.filters.push([col, val]);
          return this;
        },
        select() {
          const matches = rows.filter((row) =>
            state.filters.every(([col, val]) => String(row[col] ?? '') === String(val ?? ''))
          );
          if (state.op === 'update') {
            matches.forEach((row) => Object.assign(row, state.patch));
            return Promise.resolve({ data: matches.map((r) => ({ ...r })), error: null });
          }
          if (state.op === 'delete') {
            const deleted = matches.map((r) => ({ ...r }));
            for (const target of matches) {
              const idx = rows.indexOf(target);
              if (idx >= 0) rows.splice(idx, 1);
            }
            return Promise.resolve({ data: deleted, error: null });
          }
          return Promise.resolve({ data: matches, error: null });
        },
      };
    },
  };
}

test('buildRecoveryRow pauses duplicate approvals and tags Escalation for Approvals tab', () => {
  const extracted = normalizeExtracted(
    {
      party_name: 'Acme Pvt Ltd',
      bill_no: 'INV-DUP-1',
      overdue_amount: 12000,
      due_date: '2026-01-10',
    },
    { customerEmail: 'owner@scalepods.co', customerPhone: '9999999999' }
  );
  const schedule = generateSchedule(
    normalizeSequence([{ day: 1, stage: 'Friendly', channels: ['email'], headline: 'Day 1 Reminder' }]),
    '2026-01-11'
  );
  const duplicate = { id: 39, bill_no: 'INV-DUP-1', gstin: '27AABCK1234F1Z9' };

  const row = buildRecoveryRow({
    extracted,
    context: { userEmail: 'owner@scalepods.co', userTier: 'free', customer_uid: 'uid-1' },
    sequenceInfo: { source: 'fallback', tier: 'free' },
    schedule,
    risk: { risk_score: 50, risk_reason: 'baseline' },
    startDate: '2026-01-11',
    duplicate,
  });

  assert.equal(row.status, 'Paused');
  assert.equal(row.pause_reason, 'Pending duplicate review in Approvals');
  assert.equal(row.Escalation, formatDuplicateEscalationValue(duplicate, extracted));
  assert.ok(row.Escalation.includes('[ref:39]'));
  assert.ok(Array.isArray(row.audit_log) && row.audit_log.length === 1);
  assert.equal(row.audit_log[0].title, 'Duplicate Invoice Sent to Approvals');
});

test('resolveDuplicateAction supports keep_both, keep_new, keep_existing, and rejects wrong account', async () => {
  const baseRows = [
    {
      id: 39,
      bill_no: 'INV-900',
      customer_uid: 'acct-1',
      customer_email: 'owner@example.com',
      status: 'Active',
      Escalation: null,
    },
    {
      id: 42,
      bill_no: 'INV-900',
      customer_uid: 'acct-1',
      customer_email: 'owner@example.com',
      status: 'Paused',
      pause_reason: 'Pending duplicate review in Approvals',
      Escalation: 'Duplicate invoice review — #INV-900 matches an existing invoice [ref:39]',
    },
  ];

  // Wrong account cannot mutate rows
  const sbDenied = createMutableRecoverySupabase(baseRows);
  await assert.rejects(
    () =>
      resolveDuplicateAction(sbDenied, {
        newInvoiceId: 42,
        existingInvoiceId: 39,
        decision: 'keep_new',
        context: { customer_uid: 'other-acct', userEmail: 'other@example.com' },
      }),
    /Could not find the uploaded duplicate invoice/
  );
  assert.equal(sbDenied.rows.length, 2);

  // keep_both keeps both rows and activates #42
  const sbKeepBoth = createMutableRecoverySupabase(baseRows);
  const resBoth = await resolveDuplicateAction(sbKeepBoth, {
    newInvoiceId: 42,
    existingInvoiceId: 39,
    decision: 'keep_both',
    context: { customer_uid: 'acct-1' },
  });
  assert.equal(resBoth.removedIds.length, 0);
  assert.equal(sbKeepBoth.rows.length, 2);
  assert.equal(sbKeepBoth.rows.find((r) => r.id === 42)?.status, 'Active');
  assert.equal(sbKeepBoth.rows.find((r) => r.id === 42)?.Escalation, null);

  // keep_new activates #42 and removes #39
  const sbKeepNew = createMutableRecoverySupabase(baseRows);
  const resNew = await resolveDuplicateAction(sbKeepNew, {
    newInvoiceId: 42,
    existingInvoiceId: 39,
    decision: 'keep_new',
    context: { customer_uid: 'acct-1' },
  });
  assert.deepEqual(resNew.removedIds, ['39']);
  assert.equal(sbKeepNew.rows.length, 1);
  assert.equal(sbKeepNew.rows[0].id, 42);
  assert.equal(sbKeepNew.rows[0].status, 'Active');
  assert.equal(sbKeepNew.rows[0].Escalation, null);
  assert.ok(
    Array.isArray(sbKeepNew.rows[0].audit_log) &&
      sbKeepNew.rows[0].audit_log.some((evt) => evt.title === 'Duplicate Resolved: Kept Uploaded Invoice')
  );

  // keep_existing removes #42 and preserves #39
  const sbKeepExisting = createMutableRecoverySupabase(baseRows);
  const resExisting = await resolveDuplicateAction(sbKeepExisting, {
    newInvoiceId: 42,
    existingInvoiceId: 39,
    decision: 'keep_existing',
    context: { userEmail: 'owner@example.com' },
  });
  assert.deepEqual(resExisting.removedIds, ['42']);
  assert.equal(sbKeepExisting.rows.length, 1);
  assert.equal(sbKeepExisting.rows[0].id, 39);
});
