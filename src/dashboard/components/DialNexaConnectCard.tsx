import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Eye,
  EyeOff,
  ExternalLink,
  KeyRound,
  Loader2,
  ShieldCheck,
  Bot,
  Trash2,
} from 'lucide-react';

const SPRING_TRANSITION = {
  type: 'spring',
  stiffness: 450,
  damping: 28,
} as const;

/** Lightweight rotating particle sphere matching the security-key design. */
function ParticleSphere({ active, success }: { active: boolean; success: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = 128;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const count = 110;
    const points = Array.from({ length: count }, (_, i) => {
      const phi = Math.acos(1 - (2 * (i + 0.5)) / count);
      const theta = Math.PI * (1 + Math.sqrt(5)) * i;
      return {
        x: Math.sin(phi) * Math.cos(theta),
        y: Math.sin(phi) * Math.sin(theta),
        z: Math.cos(phi),
      };
    });

    let frame = 0;
    let angle = 0;
    const radius = size * 0.37;
    const render = () => {
      ctx.clearRect(0, 0, size, size);
      angle += active ? 0.013 : 0.004;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      for (const point of points) {
        const rx = point.x * cosA - point.z * sinA;
        const rz = point.x * sinA + point.z * cosA;
        const depth = (rz + 1) / 2;
        ctx.globalAlpha = 0.22 + depth * 0.72;
        ctx.fillStyle = success ? '#34d399' : '#818cf8';
        ctx.beginPath();
        ctx.arc(size / 2 + rx * radius, size / 2 + point.y * radius, 0.8 + depth * 1.7, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      frame = window.requestAnimationFrame(render);
    };
    render();
    return () => window.cancelAnimationFrame(frame);
  }, [active, success]);

  return <canvas ref={canvasRef} className="h-full w-full" aria-hidden="true" />;
}

export interface DialNexaSetupStep {
  label: string;
  detail?: string;
  state: 'done' | 'active' | 'pending' | 'error';
}

export function DialNexaAgentSteps({
  steps,
  error,
  isProvisioning,
  onProvision,
}: {
  steps: DialNexaSetupStep[];
  error?: string;
  isProvisioning: boolean;
  onProvision?: () => void;
}) {
  return (
    <div className="mt-3 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/40">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
          <Bot className="h-3 w-3 text-indigo-500" />
          Agent setup
        </span>
        <span className="font-mono text-[9px] text-zinc-500 dark:text-zinc-400">
          {steps.filter((step) => step.state === 'done').length}/{steps.length}
        </span>
      </div>
      <ol className="space-y-1.5">
        {steps.map((step) => (
          <li key={step.label} className="flex items-start gap-2 text-[10px] leading-snug">
            {step.state === 'done' ? (
              <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-emerald-500" />
            ) : step.state === 'active' || isProvisioning ? (
              <Loader2 className="mt-0.5 h-3 w-3 shrink-0 animate-spin text-indigo-500" />
            ) : step.state === 'error' ? (
              <Circle className="mt-0.5 h-3 w-3 shrink-0 text-rose-500" />
            ) : (
              <Circle className="mt-0.5 h-3 w-3 shrink-0 text-zinc-300 dark:text-zinc-600" />
            )}
            <div className="min-w-0">
              <span
                className={
                  step.state === 'done'
                    ? 'font-semibold text-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-600 dark:text-zinc-300'
                }
              >
                {step.label}
              </span>
              {step.detail && (
                <span className="block text-[9px] text-zinc-500 dark:text-zinc-400">{step.detail}</span>
              )}
            </div>
          </li>
        ))}
      </ol>
      {error && (
        <p className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-2 py-1.5 text-[10px] text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
          {error}
        </p>
      )}
      {onProvision && (
        <button
          type="button"
          onClick={onProvision}
          disabled={isProvisioning}
          className="mt-2.5 inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-[10px] font-semibold text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isProvisioning ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Bot className="h-3 w-3" />
          )}
          {isProvisioning ? 'Creating agents…' : 'Create / retry agents'}
        </button>
      )}
    </div>
  );
}

const DIALNEXA_KEY_STEPS = [
  'Sign up or log in to your DialNexa dashboard.',
  'Select your workspace. You are in "Info Scalepods".',
  'Complete onboarding/KYC and add billing if needed.',
  'Go to Developer → API Keys (or Settings → Developer / API Keys).',
  'Click Create or Generate API Key, name it, and copy it immediately.',
];

/** Collapsed-by-default right-side arrow tab with steps to obtain a DialNexa API key. */
export function DialNexaKeyHelpCard({ onOpenDialNexa }: { onOpenDialNexa: () => void }) {
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Show steps to get a DialNexa API key"
          aria-expanded={false}
          title="Get an API key"
          className="flex h-10 w-9 cursor-pointer items-center justify-center rounded-l-xl border border-r-0 border-zinc-200 bg-white/95 text-zinc-500 shadow-sm transition-colors hover:text-indigo-600 dark:border-zinc-800 dark:bg-[#12131D]/95 dark:text-zinc-400 dark:hover:text-indigo-400"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="w-full overflow-hidden rounded-xl border border-zinc-200 bg-white/90 shadow-sm dark:border-zinc-800 dark:bg-[#12131D]/90 lg:w-52 xl:w-48">
      <div className="flex items-center justify-between gap-2 border-b border-zinc-200/80 px-2.5 py-2 dark:border-zinc-800">
        <span className="flex min-w-0 items-center gap-1.5 text-[10px] font-semibold text-zinc-700 dark:text-zinc-200">
          <KeyRound className="h-3 w-3 shrink-0 text-indigo-500" />
          <span className="truncate">Get an API key</span>
        </span>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Hide steps to get a DialNexa API key"
          aria-expanded
          className="cursor-pointer rounded-md p-0.5 text-zinc-400 transition-colors hover:text-zinc-700 dark:hover:text-zinc-200"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="px-2.5 pt-2.5 pb-2">
        <ol className="space-y-2">
          {DIALNEXA_KEY_STEPS.map((step, index) => (
            <li key={step} className="flex items-start gap-1.5 text-[10px] leading-snug text-zinc-600 dark:text-zinc-300">
              <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-indigo-500/10 font-mono text-[9px] font-bold text-indigo-600 dark:text-indigo-400">
                {index + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <button
          type="button"
          onClick={onOpenDialNexa}
          className="mt-2.5 inline-flex cursor-pointer items-center gap-1 text-[10px] font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
        >
          Open DialNexa
          <ExternalLink className="h-2.5 w-2.5" />
        </button>
      </div>
    </div>
  );
}

/** Compact completed step node shown on the right once the API key validates. */
export function DialNexaVerifiedNode({
  keyHint,
  isChecking = false,
  onEditKey,
  onRemoveKey,
  isRemovingKey = false,
}: {
  keyHint: string;
  isChecking?: boolean;
  onEditKey: () => void;
  onRemoveKey?: () => void;
  isRemovingKey?: boolean;
}) {
  return (
    <div className="rounded-xl border border-emerald-200/80 bg-gradient-to-b from-emerald-50/80 to-white p-3 shadow-sm dark:border-emerald-900/60 dark:from-emerald-950/30 dark:to-[#12131D]">
      <div className="flex items-center gap-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
          {isChecking ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <ShieldCheck className="h-3.5 w-3.5" />
          )}
        </span>
        <div className="min-w-0">
          <p className="truncate text-[10px] font-bold uppercase tracking-tight text-emerald-800 dark:text-emerald-300">
            DialNexa key verified
          </p>
          <p className="truncate font-mono text-[9px] text-emerald-700/80 dark:text-emerald-400/80">
            {keyHint ? `Saved key ••••${keyHint}` : 'Workspace authenticated'}
          </p>
        </div>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onEditKey}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-emerald-300 bg-white px-2 py-1 text-[10px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-50 dark:border-emerald-800 dark:bg-zinc-900 dark:text-emerald-300 dark:hover:bg-emerald-950/40"
        >
          <KeyRound className="h-2.5 w-2.5" />
          Change key
        </button>
        {onRemoveKey && (
          <button
            type="button"
            onClick={onRemoveKey}
            disabled={isRemovingKey}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-rose-200 bg-white px-2 py-1 text-[10px] font-semibold text-rose-600 transition-colors hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-rose-800 dark:bg-zinc-900 dark:text-rose-400 dark:hover:bg-rose-950/40"
          >
            {isRemovingKey ? (
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
            ) : (
              <Trash2 className="h-2.5 w-2.5" />
            )}
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

/** DialNexa API key entry and automatic verification for Voice Calls. */
export default function DialNexaConnectCard({
  apiKey,
  onApiKeyChange,
  onOpenKyc,
  hasSavedKey,
  isChecking,
  error,
  kycRequired,
}: {
  apiKey: string;
  onApiKeyChange: (value: string) => void;
  onOpenKyc: () => void;
  hasSavedKey: boolean;
  isChecking: boolean;
  error: string;
  kycRequired: boolean;
}) {
  const [showKey, setShowKey] = useState(false);

  return (
    <div className="group relative mx-auto w-full max-w-md overflow-hidden rounded-2xl border border-zinc-200 bg-gradient-to-b from-white to-zinc-50/60 p-3.5 backdrop-blur-xl dark:border-zinc-800 dark:from-[#12131D] dark:to-[#0D0E15]/60 sm:p-5">
      <div className="pointer-events-none absolute -top-10 -right-10 h-24 w-24 rounded-full bg-indigo-500/10 blur-2xl transition-colors duration-500 group-hover:bg-indigo-500/15" />
      <div className="pointer-events-none absolute -bottom-10 -left-10 h-24 w-24 rounded-full bg-indigo-500/5 blur-2xl" />

      <div className="relative flex flex-col items-center gap-3">
        <div className="relative flex h-24 w-24 items-center justify-center sm:h-28 sm:w-28">
          <div
            className="pointer-events-none absolute inset-0 animate-spin rounded-full border border-dashed border-indigo-400/30"
            style={{ animationDuration: '60s' }}
          />
          <div
            className="pointer-events-none absolute inset-1.5 animate-spin rounded-full border border-indigo-400/15"
            style={{ animationDuration: '30s', animationDirection: 'reverse' }}
          />
          <div
            className="pointer-events-none absolute -inset-1 animate-pulse rounded-full bg-gradient-to-t from-indigo-500/0 via-indigo-500/5 to-indigo-500/0"
            style={{ animationDuration: '3s' }}
          />
          <div
            className={`h-[4.5rem] w-[4.5rem] overflow-hidden rounded-full transition-all duration-500 sm:h-20 sm:w-20 ${
              isChecking ? 'scale-100' : 'scale-95'
            }`}
          >
            <ParticleSphere active={isChecking} success={false} />
          </div>
        </div>

        <div className="flex flex-col items-center gap-1 text-center">
          <motion.h3
            key={isChecking ? 'checking' : 'enter'}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={SPRING_TRANSITION}
            className="text-xs font-bold uppercase tracking-tight text-zinc-900 dark:text-zinc-100"
          >
            {isChecking ? 'Verifying DialNexa key' : 'Enter DialNexa API key'}
          </motion.h3>
          <p className="max-w-sm text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            {isChecking
              ? 'Checking your key, KYC status and workspace numbers…'
              : 'Paste your organization API key from DialNexa Settings → API Keys to verify this workspace automatically.'}
          </p>
        </div>

        <div className="w-full space-y-2">
          <div className="relative">
            <input
              id="channel-call-apiKey"
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(event) => onApiKeyChange(event.target.value)}
              placeholder={
                hasSavedKey ? 'Saved key — paste a new one to replace' : 'Paste your DialNexa API key'
              }
              autoComplete="off"
              disabled={isChecking}
              className="w-full select-text rounded-xl border border-zinc-200 bg-white/80 py-2.5 pr-10 pl-3 font-mono text-xs text-zinc-900 outline-none transition-colors placeholder:text-zinc-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900/70 dark:text-zinc-100 dark:placeholder:text-zinc-500"
            />
            <button
              type="button"
              onClick={() => setShowKey((current) => !current)}
              aria-label={showKey ? 'Hide API key' : 'Show API key'}
              className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded-md p-1 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
            >
              {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          </div>

          {error && (
            <p className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[10px] text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
              {error}
            </p>
          )}

          {kycRequired && (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={onOpenKyc}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-[10px] font-semibold text-amber-700 transition-colors hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
              >
                Open DialNexa KYC
                <ExternalLink className="h-3 w-3" />
              </button>
            </div>
          )}
          <div className="h-4 text-center">
            <span className="font-mono text-[9px] uppercase tracking-widest text-zinc-400 dark:text-zinc-500">
              {isChecking
                ? 'Validating signature…'
                : apiKey.length === 0
                  ? hasSavedKey
                    ? 'Saved key ready'
                    : 'Awaiting API key…'
                  : apiKey.length < 16
                    ? `Enter full key: ${apiKey.length} / 16`
                    : 'Auto-verifying…'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
