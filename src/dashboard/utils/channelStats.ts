import type { ChannelTelemetryMap } from "./pipelineAnalytics.mjs";
import type { ChannelType, PlanTier } from "../types/dashboard";
import {
  fallbackCapabilities,
  type SequenceCapabilities,
} from "../../lib/sequencePresets";

export const CHANNEL_ORDER: ChannelType[] = ["email", "whatsapp", "voice"];

export const CHANNEL_LABELS: Record<ChannelType, string> = {
  email: "Email",
  whatsapp: "WhatsApp",
  voice: "Call",
};

export interface ChannelUsageStat {
  key: ChannelType;
  label: string;
  sent: number;
  delivered: number;
  engaged: number;
  scheduled: number;
  enabled: boolean;
}

/** Resolve DB-backed capabilities when provided, otherwise use tier defaults. */
export function resolveChannelCapabilities(
  planTier: PlanTier,
  capabilities?: SequenceCapabilities | null,
): SequenceCapabilities {
  return capabilities ?? fallbackCapabilities(planTier);
}

export function buildChannelUsageStats(
  telemetry: ChannelTelemetryMap | null | undefined,
  planTier: PlanTier,
  capabilities?: SequenceCapabilities | null,
): ChannelUsageStat[] {
  const caps = resolveChannelCapabilities(planTier, capabilities);

  return CHANNEL_ORDER.map((key) => {
    const entry = telemetry?.[key];
    return {
      key,
      label: CHANNEL_LABELS[key],
      sent: entry?.sent ?? 0,
      delivered: entry?.delivered ?? 0,
      engaged: entry?.replied ?? 0,
      scheduled: entry?.scheduled ?? 0,
      enabled: caps.channels[key],
    };
  });
}

export function enabledChannelStats(
  stats: ChannelUsageStat[],
): ChannelUsageStat[] {
  return stats.filter((stat) => stat.enabled);
}

export function lockedChannelStats(
  stats: ChannelUsageStat[],
): ChannelUsageStat[] {
  return stats.filter((stat) => !stat.enabled);
}

export function formatChannelLabels(stats: ChannelUsageStat[]): string {
  if (stats.length === 0) return "No channels";
  return stats.map((stat) => stat.label).join(" • ");
}
