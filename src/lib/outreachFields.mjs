/** Column prefixes used by recovery_outreach for each outreach channel. */
export const CHANNEL_PREFIXES = Object.freeze({
  email: 'email',
  whatsapp: 'wa',
  voice: 'call',
});

/**
 * Reads a saved outreach date cell. Automation may overwrite the date column
 * with a marker such as "date- done 2026-11-27 - Done", so we tolerate both a
 * plain ISO date and a human-readable completion marker.
 */
export function parseOutreachDate(value) {
  const raw = value === null || value === undefined ? '' : String(value).trim();
  if (!raw) return { raw: '', sent: false, date: '' };

  const match = raw.match(/\d{4}-\d{1,2}-\d{1,2}/);
  let date = '';
  if (match) {
    const [year, month, day] = match[0].split('-');
    date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  }

  return { raw, sent: /\bdone\b/i.test(raw), date };
}

/**
 * Collects the saved content/date pair for every channel attached to one
 * cadence step. `counts` is mutated so the nth email/WA/call lookup stays
 * correct across the whole sequence.
 */
export function collectStepDeliveries(row, channels, counts) {
  const deliveries = [];

  for (const channel of channels || []) {
    const prefix = CHANNEL_PREFIXES[channel];
    if (!prefix) continue;

    counts[channel] = (counts[channel] || 0) + 1;
    const index = Math.min(counts[channel], 10);
    const rawDate = row?.[`${prefix}_${index}_date`];
    const rawContent =
      row?.[`${prefix}_${index}_content`] ??
      row?.[`${prefix}_${index}_html`] ??
      '';
    const parsedDate = parseOutreachDate(rawDate);
    const contentHtml = rawContent === null || rawContent === undefined ? '' : String(rawContent);

    if (!parsedDate.raw && !contentHtml) continue;

    deliveries.push({
      channel,
      index,
      rawDate: parsedDate.raw,
      sentDate: parsedDate.date,
      sent: parsedDate.sent,
      contentHtml,
      recordingUrl:
        channel === 'voice'
          ? String(
              row?.[`call_${index}_recording_url`] ??
                row?.[`voice_${index}_recording_url`] ??
                ''
            ).trim()
          : '',
    });
  }

  return deliveries;
}

/**
 * Parses the AI call report stored in call_N_content into display fields.
 * Supports both plain text reports and HTML-wrapped versions of the same.
 */
export function parseCallReport(content) {
  const raw = String(content || '');
  if (!raw.trim()) return null;

  let text = raw;
  if (/<html[\s>]/i.test(raw)) {
    text = raw
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|h\d|li)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&');
  }

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const getSection = (label) => {
    const start = lines.findIndex((line) => new RegExp(`^${label}\\s*:`, 'i').test(line));
    if (start < 0) return '';
    const first = lines[start].replace(new RegExp(`^${label}\\s*:\\s*`, 'i'), '').trim();
    const parts = [first];
    for (let i = start + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^[A-Za-z][A-Za-z ]{2,30}:\s/.test(line)) break;
      parts.push(line);
    }
    return parts.join('\n').trim();
  };

  const statusRaw = getSection('Status');
  const status = /^(undefined|null|none|-)$/i.test(statusRaw) ? '' : statusRaw;
  const summary = getSection('Summary');
  const recordingUrl =
    getSection('Recording') || text.match(/https?:\/\/[^\s<>"']+\.wav/i)?.[0] || '';
  const promisedDate = getSection('Promised date');

  const transcript = [];
  for (const line of lines) {
    const m = line.match(/^\[([^\]]+)\]\s*(Customer|Agent|Debtor|Caller|Sia|Assistant)\s*:\s*(.*)$/i);
    if (m) transcript.push({ time: m[1].trim(), speaker: m[2].trim(), text: m[3].trim() });
  }

  if (!status && !summary && !recordingUrl && !promisedDate && !transcript.length) return null;
  return { status, summary, recordingUrl, promisedDate, transcript };
}
