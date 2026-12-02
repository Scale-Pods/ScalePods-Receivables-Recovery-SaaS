import type { ChannelPerformance, Invoice, PaymentRecord } from '../types/dashboard';

export interface ChannelTelemetryEntry {
  sent: number;
  delivered: number;
  openedOrConnected: number;
  replied: number;
  scheduled: number;
}

export interface ChannelTelemetryMap {
  email: ChannelTelemetryEntry;
  whatsapp: ChannelTelemetryEntry;
  voice: ChannelTelemetryEntry;
}

export interface StageFunnelMetric {
  id: string;
  name: string;
  description: string;
  count: number;
  amount: number;
  activePercent: number;
}

export interface LiveChannelMetric extends ChannelPerformance {
  scheduledCount: number;
}

export function createEmptyChannelTelemetry(): ChannelTelemetryMap;
export function extractChannelTelemetryFromRows(rows: any[]): ChannelTelemetryMap;
export function buildStageFunnelFromInvoices(invoices: Invoice[]): StageFunnelMetric[];
export function buildChannelAnalytics(
  invoices: Invoice[],
  payments: PaymentRecord[],
  telemetry?: ChannelTelemetryMap | null
): {
  channels: LiveChannelMetric[];
  totalYield: number;
};
