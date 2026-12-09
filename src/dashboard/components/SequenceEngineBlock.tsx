import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarDays,
  Check,
  Lock,
  Plus,
  Save,
  Sliders,
  Trash2,
} from 'lucide-react';
import { PlanTier } from '../types/dashboard';
import { UserAccount } from '../../types/auth';
import { saveSequenceToSupabase } from '../../lib/invoiceWorkflow';
import { fetchPlanLimits, formatPlanName, getPlanRow, type PlanLimitRow } from '../../lib/planLimits';
import {
  applyVoiceQuotaToCaps,
  buildPreDueTemplateSteps,
  buildSequenceFromTemplateSteps,
  capabilitiesFromPlanRow,
  clamp,
  countSteps,
  fallbackCapabilities,
  filterStepsForCaps,
  formatStepTiming,
  limitChannelCounts,
  MAX_TOUCHES_PER_CHANNEL,
  maxStepDay,
  PRE_DUE_WEEK_OPTIONS,
  preDueWeeksFromSequence,
  recommendedPreset,
  sameSteps,
  SEQUENCE_PRESETS,
  stepsFromSequence,
  totalCount,
  type SequenceChannel,
  type SequenceDayStep,
  type SequencePreset,
  type SequenceTemplateStep,
  type SequenceType,
} from '../../lib/sequencePresets';
import { CHANNEL_META, ChannelSelect, NumberStepper } from './SequenceStepControls';
import type { QuotaUsage } from '../utils/quota';

export type { SequenceChannel, SequenceDayStep, SequenceType };

const STORAGE_KEY_CUSTOM_SEQUENCE = 'recovr_custom_sequence';
const STORAGE_KEY_TOTAL_DAYS = 'recovr_sequence_total_days';
const PRESETS = SEQUENCE_PRESETS;

export const default21DaySequence: SequenceDayStep[] = [
  {
    id: 'step-1',
    day: 1,
    stage: 'Friendly',
    channels: ['email'],
    tone: 'Friendly',
    headline: 'Due Notice & Razorpay Checkout Link',
    copyPreview: 'Hi {{customer_name}}, this is a reminder that invoice {{invoice_number}} for ₹{{amount}} was due yesterday. Settle securely via UPI/NEFT: {{razorpay_link}}',
    triggerRules: ['Sent post-grace period', 'Stops instantly on Razorpay/bank webhook'],
  },
  {
    id: 'step-21',
    day: 21,
    stage: 'Final Blitz',
    channels: ['voice', 'whatsapp', 'email'],
    tone: 'Urgent',
    headline: 'Day 21: Sequence Concludes',
    copyPreview: 'FINAL NOTICE: 21-day autonomous cycle completes today. Outstanding: ₹{{amount}}. Unsettled accounts move to Human Approval review.',
    voiceScript: 'Final automated notification. 21-day recovery sequence is concluding. Please remit via {{razorpay_link}}.',
    triggerRules: ['Autonomous sequence concludes', 'Moves to Approvals tab for Human Approval'],
  },
];

interface SequenceEngineBlockProps {
  planTier: PlanTier;
  onUpgradePrompt: (tier: PlanTier) => void;
  currentUser?: UserAccount | null;
  quota?: QuotaUsage;
}

export const SequenceEngineBlock: React.FC<SequenceEngineBlockProps> = ({
  planTier,
  onUpgradePrompt,
  currentUser,
  quota,
}) => {
  const loggedInCustomerUid =
    currentUser?.customer_uid ||
    currentUser?.uid ||
    (() => {
      try {
        const stored = localStorage.getItem('recovr_user_account');
        if (stored) {
          const parsed = JSON.parse(stored);
          return parsed.customer_uid || parsed.uid;
        }
      } catch {}
      return undefined;
    })();

  const loggedInUserId =
    loggedInCustomerUid ||
    currentUser?.id ||
    currentUser?.email ||
    (() => {
      try {
        const stored = localStorage.getItem('recovr_user_account');
        if (stored) {
          const parsed = JSON.parse(stored);
          return parsed.id || parsed.email || 'user-client';
        }
      } catch {}
      return 'user-client';
    })();

  const userSequenceKey = `recovr_custom_sequence_${loggedInUserId}`;
  const userDaysKey = `recovr_sequence_total_days_${loggedInUserId}`;

  const [planRows, setPlanRows] = useState<PlanLimitRow[]>([]);
  const baseCaps = useMemo(
    () => capabilitiesFromPlanRow(getPlanRow(planRows, planTier), planTier),
    [planRows, planTier]
  );
  const caps = useMemo(
    () => applyVoiceQuotaToCaps(baseCaps, quota?.isVoiceLimitReached),
    [baseCaps, quota?.isVoiceLimitReached]
  );
  const allowPreDueVoice = !quota?.isVoiceLimitReached && !quota?.isPreDueVoiceLimitReached;
  const capsSignature = JSON.stringify(caps);

  const initialRef = useRef<{
    type: SequenceType;
    customSteps: SequenceTemplateStep[];
    preDueWeeks: number;
  } | null>(null);

  if (!initialRef.current) {
    let storedSequence: SequenceDayStep[] | null = null;
    try {
      const userStored = localStorage.getItem(userSequenceKey);
      const stored = localStorage.getItem(STORAGE_KEY_CUSTOM_SEQUENCE);
      const parsed = userStored || stored ? JSON.parse(userStored || stored || '[]') : null;
      if (Array.isArray(parsed) && parsed.length > 0) storedSequence = parsed as SequenceDayStep[];
    } catch {}

    const initialCaps = fallbackCapabilities(planTier);
    const initialPreset = recommendedPreset(planTier, initialCaps);
    let initialType: SequenceType = initialPreset.id;
    let initialCustomSteps: SequenceTemplateStep[] = [];

    if (storedSequence) {
      const storedTemplate = stepsFromSequence(storedSequence);
      const matched = PRESETS.find((preset) =>
        sameSteps(filterStepsForCaps(preset.steps, initialCaps), storedTemplate)
      );
      if (matched && initialCaps.types[matched.id]) {
        initialType = matched.id;
      } else if (initialCaps.custom) {
        initialType = 'custom';
        initialCustomSteps = limitChannelCounts(
          storedTemplate.filter((step) => initialCaps.channels[step.channel])
        );
      } else {
        initialType = initialPreset.id;
      }
    }

    initialRef.current = {
      type: initialType,
      customSteps: initialCustomSteps,
      preDueWeeks: storedSequence ? preDueWeeksFromSequence(storedSequence) : 0,
    };
  }

  const [selectedType, setSelectedType] = useState<SequenceType>(initialRef.current.type);
  const [customSteps, setCustomSteps] = useState<SequenceTemplateStep[]>(initialRef.current.customSteps);
  const [preDueWeeks, setPreDueWeeks] = useState<number>(initialRef.current.preDueWeeks);

  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchPlanLimits()
      .then((rows) => {
        if (!cancelled) setPlanRows(rows);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const isTypeAllowed = (type: SequenceType): boolean => {
    if (type === 'custom') return caps.custom;
    return caps.types[type];
  };

  useEffect(() => {
    let nextType = selectedType;
    if (!isTypeAllowed(nextType)) nextType = recommendedPreset(planTier, caps).id;

    const nextCustomSteps = limitChannelCounts(
      customSteps.filter((step) => caps.channels[step.channel])
    );

    if (nextType !== selectedType || nextCustomSteps.length !== customSteps.length) {
      setSelectedType(nextType);
      setCustomSteps(nextCustomSteps);
    }
    // capsSignature captures every capability change without retriggering on object identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capsSignature, planTier]);

  const preDueTemplateSteps = useMemo(
    () => buildPreDueTemplateSteps(preDueWeeks, caps, planTier, allowPreDueVoice),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [preDueWeeks, planTier, capsSignature, allowPreDueVoice]
  );
  const preDueTouchCount = preDueTemplateSteps.length;

  const templateSteps = useMemo(() => {
    const postDueSteps =
      selectedType === 'custom'
        ? customSteps
        : PRESETS.find((item) => item.id === selectedType)?.steps || [];
    return limitChannelCounts([...preDueTemplateSteps, ...filterStepsForCaps(postDueSteps, caps)]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedType, customSteps, preDueTemplateSteps, capsSignature]);

  const counts = useMemo(() => countSteps(templateSteps), [templateSteps]);
  const sequence = useMemo(() => buildSequenceFromTemplateSteps(templateSteps), [templateSteps]);
  const totalDays = useMemo(
    () => clamp(maxStepDay(templateSteps), 1, caps.maxDays),
    [templateSteps, caps.maxDays]
  );

  const applyPreset = (preset: SequencePreset) => {
    if (!caps.types[preset.id]) {
      onUpgradePrompt(preset.requiredTier);
      return;
    }

    setSelectedType(preset.id);
    setStatusMessage(null);
  };

  const applyCustom = () => {
    if (!caps.custom) {
      onUpgradePrompt('growth');
      return;
    }
    setSelectedType('custom');
    setStatusMessage(null);
  };

  const applyPreDueWeeks = (weeks: number) => {
    setPreDueWeeks(clamp(weeks, 0, Math.max(...PRE_DUE_WEEK_OPTIONS)));
    setStatusMessage(null);
  };

  const addCustomStep = () => {
    if (!caps.custom) {
      onUpgradePrompt('growth');
      return;
    }

    const channel = CHANNEL_META.find(
      (meta) => caps.channels[meta.id] && counts[meta.id] < MAX_TOUCHES_PER_CHANNEL
    )?.id;
    if (!channel) {
      setStatusMessage('All available channels have reached the maximum 10 touches.');
      return;
    }

    const day = clamp(customSteps.reduce((max, step) => Math.max(max, step.day), 0) + 1, 1, caps.maxDays);
    setCustomSteps((prev) => [...prev, { id: `custom-${Date.now()}-${prev.length}`, day, channel }]);
    setSelectedType('custom');
    setStatusMessage(null);
  };

  const updateCustomStep = (id: string, patch: Partial<Pick<SequenceTemplateStep, 'day' | 'channel'>>) => {
    if (patch.channel) {
      const existing = customSteps.find((step) => step.id === id);
      if (existing && existing.channel !== patch.channel && counts[patch.channel] >= MAX_TOUCHES_PER_CHANNEL) {
        setStatusMessage(
          `${CHANNEL_META.find((item) => item.id === patch.channel)?.label} already has the maximum 10 touches.`
        );
        return;
      }
    }

    const nextDay =
      patch.day === undefined ? undefined : clamp(Math.round(patch.day || 1), 1, caps.maxDays);

    setCustomSteps((prev) =>
      prev.map((step) =>
        step.id === id
          ? { ...step, ...patch, ...(nextDay === undefined ? {} : { day: nextDay }) }
          : step
      )
    );
    setStatusMessage(null);
  };

  const removeCustomStep = (id: string) => {
    setCustomSteps((prev) => prev.filter((step) => step.id !== id));
    setStatusMessage(null);
  };

  const persistSequence = (steps: SequenceDayStep[], days: number) => {
    const sorted = [...steps].sort((a, b) => a.day - b.day);
    try {
      localStorage.setItem(STORAGE_KEY_CUSTOM_SEQUENCE, JSON.stringify(sorted));
      localStorage.setItem(STORAGE_KEY_TOTAL_DAYS, String(days));
      localStorage.setItem(userSequenceKey, JSON.stringify(sorted));
      localStorage.setItem(userDaysKey, String(days));
    } catch (error) {
      console.warn('Sequence storage notice', error);
    }
  };

  const handleSave = async () => {
    if (sequence.length === 0) {
      setStatusMessage('Add at least one sequence step before saving.');
      return;
    }

    setIsSaving(true);
    setStatusMessage(null);
    setSaveSuccess(false);
    persistSequence(sequence, totalDays);

    try {
      await saveSequenceToSupabase({
        userEmail: currentUser?.email || '',
        customer_uid: loggedInCustomerUid || loggedInUserId,
        tier: planTier,
        totalDays,
        sequence: sequence.map((step) => ({
          id: step.id,
          day: step.day,
          phase: step.phase,
          stage: step.stage,
          tone: step.tone,
          channels: step.channels,
          headline: step.headline,
          triggerRules: step.triggerRules,
        })),
      });
      setSaveSuccess(true);
      setStatusMessage('Sequence saved. New invoices will use this saved cadence.');
    } catch (error) {
      console.warn('Sequence save fallback:', error);
      setSaveSuccess(true);
      setStatusMessage('Sequence saved locally. Supabase sync is unavailable right now.');
    } finally {
      setIsSaving(false);
      window.setTimeout(() => setSaveSuccess(false), 3500);
      window.setTimeout(() => setStatusMessage(null), 6000);
    }
  };

  const selectedPreset = PRESETS.find((preset) => preset.id === selectedType);

  return (
    <div className="space-y-5">
      <div className="dashboard-card flex flex-col gap-4 p-5 md:flex-row md:items-center md:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-300">
              <Sliders className="h-4 w-4" />
            </span>
            <h2 className="text-base font-bold tracking-tight text-zinc-900 dark:text-white">
              Sequence Studio
            </h2>
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Choose a cadence, add reminders before the due date, build your own plan, and preview the exact
            schedule before saving.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-purple-500/20 bg-purple-500/10 px-3 py-1.5 text-[10px] font-bold tracking-wider text-purple-700 dark:text-purple-300">
            {formatPlanName(planTier)} Plan
          </span>
          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            className={`flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white shadow-md transition-all cursor-pointer disabled:cursor-wait disabled:opacity-80 ${
              saveSuccess
                ? 'bg-emerald-600 shadow-emerald-600/30'
                : 'bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 shadow-md shadow-purple-600/30'
            }`}
          >
            {isSaving ? (
              <>
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                Saving...
              </>
            ) : saveSuccess ? (
              <>
                <Check className="h-3.5 w-3.5" />
                Saved
              </>
            ) : (
              <>
                <Save className="h-3.5 w-3.5" />
                Save Sequence
              </>
            )}
          </button>
        </div>
      </div>

      {statusMessage && (
        <div className="dashboard-card flex items-center gap-2 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
          <Check className="h-4 w-4 shrink-0" />
          <span className="font-semibold">{statusMessage}</span>
        </div>
      )}

      {quota && (quota.isVoiceLimitReached || quota.isPreDueVoiceLimitReached) && (
        <div className="dashboard-card flex flex-wrap items-center justify-between gap-3 border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
          <span>
            {quota.isVoiceLimitReached
              ? `Monthly AI voice call limit reached (${quota.voiceCallsUsed}/${quota.isCustom ? `${quota.voiceCallsLimit}+` : quota.voiceCallsLimit}). Voice call steps are paused; Email and WhatsApp continue normally.`
              : `Pre-due AI voice call cap (25%: ${quota.preDueVoiceCallsUsed}/${quota.preDueVoiceCallsLimit}) reached for this month. Pre-due reminders will use Email/WhatsApp.`}
          </span>
          {planTier !== 'enterprise' && (
            <button
              type="button"
              onClick={() => onUpgradePrompt('enterprise')}
              className="rounded-lg bg-amber-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-amber-500 cursor-pointer"
            >
              Upgrade Plan
            </button>
          )}
        </div>
      )}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_260px]">
        <div className="space-y-5">
          <div>
            <div className="mb-3 flex items-end justify-between gap-3">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-900 dark:text-white">
                  1. Choose sequence type
                </h3>
                <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                  Channels unavailable in your plan are removed automatically.
                </p>
              </div>
              <span className="hidden text-[10px] font-mono text-zinc-400 sm:block">
                Max 10 touches / channel / invoice
              </span>
            </div>

            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              {PRESETS.map((preset) => {
                const allowed = caps.types[preset.id];
                const active = selectedType === preset.id;
                const presetCounts = countSteps(filterStepsForCaps(preset.steps, caps));
                const availableChannels = CHANNEL_META.filter(
                  (meta) => caps.channels[meta.id] && preset.steps.some((step) => step.channel === meta.id)
                ).map((meta) => meta.shortLabel);
                const Icon = preset.icon;

                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    data-accent={preset.accent}
                    className={`dashboard-card relative flex flex-col gap-2 p-4 text-left transition-all ${
                      active ? 'is-selected' : ''
                    } ${allowed ? 'cursor-pointer' : 'cursor-pointer opacity-65'}`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-300">
                        <Icon className="h-4 w-4" />
                      </span>
                      {active ? (
                        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-purple-600 text-white shadow-xs">
                          <Check className="h-3 w-3" />
                        </span>
                      ) : !allowed ? (
                        <Lock className="h-4 w-4 text-zinc-400" />
                      ) : null}
                    </div>

                    <div>
                      <div className="text-sm font-bold text-zinc-900 dark:text-white">{preset.label}</div>
                      <p className="mt-1 min-h-[46px] text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                        {preset.description}
                      </p>
                      {allowed && availableChannels.length > 0 && (
                        <div className="mt-1 text-[10px] font-semibold text-zinc-400">
                          Channels: {availableChannels.join(' · ')}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                      <span className="rounded-md border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 dark:border-zinc-700 dark:bg-zinc-800/60">
                        30d
                      </span>
                      <span>
                        Total: {presetCounts.email} Emails · {presetCounts.whatsapp} WhatsApp ·{' '}
                        {presetCounts.voice} Calls = {totalCount(presetCounts)} touchpoints
                      </span>
                    </div>

                    {!allowed && (
                      <div className="mt-1 text-[10px] font-bold tracking-wider text-amber-600 dark:text-amber-400">
                        {formatPlanName(preset.requiredTier)} plan and above
                      </div>
                    )}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={applyCustom}
                data-accent="emerald"
                className={`dashboard-card relative flex flex-col gap-2 p-4 text-left transition-all ${
                  selectedType === 'custom' ? 'is-selected' : ''
                } ${caps.custom ? 'cursor-pointer' : 'cursor-pointer opacity-65'}`}
              >
                <div className="flex items-center justify-between">
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-300">
                    <Sliders className="h-4 w-4" />
                  </span>
                  {selectedType === 'custom' ? (
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-white">
                      <Check className="h-3 w-3" />
                    </span>
                  ) : !caps.custom ? (
                    <Lock className="h-4 w-4 text-zinc-400" />
                  ) : null}
                </div>

                <div>
                  <div className="text-sm font-bold text-zinc-900 dark:text-white">Custom Sequence</div>
                  <p className="mt-1 min-h-[46px] text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                    Build your own day-by-day cadence with the channels your plan allows.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                  <span className="rounded-md border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 dark:border-zinc-700 dark:bg-zinc-800/60">
                    Your days
                  </span>
                  <span>{totalCount(counts)} touches</span>
                </div>

                {!caps.custom && (
                  <div className="mt-1 text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                    growth plan and above
                  </div>
                )}
              </button>
            </div>
          </div>

          <div className="dashboard-card p-5">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-900 dark:text-white">
                  2. Pre-due date reachouts
                </h3>
                <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                  Choose how early reminders start before the due date. Free drafts 3 emails per week,
                  Basic 2 emails + 1 WhatsApp, Growth and Enterprise email + WhatsApp + call. The mix
                  repeats for 2 or 3 weeks prior.
                </p>
              </div>
              <span className="rounded-full border border-purple-500/20 bg-purple-500/10 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-purple-700 dark:text-purple-300">
                {preDueWeeks === 0 ? 'None' : `${preDueTouchCount} pre-due touch${preDueTouchCount === 1 ? '' : 'es'}`}
              </span>
            </div>

            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {PRE_DUE_WEEK_OPTIONS.map((weeks) => {
                const active = preDueWeeks === weeks;
                return (
                  <button
                    key={weeks}
                    type="button"
                    onClick={() => applyPreDueWeeks(weeks)}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                      active
                        ? 'border-purple-600 bg-purple-500/10 text-purple-700 dark:text-purple-300 font-bold'
                        : 'border-zinc-200 bg-white/70 text-zinc-700 hover:border-purple-500 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-200 dark:hover:border-purple-400/40'
                    }`}
                  >
                    <span>
                      <span className="block text-xs font-bold">
                        {weeks === 0 ? 'None' : `${weeks} ${weeks === 1 ? 'week' : 'weeks'} prior`}
                      </span>
                      <span className="mt-0.5 block text-[10px] text-zinc-500 dark:text-zinc-400">
                        {weeks === 0
                          ? 'Starts after the due date'
                          : `${weeks * 7}-day pre-due window`}
                      </span>
                    </span>
                    {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                  </button>
                );
              })}
            </div>

            {preDueWeeks > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                <span>Drafted:</span>
                {preDueTemplateSteps.map((step) => {
                  const channelLabel = CHANNEL_META.find((meta) => meta.id === step.channel)?.shortLabel;
                  return (
                    <span
                      key={step.id}
                      className="rounded-md border border-purple-500/20 bg-purple-500/10 px-1.5 py-0.5 text-purple-700 dark:text-purple-300"
                    >
                      {formatStepTiming(step.day)} · {channelLabel}
                    </span>
                  );
                })}
              </div>
            )}
          </div>

          <div className="dashboard-card p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-900 dark:text-white">
                  3. Generated cadence
                </h3>
                <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                  {selectedPreset
                    ? `${selectedPreset.label} · ${totalDays}-day span`
                    : `Custom sequence · ${totalDays}-day span`}
                  {preDueWeeks > 0 ? ` · ${preDueTouchCount} pre-due touch${preDueTouchCount === 1 ? '' : 'es'}` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                <span>Email {counts.email}/10</span>
                <span>·</span>
                <span>WhatsApp {counts.whatsapp}/10</span>
                <span>·</span>
                <span>Call {counts.voice}/10</span>
              </div>
            </div>

            {selectedType === 'custom' && (
              <div className="mb-4 rounded-2xl border border-purple-500/20 bg-purple-500/[0.04] p-4 dark:border-purple-400/20">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h4 className="text-xs font-bold text-zinc-900 dark:text-white">Build your own sequence</h4>
                    <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                      Start with one card, choose its day and channel, then add the next one. No fixed
                      minimum — you decide how many touches to add, up to 10 per channel. Scroll over a
                      day or channel to change it.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={addCustomStep}
                    className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 shadow-md shadow-purple-600/25 px-3 py-2 text-[11px] font-bold text-white transition-all cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {customSteps.length === 0 ? 'Start with your sequence' : 'Add next step'}
                  </button>
                </div>

                {customSteps.length > 0 ? (
                  <div className="mt-3 space-y-2">
                    {customSteps.map((step, index) => (
                      <div
                        key={step.id}
                        className="grid grid-cols-[auto_120px_minmax(0,1fr)_auto] items-center gap-2 rounded-xl border border-purple-500/20 bg-white/80 p-2 dark:border-purple-400/15 dark:bg-zinc-900/60"
                      >
                        <span className="px-1 font-mono text-[10px] font-bold text-zinc-400">#{index + 1}</span>
                        <NumberStepper
                          value={step.day}
                          min={1}
                          max={caps.maxDays}
                          onChange={(day) => updateCustomStep(step.id, { day })}
                          label={`Day for step ${index + 1}`}
                          compact
                        />
                        <ChannelSelect
                          value={step.channel}
                          options={CHANNEL_META.filter((meta) => caps.channels[meta.id]).map((meta) => meta.id)}
                          counts={counts}
                          onChange={(channel) => updateCustomStep(step.id, { channel })}
                          label={`Channel for step ${index + 1}`}
                        />
                        <button
                          type="button"
                          onClick={() => removeCustomStep(step.id)}
                          aria-label={`Remove step ${index + 1}`}
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-rose-500/10 hover:text-rose-500 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="mt-3 rounded-xl border border-dashed border-purple-300 py-6 text-center dark:border-purple-500/30">
                    <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                      No custom steps yet
                    </p>
                    <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                      Click “Start with your sequence” to create the first card.
                    </p>
                  </div>
                )}
              </div>
            )}

            {sequence.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-zinc-300 py-10 text-center dark:border-zinc-700">
                <Sliders className="h-7 w-7 text-zinc-400" />
                <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                  Add at least one sequence step
                </p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Choose a preset above or build your own custom cadence.
                </p>
              </div>
            ) : (
              <div className="grid max-h-[460px] gap-2 overflow-y-auto pr-1 md:grid-cols-2">
                {sequence.map((step, index) => {
                  const channel = step.channels[0];
                  const meta = CHANNEL_META.find((item) => item.id === channel)!;
                  const Icon = meta.icon;

                  return (
                    <div
                      key={`${step.id}-${index}`}
                      className="flex items-center gap-3 rounded-xl border border-zinc-200 bg-white/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50"
                    >
                      <span className="shrink-0 rounded-lg bg-zinc-100 px-2 py-1 font-mono text-[10px] font-bold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                        <span title={step.copyPreview}>{formatStepTiming(step.day)}</span>
                      </span>
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-purple-500/10 text-purple-600 dark:text-purple-300">
                        <Icon className="h-3.5 w-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                          {meta.shortLabel}
                        </div>
                        <div className="mt-0.5 truncate text-[10px] text-zinc-500 dark:text-zinc-400">
                          {step.phase === 'before_due' ? step.headline : `${step.stage} · ${step.tone}`}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="mt-4 border-t border-zinc-200 pt-3 text-[11px] font-semibold text-zinc-700 dark:border-zinc-800 dark:text-zinc-200">
              Total: {counts.email} Emails · {counts.whatsapp} WhatsApp · {counts.voice} Calls ={' '}
              {totalCount(counts)} touchpoints
            </div>
          </div>
        </div>

        <div className="dashboard-card p-4 xl:sticky xl:top-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-900 dark:text-white">
              4. Finalized sequence
            </h3>
            <span className="rounded-full border border-purple-500/20 bg-purple-500/10 px-2 py-0.5 font-mono text-[10px] font-bold text-purple-700 dark:text-purple-300">
              {sequence.length} steps
            </span>
          </div>

          {sequence.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-zinc-300 py-8 text-center dark:border-zinc-700">
              <Sliders className="h-6 w-6 text-zinc-400" />
              <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                Nothing to flow yet
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Choose a cadence or add a custom step.
              </p>
            </div>
          ) : (
            <div className="relative max-h-[620px] overflow-y-auto pr-1">
              <div className="pointer-events-none absolute bottom-4 left-[13px] top-4 w-px bg-gradient-to-b from-purple-400 via-zinc-300 to-rose-400 dark:from-purple-300 dark:via-zinc-700 dark:to-rose-500" />
              <div className="space-y-2">
                {sequence.map((step, index) => {
                  const channel = step.channels[0];
                  const meta = CHANNEL_META.find((item) => item.id === channel)!;
                  const Icon = meta.icon;
                  const beforeDue = step.day < 0;
                  const showDueMarker = !beforeDue && sequence[index - 1]?.day < 0;

                  return (
                    <React.Fragment key={`${step.id}-${index}`}>
                      {showDueMarker && (
                        <div className="relative flex items-center gap-2 py-1">
                          <span className="z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 border-amber-400 bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-300">
                            <CalendarDays className="h-3.5 w-3.5" />
                          </span>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-300">
                            Due date
                          </span>
                        </div>
                      )}

                      <div className="relative flex items-center gap-2 rounded-lg border border-zinc-200 bg-white/70 px-1.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900/50">
                        <span
                          className={`z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 bg-white dark:bg-zinc-900 ${
                            beforeDue
                              ? 'border-purple-400 text-purple-600 dark:text-purple-300'
                              : 'border-zinc-300 text-zinc-600 dark:border-zinc-600 dark:text-zinc-300'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                        </span>
                        <span className="min-w-0 flex-1 truncate font-mono text-[10px] font-bold text-zinc-700 dark:text-zinc-200">
                          {formatStepTiming(step.day)}
                        </span>
                        <span className="shrink-0 text-[9px] font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                          {meta.shortLabel}
                        </span>
                      </div>
                    </React.Fragment>
                  );
                })}
              </div>
            </div>
          )}

          <div className="mt-3 border-t border-zinc-200 pt-2 font-mono text-[10px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
            {counts.email}E · {counts.whatsapp}WA · {counts.voice}Call = {totalCount(counts)} total
          </div>
        </div>
      </div>
    </div>
  );
};
