import type { PlanTier } from '../types/dashboard';
import type { DynamicPlanQuota } from '../../lib/planLimits';

export const PRE_DUE_VOICE_MAX_RATIO = 0.25;

export interface PlanQuota {
  invoiceLimit: number;
  voiceCallsLimit: number;
  isCustom?: boolean;
}

export const TIER_QUOTAS: Record<PlanTier, PlanQuota> = {
  free: {
    invoiceLimit: 10,
    voiceCallsLimit: 0,
  },
  basic: {
    invoiceLimit: 50,
    voiceCallsLimit: 0,
  },
  growth: {
    invoiceLimit: 300,
    voiceCallsLimit: 500,
  },
  enterprise: {
    invoiceLimit: 99999,
    voiceCallsLimit: 2500,
    isCustom: true,
  },
};

export interface QuotaUsage {
  invoicesUsed: number;
  invoiceLimit: number;
  invoicesRemaining: number;
  voiceCallsUsed: number;
  voiceCallsLimit: number;
  voiceCallsRemaining: number;
  preDueVoiceCallsUsed: number;
  preDueVoiceCallsLimit: number;
  preDueVoiceCallsRemaining: number;
  isInvoiceLimitReached: boolean;
  isVoiceLimitReached: boolean;
  isPreDueVoiceLimitReached: boolean;
  invoicePercent: number;
  voicePercent: number;
  isCustom: boolean;
}

export function calculateQuotaUsage(
  planTier: PlanTier,
  invoicesCount: number,
  voiceCallsUsed: number,
  preDueVoiceCallsUsed = 0,
  dynamicQuota?: DynamicPlanQuota | null
): QuotaUsage {
  const fallback = TIER_QUOTAS[planTier] || TIER_QUOTAS.free;
  const base: PlanQuota = {
    invoiceLimit: dynamicQuota?.invoiceLimit ?? fallback.invoiceLimit,
    voiceCallsLimit: dynamicQuota?.voiceCallsLimit ?? fallback.voiceCallsLimit,
    isCustom: dynamicQuota?.isCustom ?? fallback.isCustom,
  };
  const isCustom = Boolean(base.isCustom);

  const invoiceLimit = isCustom ? 99999 : base.invoiceLimit;
  const voiceCallsLimit = base.voiceCallsLimit;

  const invoicesUsed = invoicesCount;
  const invoicesRemaining = isCustom ? 99999 : Math.max(0, invoiceLimit - invoicesUsed);
  const isInvoiceLimitReached = !isCustom && invoicesUsed >= invoiceLimit;

  const invoicePercent = isCustom
    ? 0
    : Math.min(100, Math.round((invoicesUsed / Math.max(1, invoiceLimit)) * 100));

  const voicePercent =
    isCustom || voiceCallsLimit <= 0
      ? 0
      : Math.min(100, Math.round((voiceCallsUsed / Math.max(1, voiceCallsLimit)) * 100));

  const voiceCallsRemaining = isCustom
    ? 99999
    : Math.max(0, voiceCallsLimit - voiceCallsUsed);

  const isVoiceLimitReached = !isCustom && voiceCallsLimit > 0 && voiceCallsUsed >= voiceCallsLimit;

  const preDueVoiceCallsLimit =
    voiceCallsLimit > 0 ? Math.floor(voiceCallsLimit * PRE_DUE_VOICE_MAX_RATIO) : 0;
  const preDueVoiceCallsRemaining = isCustom
    ? 99999
    : Math.max(0, preDueVoiceCallsLimit - preDueVoiceCallsUsed);
  const isPreDueVoiceLimitReached =
    !isCustom && preDueVoiceCallsLimit > 0 && preDueVoiceCallsUsed >= preDueVoiceCallsLimit;

  return {
    invoicesUsed,
    invoiceLimit,
    invoicesRemaining,
    voiceCallsUsed,
    voiceCallsLimit,
    voiceCallsRemaining,
    preDueVoiceCallsUsed,
    preDueVoiceCallsLimit,
    preDueVoiceCallsRemaining,
    isInvoiceLimitReached,
    isVoiceLimitReached,
    isPreDueVoiceLimitReached,
    invoicePercent,
    voicePercent,
    isCustom,
  };
}
