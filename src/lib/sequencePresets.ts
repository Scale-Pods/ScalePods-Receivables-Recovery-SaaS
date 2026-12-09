import { Flame, Mail, Sparkles, type LucideIcon } from 'lucide-react';
import type { PlanTier } from '../dashboard/types/dashboard';
import type { PlanLimitRow } from './planLimits';

export type SequenceChannel = 'email' | 'whatsapp' | 'voice';
export type SequenceType = 'light' | 'standard' | 'intensive' | 'custom';
export type SequencePresetId = Exclude<SequenceType, 'custom'>;

export interface SequenceDayStep {
  id: string;
  /** Positive days are overdue days; negative days fall before the due date. */
  day: number;
  phase?: 'before_due' | 'after_due';
  stage: string;
  channels: SequenceChannel[];
  tone: 'Friendly' | 'Firm' | 'Priority' | 'Urgent' | 'Human Review';
  headline: string;
  copyPreview: string;
  voiceScript?: string;
  triggerRules: string[];
}

export interface SequenceTemplateStep {
  id: string;
  day: number;
  channel: SequenceChannel;
}

export interface ChannelCounts {
  email: number;
  whatsapp: number;
  voice: number;
}

export interface SequenceCapabilities {
  channels: Record<SequenceChannel, boolean>;
  types: Record<SequencePresetId, boolean>;
  custom: boolean;
  maxDays: number;
}

export interface SequencePreset {
  id: SequencePresetId;
  label: string;
  shortLabel: string;
  description: string;
  requiredTier: PlanTier;
  icon: LucideIcon;
  accent: string;
  steps: SequenceTemplateStep[];
}

export const MAX_TOUCHES_PER_CHANNEL = 10;
export const PRE_DUE_WEEK_OPTIONS = [0, 1, 2, 3] as const;

export const SEQUENCE_PRESET_SHORT_LABELS: Record<SequenceType, string> = {
  light: 'Light',
  standard: 'Moderate',
  intensive: 'Extreme',
  custom: 'Custom',
};

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function preDueChannelMix(tier: PlanTier): SequenceChannel[] {
  if (tier === 'free') return ['email', 'email', 'email'];
  if (tier === 'basic') return ['email', 'email', 'whatsapp'];
  return ['email', 'whatsapp', 'voice'];
}

export const SEQUENCE_PRESETS: SequencePreset[] = [
  {
    id: 'light',
    label: 'Light Sequence',
    shortLabel: 'Light',
    description: 'Low-frequency follow-ups with sufficient gaps between communications.',
    requiredTier: 'free',
    icon: Sparkles,
    accent: 'violet',
    steps: [
      { id: 'light-1', day: 1, channel: 'email' },
      { id: 'light-4', day: 4, channel: 'whatsapp' },
      { id: 'light-8', day: 8, channel: 'email' },
      { id: 'light-12', day: 12, channel: 'voice' },
      { id: 'light-16', day: 16, channel: 'whatsapp' },
      { id: 'light-21', day: 21, channel: 'email' },
      { id: 'light-26', day: 26, channel: 'voice' },
      { id: 'light-30', day: 30, channel: 'whatsapp' },
    ],
  },
  {
    id: 'standard',
    label: 'Moderate Sequence',
    shortLabel: 'Moderate',
    description: 'Balanced communication across all three channels.',
    requiredTier: 'basic',
    icon: Mail,
    accent: 'indigo',
    steps: [
      { id: 'standard-1', day: 1, channel: 'email' },
      { id: 'standard-3', day: 3, channel: 'whatsapp' },
      { id: 'standard-5', day: 5, channel: 'voice' },
      { id: 'standard-7', day: 7, channel: 'email' },
      { id: 'standard-10', day: 10, channel: 'whatsapp' },
      { id: 'standard-13', day: 13, channel: 'voice' },
      { id: 'standard-16', day: 16, channel: 'email' },
      { id: 'standard-19', day: 19, channel: 'whatsapp' },
      { id: 'standard-22', day: 22, channel: 'voice' },
      { id: 'standard-25', day: 25, channel: 'email' },
      { id: 'standard-28', day: 28, channel: 'whatsapp' },
      { id: 'standard-30', day: 30, channel: 'voice' },
    ],
  },
  {
    id: 'intensive',
    label: 'Extreme Sequence',
    shortLabel: 'Extreme',
    description: 'Frequent communication for overdue and high-priority receivables.',
    requiredTier: 'growth',
    icon: Flame,
    accent: 'orange',
    steps: [
      { id: 'intense-1', day: 1, channel: 'email' },
      { id: 'intense-2', day: 2, channel: 'whatsapp' },
      { id: 'intense-3', day: 3, channel: 'voice' },
      { id: 'intense-5', day: 5, channel: 'email' },
      { id: 'intense-6', day: 6, channel: 'whatsapp' },
      { id: 'intense-7', day: 7, channel: 'voice' },
      { id: 'intense-9', day: 9, channel: 'email' },
      { id: 'intense-10', day: 10, channel: 'whatsapp' },
      { id: 'intense-11', day: 11, channel: 'voice' },
      { id: 'intense-13', day: 13, channel: 'email' },
      { id: 'intense-14', day: 14, channel: 'whatsapp' },
      { id: 'intense-15', day: 15, channel: 'voice' },
      { id: 'intense-17', day: 17, channel: 'email' },
      { id: 'intense-18', day: 18, channel: 'whatsapp' },
      { id: 'intense-19', day: 19, channel: 'voice' },
      { id: 'intense-21', day: 21, channel: 'email' },
      { id: 'intense-23', day: 23, channel: 'whatsapp' },
      { id: 'intense-25', day: 25, channel: 'voice' },
      { id: 'intense-27', day: 27, channel: 'email' },
      { id: 'intense-29', day: 29, channel: 'whatsapp' },
      { id: 'intense-30', day: 30, channel: 'voice' },
    ],
  },
];

function planNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  if (typeof value === 'string') {
    const parsed = Number(value.replace(/[^\d.-]/g, ''));
    if (Number.isFinite(parsed)) return Math.round(parsed);
  }
  return null;
}

export function fallbackCapabilities(tier: PlanTier): SequenceCapabilities {
  const maxDays = tier === 'enterprise' ? 90 : 30;
  if (tier === 'free') {
    return {
      channels: { email: true, whatsapp: false, voice: false },
      types: { light: true, standard: false, intensive: false },
      custom: false,
      maxDays,
    };
  }
  if (tier === 'basic') {
    return {
      channels: { email: true, whatsapp: true, voice: false },
      types: { light: true, standard: true, intensive: false },
      custom: false,
      maxDays,
    };
  }
  return {
    channels: { email: true, whatsapp: true, voice: true },
    types: { light: true, standard: true, intensive: true },
    custom: true,
    maxDays,
  };
}

export function capabilitiesFromPlanRow(
  row: PlanLimitRow | undefined,
  tier: PlanTier
): SequenceCapabilities {
  const base = fallbackCapabilities(tier);
  if (!row) return base;

  return {
    channels: {
      email: row.email_enabled ?? base.channels.email,
      whatsapp: row.whatsapp_enabled ?? base.channels.whatsapp,
      voice: row.ai_calls_enabled ?? base.channels.voice,
    },
    types: {
      light: row.light_sequence_enabled ?? base.types.light,
      standard: row.standard_sequence_enabled ?? base.types.standard,
      intensive: row.intensive_sequence_enabled ?? base.types.intensive,
    },
    custom: row.editable_sequence_enabled ?? base.custom,
    maxDays: Math.max(30, clamp(planNumber(row.max_sequence_days) ?? base.maxDays, 1, 180)),
  };
}

export function filterStepsForCaps(
  steps: SequenceTemplateStep[],
  caps: SequenceCapabilities
): SequenceTemplateStep[] {
  return steps.filter((step) => caps.channels[step.channel]);
}

export function limitChannelCounts(steps: SequenceTemplateStep[]): SequenceTemplateStep[] {
  const seen: ChannelCounts = { email: 0, whatsapp: 0, voice: 0 };
  return steps.filter((step) => {
    if (seen[step.channel] >= MAX_TOUCHES_PER_CHANNEL) return false;
    seen[step.channel] += 1;
    return true;
  });
}

export function countSteps(steps: SequenceTemplateStep[]): ChannelCounts {
  const counts: ChannelCounts = { email: 0, whatsapp: 0, voice: 0 };
  for (const step of steps) counts[step.channel] += 1;
  return counts;
}

export function totalCount(counts: ChannelCounts): number {
  return counts.email + counts.whatsapp + counts.voice;
}

export function maxStepDay(steps: SequenceTemplateStep[]): number {
  return steps.reduce((max, step) => Math.max(max, step.day), 1);
}

export function sameSteps(a: SequenceTemplateStep[], b: SequenceTemplateStep[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort((x, y) => x.day - y.day);
  const sortedB = [...b].sort((x, y) => x.day - y.day);
  return sortedA.every(
    (step, index) => step.day === sortedB[index].day && step.channel === sortedB[index].channel
  );
}

function normalizeChannel(channel: unknown): SequenceChannel {
  const raw = String(channel || '').toLowerCase().trim();
  if (raw === 'whatsapp' || raw === 'wa') return 'whatsapp';
  if (raw === 'voice' || raw === 'call' || raw === 'voice_call') return 'voice';
  return 'email';
}

export function stepsFromSequence(sequence: unknown[]): SequenceTemplateStep[] {
  return (Array.isArray(sequence) ? sequence : [])
    .filter((step: any) => Number(step?.day) > 0)
    .map((step: any, index: number) => ({
      id: String(step?.id || `custom-${index}`),
      day: Math.round(Number(step.day)),
      channel: normalizeChannel(Array.isArray(step?.channels) ? step.channels[0] : step?.channel),
    }));
}

export function detectSequenceTypeFromSteps(
  sequence: unknown[],
  caps: SequenceCapabilities
): SequenceType {
  const template = stepsFromSequence(sequence);
  if (template.length === 0) return 'custom';
  if (template.some((step) => /^custom-/i.test(step.id))) return 'custom';

  const matched = SEQUENCE_PRESETS.find((preset) =>
    sameSteps(filterStepsForCaps(preset.steps, caps), template)
  );
  if (matched) return matched.id;

  const fallbackMatched = SEQUENCE_PRESETS.find((preset) => sameSteps(preset.steps, template));
  return fallbackMatched ? fallbackMatched.id : 'custom';
}

export function formatStepTiming(day: number): string {
  if (day > 0) return `Day ${day}`;
  const weeks = Math.abs(day) / 7;
  if (Number.isInteger(weeks) && weeks >= 1) {
    return `${weeks} ${weeks === 1 ? 'week' : 'weeks'} before`;
  }
  return `${Math.abs(day)} days before`;
}

export function applyVoiceQuotaToCaps(
  caps: SequenceCapabilities,
  isVoiceLimitReached?: boolean
): SequenceCapabilities {
  if (!isVoiceLimitReached || !caps.channels.voice) return caps;
  return {
    ...caps,
    channels: {
      ...caps.channels,
      voice: false,
    },
  };
}

export function buildPreDueTemplateSteps(
  weeks: number,
  caps: SequenceCapabilities,
  tier: PlanTier,
  allowPreDueVoice = true
): SequenceTemplateStep[] {
  if (weeks === 0) return [];
  const mix = preDueChannelMix(tier).map((channel) => {
    if (channel === 'voice' && (!caps.channels.voice || !allowPreDueVoice)) return 'email';
    return caps.channels[channel] ? channel : 'email';
  });

  return Array.from({ length: weeks }).flatMap((_, weekIndex) => {
    const weeksPrior = weeks - weekIndex;
    return mix.map((channel, position) => {
      const day = -7 * weeksPrior + Math.floor((position * 7) / mix.length);
      return { id: `pre-due-${Math.abs(day)}d-w${weeksPrior}-${position}`, day, channel };
    });
  });
}

export function preDueWeeksFromSequence(sequence: Array<{ day: number }>): number {
  const earliestDay = sequence.reduce((min, step) => Math.min(min, Number(step?.day || 0)), 0);
  return clamp(Math.round(Math.abs(Math.min(0, earliestDay)) / 7), 0, 3);
}

function getPreDueHeadline(channel: SequenceChannel, weeks: number): string {
  const subject =
    weeks >= 3
      ? 'Early payment reminder'
      : weeks === 2
        ? 'Advance payment reminder'
        : 'Gentle payment heads-up';
  if (channel === 'whatsapp') return `WhatsApp: ${subject}`;
  if (channel === 'voice') return `Call: ${subject}`;
  return `Email: ${subject}`;
}

function getPreDueCopy(channel: SequenceChannel, weeks: number): string {
  if (channel === 'whatsapp') {
    return 'Hi {{customer_name}}, a quick heads-up that invoice {{invoice_number}} for ₹{{amount}} is due on {{due_date}}. You can settle early via {{razorpay_link}}. Thank you!';
  }
  if (channel === 'voice') {
    return 'Namaste, this is an advance reminder for invoice {{invoice_number}} for ₹{{amount}}, due on {{due_date}}. May I confirm the payment plan?';
  }
  if (weeks === 1) {
    return 'Hi {{customer_name}}, invoice {{invoice_number}} for ₹{{amount}} is due on {{due_date}}. Just a friendly heads-up so you can plan the payment. Settle securely via {{razorpay_link}}. Thank you!';
  }
  if (weeks === 2) {
    return 'Hi {{customer_name}}, a quick advance reminder that invoice {{invoice_number}} for ₹{{amount}} falls due on {{due_date}}. You can settle early via {{razorpay_link}}. Thank you!';
  }
  return 'Hi {{customer_name}}, looking ahead to invoice {{invoice_number}} for ₹{{amount}} due on {{due_date}}. Sharing the payment link {{razorpay_link}} in advance for your convenience.';
}

function getDefaultCopyForTone(tone: SequenceDayStep['tone']): string {
  switch (tone) {
    case 'Friendly':
      return 'Hi {{customer_name}}, this is a gentle reminder that invoice {{invoice_number}} for ₹{{amount}} is due on {{due_date}}. Please remit via {{razorpay_link}}. Thank you!';
    case 'Firm':
      return 'Notice: Invoice {{invoice_number}} for ₹{{amount}} was due on {{due_date}} and remains unsettled. Remit today via {{razorpay_link}}.';
    case 'Priority':
      return 'Priority Notice: Invoice {{invoice_number}} (₹{{amount}}) is significantly overdue. Unsettled balance may impact commercial credit terms. Pay now: {{razorpay_link}}';
    case 'Urgent':
      return 'URGENT: Invoice {{invoice_number}} (₹{{amount}}) is past due. Daily outreach active. Remit via UPI / NetBanking: {{razorpay_link}}.';
    default:
      return 'Autonomous recovery cycle concludes. Invoice moved to internal executive review pending human approval.';
  }
}

function getDefaultVoiceScriptForTone(tone: SequenceDayStep['tone']): string {
  switch (tone) {
    case 'Friendly':
      return 'Namaste, this is an automated follow-up regarding invoice {{invoice_number}} for ₹{{amount}}. May I confirm if payment is scheduled?';
    case 'Firm':
      return 'Hello, calling regarding overdue invoice {{invoice_number}} for ₹{{amount}}. Please complete settlement via the link sent to your registered contact.';
    case 'Priority':
      return 'Namaste, this is the accounts assistant regarding overdue invoice {{invoice_number}} for ₹{{amount}}. May I confirm if payment is being processed today?';
    case 'Urgent':
      return 'Urgent escalation notice for invoice {{invoice_number}} with an outstanding balance of ₹{{amount}}. Please remit immediately today.';
    default:
      return '';
  }
}

function getStageForTone(tone: SequenceDayStep['tone']): string {
  if (tone === 'Friendly' || tone === 'Firm') return tone;
  if (tone === 'Priority') return 'Escalation';
  if (tone === 'Urgent') return 'Final Blitz';
  return 'Human Review';
}

function getChannelHeadline(channel: SequenceChannel, index: number): string {
  if (channel === 'email') return `Email ${index}: Payment Reminder`;
  if (channel === 'whatsapp') return `WhatsApp ${index}: Quick Touch`;
  return `Call ${index}: Payment Confirmation`;
}

function getChannelRules(channel: SequenceChannel): string[] {
  if (channel === 'email') return ['Stops instantly on payment verification', 'Audit entry written to ledger'];
  if (channel === 'whatsapp') return ['WhatsApp opt-in verified', '"PAID" reply pauses the cadence'];
  return ['9:00 AM – 7:00 PM IST calling window', 'Call outcome logged to audit trail'];
}

export function buildSequenceFromTemplateSteps(steps: SequenceTemplateStep[]): SequenceDayStep[] {
  const sorted = [...steps].sort((a, b) => a.day - b.day);
  if (sorted.length === 0) return [];

  const countsByChannel: ChannelCounts = { email: 0, whatsapp: 0, voice: 0 };

  return sorted.map((step, index) => {
    countsByChannel[step.channel] += 1;

    if (step.day < 0) {
      const weeks = Math.max(1, Math.round(Math.abs(step.day) / 7));
      const copyPreview = getPreDueCopy(step.channel, weeks);
      return {
        id: step.id,
        day: step.day,
        phase: 'before_due' as const,
        stage: 'Pre-due',
        channels: [step.channel],
        tone: 'Friendly' as const,
        headline: `${formatStepTiming(step.day)} due date: ${getPreDueHeadline(step.channel, weeks)}`,
        copyPreview,
        voiceScript: step.channel === 'voice' ? copyPreview : undefined,
        triggerRules: [
          'Runs before the due date',
          'Stops instantly on payment verification',
          'Audit entry written to ledger',
        ],
      };
    }

    const progress = sorted.length === 1 ? 0 : index / (sorted.length - 1);
    const tone: SequenceDayStep['tone'] =
      progress < 0.35 ? 'Friendly' : progress < 0.7 ? 'Firm' : progress < 0.9 ? 'Priority' : 'Urgent';

    return {
      id: step.id,
      day: step.day,
      stage: getStageForTone(tone),
      channels: [step.channel],
      tone,
      headline: getChannelHeadline(step.channel, countsByChannel[step.channel]),
      copyPreview: getDefaultCopyForTone(tone),
      voiceScript: step.channel === 'voice' ? getDefaultVoiceScriptForTone(tone) : undefined,
      triggerRules: getChannelRules(step.channel),
    };
  });
}

export function recommendedPreset(tier: PlanTier, caps: SequenceCapabilities): SequencePreset {
  const preferred: SequencePresetId =
    tier === 'free' ? 'light' : tier === 'basic' ? 'standard' : 'intensive';
  const ordered = [
    SEQUENCE_PRESETS.find((preset) => preset.id === preferred)!,
    ...SEQUENCE_PRESETS.filter((preset) => preset.id !== preferred),
  ];
  return ordered.find((preset) => caps.types[preset.id]) || SEQUENCE_PRESETS[0];
}
