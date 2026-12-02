const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function parseDate(value) {
  if (!value) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value).trim());
  if (iso) {
    const parsed = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return startOfDay(parsed);
}

function formatRangeDay(date) {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(date);
}

function roundMoney(value) {
  return Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;
}

export function isSettledInvoice(invoice) {
  return invoice?.status === 'paid' || invoice?.currentStage === 'Done';
}

export function estimateInvoiceConfidence(invoice) {
  const base = Number.isFinite(Number(invoice?.riskScore)) ? Number(invoice.riskScore) : 70;
  let score = Math.max(20, Math.min(95, Math.round(base)));

  if (invoice?.hasProofFile) {
    score = Math.min(96, score + 15);
  } else if (invoice?.status === 'promise' || invoice?.promisedDate) {
    score = Math.min(92, score + 10);
  }

  if (invoice?.hasDispute || invoice?.status === 'disputed') {
    score = Math.max(15, score - 20);
  } else if (invoice?.bucket === '60+') {
    score = Math.max(15, score - 15);
  } else if (invoice?.bucket === '30+') {
    score = Math.max(20, score - 8);
  }

  return score;
}

function resolveForecastWeekIndex(invoice, today) {
  const promised = parseDate(invoice?.promisedDate);
  if (promised) {
    const diff = Math.round((promised.getTime() - today.getTime()) / DAY_MS);
    if (diff > 27) return null;
    return Math.min(3, Math.floor(Math.max(0, diff) / 7));
  }

  const due = parseDate(invoice?.dueDate);
  if (due && due.getTime() >= today.getTime()) {
    const diff = Math.round((due.getTime() - today.getTime()) / DAY_MS);
    if (diff > 27) return null;
    return Math.min(3, Math.floor(diff / 7));
  }

  // Already overdue (or no future due date): bucket by collection readiness / ageing.
  if (invoice?.hasProofFile || invoice?.status === 'promise') return 0;
  if (invoice?.hasDispute || invoice?.status === 'disputed' || invoice?.bucket === '60+') return 3;
  if (invoice?.bucket === '30+') return 2;
  if (invoice?.bucket === '15+') return 1;
  return 0;
}

export function buildCashForecastFromLedger(invoices = [], payments = [], options = {}) {
  const now = options?.today ? parseDate(options.today) || startOfDay(new Date()) : startOfDay(new Date());
  const formatCompact =
    typeof options?.formatCompact === 'function'
      ? options.formatCompact
      : (amount) => String(roundMoney(amount));

  const windowDescriptions = [
    'Immediate 7 days',
    '8 to 14 days',
    '15 to 21 days',
    '22 to 28 days',
  ];

  const weekBuckets = windowDescriptions.map((desc, idx) => {
    const start = addDays(now, idx * 7);
    const end = addDays(start, 6);
    const labelRange = `${formatRangeDay(start)} - ${formatRangeDay(end)}`;
    return {
      weekLabel: `Week ${idx + 1} (${labelRange})`,
      dateRange: desc,
      rangeLabel: labelRange,
      projectedAmount: 0,
      weightedAmount: 0,
      confidencePct: 0,
      invoicesCount: 0,
      highPayerNames: [],
      _entries: [],
    };
  });

  const activeInvoices = (invoices || []).filter(
    (inv) => !isSettledInvoice(inv) && Number(inv?.amount) > 0
  );

  for (const inv of activeInvoices) {
    const weekIdx = resolveForecastWeekIndex(inv, now);
    if (weekIdx === null) continue;
    const amount = Number(inv.amount) || 0;
    const conf = estimateInvoiceConfidence(inv);
    const bucket = weekBuckets[weekIdx];
    bucket.projectedAmount += amount;
    bucket.weightedAmount += amount * (conf / 100);
    bucket.invoicesCount += 1;
    bucket._entries.push({
      name: inv.customerCompany || inv.customerName || inv.invoiceNumber || 'Customer',
      amount,
    });
  }

  const weeks = weekBuckets.map((bucket) => {
    const projectedAmount = roundMoney(bucket.projectedAmount);
    const weightedAmount = roundMoney(bucket.weightedAmount);
    const confidencePct =
      projectedAmount > 0 ? Math.round((weightedAmount / projectedAmount) * 100) : 0;
    const topPayers = [...bucket._entries]
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 2)
      .map((entry) => `${entry.name} (${formatCompact(entry.amount)})`);

    return {
      weekLabel: bucket.weekLabel,
      dateRange: bucket.dateRange,
      rangeLabel: bucket.rangeLabel,
      projectedAmount,
      weightedAmount,
      confidencePct,
      invoicesCount: bucket.invoicesCount,
      highPayerNames: topPayers,
    };
  });

  const totalProjectedAmount = roundMoney(weeks.reduce((sum, w) => sum + w.projectedAmount, 0));
  const weightedForecastAmount = roundMoney(weeks.reduce((sum, w) => sum + w.weightedAmount, 0));
  const totalExpectedSettlements = weeks.reduce((sum, w) => sum + w.invoicesCount, 0);
  const weightedConfidencePct =
    totalProjectedAmount > 0 ? Math.round((weightedForecastAmount / totalProjectedAmount) * 100) : 0;

  // Trailing 5 calendar months ending at `now`'s month.
  const months = [];
  const monthIndex = new Map();
  for (let offset = 4; offset >= 0; offset -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const shortLabel = new Intl.DateTimeFormat('en-US', { month: 'short' }).format(d);
    const fullLabel = new Intl.DateTimeFormat('en-US', { month: 'long' }).format(d);
    const record = {
      key,
      month: shortLabel,
      fullMonth: fullLabel,
      recovered: 0,
      dueVolume: 0,
      rate: 0,
    };
    months.push(record);
    monthIndex.set(key, record);
  }

  const verifiedPayments = (payments || []).filter((p) => !p?.status || p.status === 'verified');
  const paymentKeys = new Set(
    verifiedPayments.flatMap((p) => [p.invoiceId, p.invoiceNumber]).filter(Boolean)
  );

  let totalRecovered = 0;
  let settledCount = 0;

  for (const payment of verifiedPayments) {
    const amt = Number(payment?.amount) || 0;
    if (amt <= 0) continue;
    totalRecovered += amt;
    settledCount += 1;
    const settledDate = parseDate(payment?.settledAt) || now;
    const mKey = `${settledDate.getFullYear()}-${String(settledDate.getMonth() + 1).padStart(2, '0')}`;
    const bucket = monthIndex.get(mKey);
    if (bucket) {
      bucket.recovered += amt;
      bucket.dueVolume += amt;
    }
  }

  for (const inv of invoices || []) {
    const amt = Number(inv?.amount) || 0;
    const settled = isSettledInvoice(inv);
    if (settled) {
      if (!paymentKeys.has(inv.id) && !paymentKeys.has(inv.invoiceNumber)) {
        totalRecovered += amt;
        settledCount += 1;
        const settledDate = parseDate(inv?.promisedDate) || parseDate(inv?.dueDate) || now;
        const mKey = `${settledDate.getFullYear()}-${String(settledDate.getMonth() + 1).padStart(2, '0')}`;
        const bucket = monthIndex.get(mKey);
        if (bucket) {
          bucket.recovered += amt;
          bucket.dueVolume += amt;
        }
      }
      continue;
    }

    const dueDate = parseDate(inv?.dueDate);
    if (dueDate) {
      const mKey = `${dueDate.getFullYear()}-${String(dueDate.getMonth() + 1).padStart(2, '0')}`;
      const bucket = monthIndex.get(mKey);
      if (bucket) bucket.dueVolume += amt;
    }
  }

  const totalOpenAmount = roundMoney(activeInvoices.reduce((sum, inv) => sum + (Number(inv?.amount) || 0), 0));
  totalRecovered = roundMoney(totalRecovered);
  const portfolioCollectionPct =
    totalRecovered + totalOpenAmount > 0
      ? Number(((totalRecovered / (totalRecovered + totalOpenAmount)) * 100).toFixed(1))
      : 0;

  const monthlyHistory = months.map((m) => {
    const recovered = roundMoney(m.recovered);
    const dueVolume = roundMoney(m.dueVolume);
    const rate =
      dueVolume > 0
        ? Math.min(100, Number(((recovered / dueVolume) * 100).toFixed(1)))
        : 0;
    return {
      key: m.key,
      month: m.month,
      fullMonth: m.fullMonth,
      recovered,
      rate,
    };
  });

  const peakMonth = monthlyHistory.reduce(
    (best, current) => (current.recovered > best.recovered ? current : best),
    monthlyHistory[monthlyHistory.length - 1]
  );

  return {
    weeks,
    totalProjectedAmount,
    weightedForecastAmount,
    totalExpectedSettlements,
    weightedConfidencePct,
    monthlyHistory,
    peakMonth,
    totalRecovered,
    totalOpenAmount,
    settledCount,
    totalInvoicesCount: (invoices || []).length,
    portfolioCollectionPct,
  };
}
