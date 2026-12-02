import { parseOutreachDate } from '../../lib/outreachFields.mjs';
import { isSettledInvoice } from './cashForecast.mjs';

const CHANNELS = [
  { channel: 'email', name: 'Email Outreach', icon: 'Mail', prefix: 'email', altPrefix: null },
  { channel: 'whatsapp', name: 'WhatsApp Automated', icon: 'MessageSquare', prefix: 'wa', altPrefix: null },
  { channel: 'voice', name: 'AI Voice Agent', icon: 'PhoneCall', prefix: 'call', altPrefix: 'voice' },
];

const FAILED_RE = /fail|bounce|undeliver|error|reject|invalid|blocked/;
const OPENED_RE = /open|read|seen|click|connect|answer|complete|repl|respond|promis/;
const REPLIED_RE = /repl|respond|promis|answer|paid|disput/;

function roundMoney(value) {
  return Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;
}

export function createEmptyChannelTelemetry() {
  return {
    email: { sent: 0, delivered: 0, openedOrConnected: 0, replied: 0, scheduled: 0 },
    whatsapp: { sent: 0, delivered: 0, openedOrConnected: 0, replied: 0, scheduled: 0 },
    voice: { sent: 0, delivered: 0, openedOrConnected: 0, replied: 0, scheduled: 0 },
  };
}

export function extractChannelTelemetryFromRows(rows = []) {
  const stats = createEmptyChannelTelemetry();

  for (const row of rows || []) {
    if (!row || typeof row !== 'object') continue;
    const settled =
      String(row.status || '').toLowerCase().trim() === 'paid' ||
      String(row.closed || '').toLowerCase().trim() === 'yes';

    for (const def of CHANNELS) {
      let rowHadSlotReply = false;

      for (let i = 1; i <= 10; i += 1) {
        const p = def.prefix;
        const ap = def.altPrefix;
        const rawDate = row[`${p}_${i}_date`] ?? (ap ? row[`${ap}_${i}_date`] : undefined);
        const sentAt = row[`${p}_${i}_sent_at`] ?? (ap ? row[`${ap}_${i}_sent_at`] : undefined);
        const rawStatus = row[`${p}_${i}_status`] ?? (ap ? row[`${ap}_${i}_status`] : undefined);
        const rawReply = row[`${p}_${i}_reply`] ?? (ap ? row[`${ap}_${i}_reply`] : undefined);
        const recording = def.channel === 'voice'
          ? row[`call_${i}_recording_url`] ?? row[`voice_${i}_recording_url`]
          : null;

        const parsed = parseOutreachDate(rawDate);
        const status = String(rawStatus || '').trim().toLowerCase();
        const reply = String(rawReply || '').trim();
        const isFailed = FAILED_RE.test(status);
        const isSent = Boolean(
          parsed.sent ||
            sentAt ||
            recording ||
            (status && !isFailed && status !== 'scheduled' && status !== 'pending')
        );

        if (isSent) {
          stats[def.channel].sent += 1;
          if (!isFailed) {
            stats[def.channel].delivered += 1;
          }
          if (OPENED_RE.test(status) || Boolean(reply)) {
            stats[def.channel].openedOrConnected += 1;
          }
          if (REPLIED_RE.test(status) || Boolean(reply)) {
            stats[def.channel].replied += 1;
            rowHadSlotReply = true;
          }
        } else if (!settled && parsed.raw) {
          stats[def.channel].scheduled += 1;
        }
      }

      if (!rowHadSlotReply && def.channel === 'email' && String(row.email_conversation || '').trim()) {
        stats.email.replied += 1;
        if (stats.email.sent === 0) stats.email.sent = 1;
        if (stats.email.delivered === 0) stats.email.delivered = 1;
        stats.email.openedOrConnected = Math.min(stats.email.sent, stats.email.openedOrConnected + 1);
      }
      if (!rowHadSlotReply && def.channel === 'whatsapp' && String(row.wa_conversation || '').trim()) {
        stats.whatsapp.replied += 1;
        if (stats.whatsapp.sent === 0) stats.whatsapp.sent = 1;
        if (stats.whatsapp.delivered === 0) stats.whatsapp.delivered = 1;
        stats.whatsapp.openedOrConnected = Math.min(stats.whatsapp.sent, stats.whatsapp.openedOrConnected + 1);
      }
    }
  }

  return stats;
}

export function buildStageFunnelFromInvoices(invoices = []) {
  const totalCount = (invoices || []).length;
  const defs = [
    { id: 'Friendly', name: '1. Friendly', description: 'Polite reminder & 1-click Pay link' },
    { id: 'Firm', name: '2. Firm Notice', description: 'Overdue warning & structured follow-up' },
    { id: 'Escalation', name: '3. Escalation', description: 'Direct escalation & voice/priority outreach' },
    { id: 'Executive Hold', name: '4. Executive Hold', description: 'Executive review & legal hold' },
    { id: 'Done', name: '5. Settled / Done', description: 'Payment verified & closed in ledger' },
  ];

  const grouped = Object.fromEntries(defs.map((d) => [d.id, { count: 0, amount: 0 }]));

  for (const inv of invoices || []) {
    const amount = Number(inv?.amount) || 0;
    if (isSettledInvoice(inv)) {
      grouped.Done.count += 1;
      grouped.Done.amount += amount;
      continue;
    }

    const stage = String(inv?.currentStage || 'Friendly');
    if (stage === 'Firm') {
      grouped.Firm.count += 1;
      grouped.Firm.amount += amount;
    } else if (stage === 'Escalation') {
      grouped.Escalation.count += 1;
      grouped.Escalation.amount += amount;
    } else if (stage === 'Executive Hold' || stage === 'Executive/Legal Hold') {
      grouped['Executive Hold'].count += 1;
      grouped['Executive Hold'].amount += amount;
    } else {
      grouped.Friendly.count += 1;
      grouped.Friendly.amount += amount;
    }
  }

  return defs.map((d) => {
    const entry = grouped[d.id];
    const pct = totalCount > 0 ? Math.round((entry.count / totalCount) * 100) : 0;
    return {
      ...d,
      count: entry.count,
      amount: roundMoney(entry.amount),
      activePercent: entry.count > 0 ? Math.max(8, pct) : 0,
    };
  });
}

function resolveAttributionChannel(inv) {
  const deliveries = (inv?.outreachSequence?.steps || [])
    .flatMap((s) => s?.deliveries || [])
    .filter((d) => d?.sent && d?.channel);
  if (deliveries.length > 0) {
    return deliveries[deliveries.length - 1].channel;
  }
  const ch = inv?.lastTouch?.channel;
  if (ch === 'whatsapp' || ch === 'voice' || ch === 'email') return ch;
  return 'email';
}

export function buildChannelAnalytics(invoices = [], payments = [], telemetry = null) {
  const effectiveTelemetry = telemetry || createEmptyChannelTelemetry();
  const useSequenceFallback = !telemetry;

  const activeWorkflows = { email: 0, whatsapp: 0, voice: 0 };
  const recoveredByChannel = { email: 0, whatsapp: 0, voice: 0 };

  const verifiedPayments = (payments || []).filter((p) => !p?.status || p.status === 'verified');
  const paymentByInvKey = new Map();
  for (const p of verifiedPayments) {
    const amt = Number(p?.amount) || 0;
    if (amt <= 0) continue;
    if (p.invoiceId) paymentByInvKey.set(String(p.invoiceId), amt);
    if (p.invoiceNumber) paymentByInvKey.set(String(p.invoiceNumber), amt);
  }

  const countedPaymentKeys = new Set();

  for (const inv of invoices || []) {
    const settled = isSettledInvoice(inv);

    if (!settled) {
      const steps = inv?.outreachSequence?.steps || [];
      const channelsUsed = new Set();
      for (const step of steps) {
        for (const ch of step?.channels || []) {
          if (ch === 'email' || ch === 'whatsapp' || ch === 'voice') channelsUsed.add(ch);
        }
        if (useSequenceFallback) {
          for (const d of step?.deliveries || []) {
            if (!d?.channel || !effectiveTelemetry[d.channel]) continue;
            if (d.sent) {
              effectiveTelemetry[d.channel].sent += 1;
              effectiveTelemetry[d.channel].delivered += 1;
            } else {
              effectiveTelemetry[d.channel].scheduled += 1;
            }
          }
        }
      }
      if (channelsUsed.size === 0) {
        channelsUsed.add(resolveAttributionChannel(inv));
      }
      for (const ch of channelsUsed) {
        activeWorkflows[ch] += 1;
      }
      continue;
    }

    const ch = resolveAttributionChannel(inv);
    let collected = 0;
    if (inv?.id && paymentByInvKey.has(String(inv.id))) {
      collected = paymentByInvKey.get(String(inv.id));
      countedPaymentKeys.add(String(inv.id));
      if (inv.invoiceNumber) countedPaymentKeys.add(String(inv.invoiceNumber));
    } else if (inv?.invoiceNumber && paymentByInvKey.has(String(inv.invoiceNumber))) {
      collected = paymentByInvKey.get(String(inv.invoiceNumber));
      countedPaymentKeys.add(String(inv.invoiceNumber));
    } else {
      collected = Number(inv?.amount) || 0;
    }
    recoveredByChannel[ch] += collected;
  }

  for (const p of verifiedPayments) {
    const idKey = p?.invoiceId ? String(p.invoiceId) : '';
    const numKey = p?.invoiceNumber ? String(p.invoiceNumber) : '';
    if ((idKey && countedPaymentKeys.has(idKey)) || (numKey && countedPaymentKeys.has(numKey))) {
      continue;
    }
    recoveredByChannel.email += Number(p?.amount) || 0;
  }

  const channels = CHANNELS.map((def) => {
    const t = effectiveTelemetry[def.channel] || {
      sent: 0,
      delivered: 0,
      openedOrConnected: 0,
      replied: 0,
      scheduled: 0,
    };
    const touchesSent = t.sent;
    const deliveredPct = touchesSent > 0 ? Math.round((t.delivered / touchesSent) * 100) : 0;
    const openOrReadPct = touchesSent > 0 ? Math.round((t.openedOrConnected / touchesSent) * 100) : 0;
    const replyOrAnswerPct = touchesSent > 0 ? Math.round((t.replied / touchesSent) * 100) : 0;

    return {
      channel: def.channel,
      name: def.name,
      icon: def.icon,
      touchesSent,
      deliveredPct,
      openOrReadPct,
      replyOrAnswerPct,
      recoveredAmount: roundMoney(recoveredByChannel[def.channel]),
      avgResponseHours: 0,
      activeWorkflows: activeWorkflows[def.channel],
      scheduledCount: t.scheduled,
    };
  });

  const totalYield = roundMoney(channels.reduce((sum, c) => sum + c.recoveredAmount, 0));

  return { channels, totalYield };
}
