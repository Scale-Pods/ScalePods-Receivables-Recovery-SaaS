const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/i;

const FX_TO_INR = {
  INR: 1,
  USD: 85,
  EUR: 92,
  GBP: 108,
  AED: 23.1,
  SAR: 22.6,
  SGD: 63.5,
  AUD: 55.5,
  CAD: 61.2,
  CHF: 96.5,
  HKD: 10.9,
  MYR: 19.2,
  JPY: 0.56,
  CNY: 11.8,
};

const SYMBOL_TO_CODE = {
  '₹': 'INR',
  '$': 'USD',
  '€': 'EUR',
  '£': 'GBP',
  'د.إ': 'AED',
  '﷼': 'SAR',
  'S$': 'SGD',
  'A$': 'AUD',
  'C$': 'CAD',
  '¥': 'JPY',
  'CN¥': 'CNY',
  Fr: 'CHF',
  'HK$': 'HKD',
  RM: 'MYR',
};

function asCleanText(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text && text.toLowerCase() !== 'null' ? text : null;
}

export function todayInKolkataIso() {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const match = parts.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  } catch {
    // Fallback to UTC date if Intl timeZone is unavailable.
  }
  return new Date().toISOString().slice(0, 10);
}

function normalizeIsoDate(value) {
  const str = asCleanText(value);
  if (!str) return null;
  const iso = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!iso) return null;
  return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
}

export function clampRiskScore(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 74;
  return Math.max(12, Math.min(97, Math.round(num)));
}

/**
 * Thresholds aligned across Ledger, Explainer Modal, and Sequence recommendations:
 * - 80-100: reliable -> Light sequence
 * - 55-79:  watch    -> Moderate (standard) sequence
 * - 0-54:   high_risk -> Extreme (intensive) sequence
 */
export function getRiskTierFromScore(score) {
  const numeric = Number(score);
  if (!Number.isFinite(numeric)) return 'watch';
  if (numeric >= 80) return 'reliable';
  if (numeric >= 55) return 'watch';
  return 'high_risk';
}

export function recommendSequenceForRiskScore(score) {
  const numeric = Number(score);
  if (!Number.isFinite(numeric)) return 'standard';
  if (numeric >= 80) return 'light';
  if (numeric >= 55) return 'standard';
  return 'intensive';
}

export function resolveCurrencyCode(currencyCode, currencySymbol) {
  const code = asCleanText(currencyCode)?.toUpperCase();
  if (code && FX_TO_INR[code]) return code;
  const symbol = asCleanText(currencySymbol);
  if (symbol && SYMBOL_TO_CODE[symbol]) return SYMBOL_TO_CODE[symbol];
  if (symbol && FX_TO_INR[symbol.toUpperCase()]) return symbol.toUpperCase();
  return 'INR';
}

export function normalizeAmountToInr(amount, currencyCode, currencySymbol) {
  const num = Number(amount || 0);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const code = resolveCurrencyCode(currencyCode, currencySymbol);
  const rate = FX_TO_INR[code] ?? 1;
  return Math.round(num * rate);
}

export function computeOverdueStatus(extracted, todayIso = todayInKolkataIso()) {
  const dueDate = normalizeIsoDate(extracted?.due_date ?? extracted?.oldest_due_date);
  const today = normalizeIsoDate(todayIso) || todayInKolkataIso();

  if (dueDate) {
    const dueMs = Date.parse(`${dueDate}T00:00:00Z`);
    const todayMs = Date.parse(`${today}T00:00:00Z`);
    if (Number.isFinite(dueMs) && Number.isFinite(todayMs)) {
      const diffDays = Math.floor((todayMs - dueMs) / 86400000);
      return {
        dueDate,
        overdueDays: Math.max(0, diffDays),
        daysUntilDue: diffDays < 0 ? Math.abs(diffDays) : 0,
      };
    }
  }

  const explicitOverdue = Number(extracted?.max_overdue_days);
  if (Number.isFinite(explicitOverdue) && explicitOverdue > 0) {
    return {
      dueDate: null,
      overdueDays: Math.round(explicitOverdue),
      daysUntilDue: 0,
    };
  }

  return {
    dueDate: null,
    overdueDays: 0,
    daysUntilDue: 0,
  };
}

function computeOverdueAdjustment(overdueDays, daysUntilDue, hasDueDate) {
  if (overdueDays <= 0) {
    if (!hasDueDate) {
      return { points: -6, detail: 'missing due date' };
    }
    if (daysUntilDue >= 15) return { points: 9, detail: `due in ${daysUntilDue} days` };
    if (daysUntilDue >= 5) return { points: 6, detail: `due in ${daysUntilDue} days` };
    if (daysUntilDue >= 1) return { points: 3, detail: `due in ${daysUntilDue} day(s)` };
    return { points: 0, detail: 'due today' };
  }

  let penalty = 0;
  if (overdueDays <= 7) {
    penalty = 3 + overdueDays;
  } else if (overdueDays <= 15) {
    penalty = 10 + Math.round((overdueDays - 7) * 1.125);
  } else if (overdueDays <= 30) {
    penalty = 19 + Math.round((overdueDays - 15) * 0.933);
  } else if (overdueDays <= 60) {
    penalty = 33 + Math.round((overdueDays - 30) * 0.6);
  } else if (overdueDays <= 90) {
    penalty = 51 + Math.round((overdueDays - 60) * 0.4);
  } else {
    penalty = 63 + Math.min(12, Math.round((overdueDays - 90) * 0.2));
  }

  return {
    points: -penalty,
    detail: `${overdueDays} day${overdueDays === 1 ? '' : 's'} overdue`,
  };
}

function computeExposureAdjustment(amount, currencyCode, currencySymbol) {
  const raw = Number(amount || 0);
  if (!Number.isFinite(raw) || raw <= 0) {
    return { points: -4, inrAmount: 0, detail: 'missing payable amount' };
  }

  const code = resolveCurrencyCode(currencyCode, currencySymbol);
  const inrAmount = normalizeAmountToInr(raw, code, currencySymbol);
  const formatted = `${code} ${Math.round(raw).toLocaleString('en-IN')}`;

  if (inrAmount < 15000) {
    return { points: 3, inrAmount, detail: null };
  }
  if (inrAmount < 100000) {
    return { points: 0, inrAmount, detail: null };
  }
  if (inrAmount < 500000) {
    const penalty = 2 + Math.round(((inrAmount - 100000) / 400000) * 3);
    return { points: -penalty, inrAmount, detail: `material exposure (${formatted})` };
  }
  if (inrAmount < 2000000) {
    const penalty = 6 + Math.round(((inrAmount - 500000) / 1500000) * 3);
    return { points: -penalty, inrAmount, detail: `high exposure (${formatted})` };
  }
  return { points: -11, inrAmount, detail: `concentrated exposure (${formatted})` };
}

function buildRiskReason(score, factors) {
  const tierLabel = score >= 80 ? 'Low risk' : score >= 55 ? 'Moderate risk' : 'High risk';
  const sorted = [...factors]
    .filter((factor) => factor.detail)
    .sort((a, b) => Math.abs(b.points) - Math.abs(a.points));

  if (!sorted.length) {
    return `${tierLabel} (${score}/100): balanced invoice profile with standard recovery signals.`;
  }

  const summary = sorted
    .slice(0, 3)
    .map((factor) => factor.detail)
    .join('; ');
  const sentence = `${tierLabel} (${score}/100): ${summary}.`;
  return sentence.length <= 180 ? sentence : `${sentence.slice(0, 177)}...`;
}

export function computeDeterministicRisk(extracted, history = [], options = {}) {
  const today = normalizeIsoDate(options?.today) || todayInKolkataIso();
  const { dueDate, overdueDays, daysUntilDue } = computeOverdueStatus(extracted, today);
  const factors = [];
  let score = 78;

  // 1. Overdue / Due-date timing
  const overdueAdj = computeOverdueAdjustment(overdueDays, daysUntilDue, Boolean(dueDate));
  score += overdueAdj.points;
  factors.push({ label: 'Timing', ...overdueAdj });

  // 2. Currency-normalized financial exposure
  const amount = Number(
    extracted?.overdue_amount ?? extracted?.Final_Amount ?? extracted?.running_balance ?? 0
  );
  const currencyCode = resolveCurrencyCode(extracted?.currency_code, extracted?.currency);
  const exposureAdj = computeExposureAdjustment(amount, currencyCode, extracted?.currency);
  score += exposureAdj.points;
  if (exposureAdj.detail) {
    factors.push({ label: 'Exposure', points: exposureAdj.points, detail: exposureAdj.detail });
  }

  // 3. Dispute & Sentiment signals
  if (String(extracted?.dispute || '').toLowerCase().trim() === 'yes') {
    score -= 22;
    factors.push({ label: 'Dispute', points: -22, detail: 'active dispute flagged' });
  }

  const sentiment = String(extracted?.sentiment || '').toLowerCase().trim();
  const sentimentScore = Number(extracted?.sentiment_score);
  if (
    ['negative', 'urgent', 'evasive', 'angry', 'hostile'].includes(sentiment) ||
    (Number.isFinite(sentimentScore) && extracted?.sentiment_score !== null && sentimentScore < 0)
  ) {
    score -= 10;
    factors.push({
      label: 'Sentiment',
      points: -10,
      detail: sentiment ? `adverse debtor sentiment (${sentiment})` : 'adverse debtor sentiment',
    });
  } else if (
    ['positive', 'cooperative', 'promising'].includes(sentiment) ||
    (Number.isFinite(sentimentScore) && sentimentScore >= 70)
  ) {
    score += 5;
    factors.push({ label: 'Sentiment', points: 5, detail: 'cooperative debtor response' });
  }

  // 4. Buyer verification (GSTIN for INR invoices) & Contact completeness
  const gstin = asCleanText(extracted?.gstin);
  if (gstin) {
    if (GSTIN_REGEX.test(gstin)) {
      score += 4;
      factors.push({ label: 'GSTIN', points: 4, detail: 'valid GSTIN' });
    } else {
      score += 1;
    }
  } else if (currencyCode === 'INR') {
    score -= 5;
    factors.push({ label: 'GSTIN', points: -5, detail: 'missing buyer GSTIN' });
  }

  const hasEmail = Boolean(asCleanText(extracted?.email ?? extracted?.customer_email));
  const hasPhone = Boolean(asCleanText(extracted?.phone));
  if (hasEmail && hasPhone) {
    score += 3;
    factors.push({ label: 'Contacts', points: 3, detail: 'email & phone verified' });
  } else if (!hasEmail && !hasPhone) {
    score -= 8;
    factors.push({ label: 'Contacts', points: -8, detail: 'missing email and phone' });
  } else {
    score -= 2;
    factors.push({
      label: 'Contacts',
      points: -2,
      detail: hasEmail ? 'missing phone contact' : 'missing email contact',
    });
  }

  const hasTerms =
    Boolean(asCleanText(extracted?.payment_terms)) ||
    (extracted?.payment_terms_days !== null && extracted?.payment_terms_days !== undefined) ||
    Boolean(normalizeIsoDate(extracted?.transaction_date) && dueDate);
  if (hasTerms) {
    score += 2;
  } else {
    score -= 2;
  }

  // 5. Historical GSTIN repayment track record (rewards paid accounts, penalizes open/disputed)
  const records = Array.isArray(history) ? history : [];
  if (records.length > 0) {
    const paidRows = records.filter(
      (row) =>
        ['paid', 'closed'].includes(String(row?.status || '').toLowerCase().trim()) ||
        String(row?.closed || '').toLowerCase().trim() === 'yes'
    );
    const openRows = records.filter(
      (row) =>
        !['paid', 'closed'].includes(String(row?.status || '').toLowerCase().trim()) &&
        String(row?.closed || '').toLowerCase().trim() !== 'yes'
    );
    const disputedCount = records.filter(
      (row) => String(row?.dispute || '').toLowerCase().trim() === 'yes'
    ).length;
    const overdueValues = records
      .map((row) => Number(row?.max_overdue_days || 0))
      .filter((val) => Number.isFinite(val) && val >= 0);
    const worstOverdue = overdueValues.reduce((max, val) => Math.max(max, val), 0);
    const avgOverdue = overdueValues.length
      ? overdueValues.reduce((sum, val) => sum + val, 0) / overdueValues.length
      : 0;

    if (paidRows.length > 0 && openRows.length === 0 && disputedCount === 0) {
      if (avgOverdue <= 10) {
        const boost = Math.min(10, 4 + paidRows.length * 2);
        score += boost;
        factors.push({
          label: 'History',
          points: boost,
          detail: `${paidRows.length} prior invoice(s) paid promptly`,
        });
      } else if (avgOverdue <= 25) {
        score += 3;
        factors.push({
          label: 'History',
          points: 3,
          detail: `${paidRows.length} prior invoice(s) settled`,
        });
      } else {
        score -= 2;
        factors.push({
          label: 'History',
          points: -2,
          detail: `prior settlements averaged ${Math.round(avgOverdue)}d late`,
        });
      }
    } else {
      if (openRows.length > 0) {
        const openPenalty = Math.min(12, openRows.length * 4);
        score -= openPenalty;
        factors.push({
          label: 'Open History',
          points: -openPenalty,
          detail: `${openRows.length} open GSTIN invoice(s)`,
        });
      }
      if (paidRows.length > 0) {
        const paidBoost = Math.min(4, paidRows.length);
        score += paidBoost;
      }
    }

    if (disputedCount > 0) {
      const dispPenalty = Math.min(18, 10 + disputedCount * 4);
      score -= dispPenalty;
      factors.push({
        label: 'Prior Disputes',
        points: -dispPenalty,
        detail: `${disputedCount} prior GSTIN dispute(s)`,
      });
    }

    if (worstOverdue >= 60) {
      score -= 10;
      factors.push({
        label: 'Past Peak Overdue',
        points: -10,
        detail: `prior overdue peak ${worstOverdue}d`,
      });
    } else if (worstOverdue >= 30) {
      score -= 6;
      factors.push({
        label: 'Past Peak Overdue',
        points: -6,
        detail: `prior overdue peak ${worstOverdue}d`,
      });
    }
  }

  const finalScore = clampRiskScore(score);
  return {
    risk_score: finalScore,
    risk_tier: getRiskTierFromScore(finalScore),
    recommended_sequence: recommendSequenceForRiskScore(finalScore),
    risk_reason: buildRiskReason(finalScore, factors),
    overdue_days: overdueDays,
    days_until_due: daysUntilDue,
    inr_amount: exposureAdj.inrAmount,
    factors,
  };
}
