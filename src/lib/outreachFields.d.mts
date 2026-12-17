export type OutreachChannel = 'email' | 'whatsapp' | 'voice';

export interface OutreachDateInfo {
  raw: string;
  sent: boolean;
  date: string;
}

export interface OutreachDeliveryFields {
  channel: OutreachChannel;
  index: number;
  rawDate: string;
  sentDate: string;
  sent: boolean;
  contentHtml: string;
  recordingUrl: string;
}

export interface CallReportLine {
  time: string;
  speaker: string;
  text: string;
}

export interface CallReport {
  status: string;
  summary: string;
  recordingUrl: string;
  promisedDate: string;
  transcript: CallReportLine[];
}

export const CHANNEL_PREFIXES: Readonly<Record<OutreachChannel, string>>;

export function parseOutreachDate(value: unknown): OutreachDateInfo;

export function collectStepDeliveries(
  row: unknown,
  channels: readonly OutreachChannel[],
  counts: Record<OutreachChannel, number>
): OutreachDeliveryFields[];

export function parseCallReport(content: unknown): CallReport | null;
