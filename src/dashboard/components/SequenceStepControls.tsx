import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Mail, Minus, PhoneCall, Plus } from 'lucide-react';
import type { PlanTier } from '../types/dashboard';
import {
  clamp,
  MAX_TOUCHES_PER_CHANNEL,
  type ChannelCounts,
  type SequenceChannel,
} from '../../lib/sequencePresets';
import WhatsAppLogo from '../../components/WhatsAppLogo';

export const CHANNEL_META: Array<{
  id: SequenceChannel;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  requiredTier: PlanTier;
}> = [
  { id: 'email', label: 'Email', shortLabel: 'Email', icon: Mail, requiredTier: 'free' },
  { id: 'whatsapp', label: 'WhatsApp', shortLabel: 'WhatsApp', icon: WhatsAppLogo, requiredTier: 'basic' },
  { id: 'voice', label: 'Call', shortLabel: 'Call', icon: PhoneCall, requiredTier: 'growth' },
];

interface NumberStepperProps {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  label: string;
  compact?: boolean;
}

export const NumberStepper: React.FC<NumberStepperProps> = ({
  value,
  min,
  max,
  onChange,
  label,
  compact,
}) => {
  const [draft, setDraft] = useState(String(value));
  const rootRef = useRef<HTMLDivElement>(null);
  const wheelAccumulator = useRef(0);

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    const parsed = Number(draft);
    const next = clamp(
      Number.isFinite(parsed) && draft.trim() !== '' ? Math.round(parsed) : value,
      min,
      max
    );
    setDraft(String(next));
    if (next !== value) onChange(next);
  };

  const step = (delta: number) => {
    const next = clamp(value + delta, min, max);
    setDraft(String(next));
    if (next !== value) onChange(next);
  };

  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;

    const handleWheel = (event: WheelEvent) => {
      wheelAccumulator.current += event.deltaY;
      if (Math.abs(wheelAccumulator.current) < 16) return;

      const direction = wheelAccumulator.current > 0 ? -1 : 1;
      wheelAccumulator.current = 0;
      const next = clamp(value + direction, min, max);
      if (next === value) return;

      event.preventDefault();
      step(direction);
    };

    node.addEventListener('wheel', handleWheel, { passive: false });
    return () => node.removeEventListener('wheel', handleWheel);
  }, [value, min, max]);

  return (
    <div
      ref={rootRef}
      title={`Scroll to adjust ${label.toLowerCase()}`}
      className={`inline-flex items-center overflow-hidden rounded-xl border border-purple-500/25 bg-white/85 shadow-sm transition-colors focus-within:border-purple-500 dark:border-purple-400/20 dark:bg-zinc-900/75 ${
        compact ? 'h-9' : 'h-10'
      }`}
    >
      <button
        type="button"
        onClick={() => step(-1)}
        disabled={value <= min}
        aria-label={`Decrease ${label}`}
        className="flex h-full w-8 items-center justify-center border-r border-purple-500/15 text-zinc-500 transition-colors hover:bg-purple-500/10 hover:text-purple-600 disabled:cursor-not-allowed disabled:opacity-30 dark:border-purple-400/10 dark:text-zinc-400 dark:hover:text-purple-300"
      >
        <Minus className="h-3.5 w-3.5" />
      </button>
      <input
        type="number"
        inputMode="numeric"
        value={draft}
        min={min}
        max={max}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            commit();
            event.currentTarget.blur();
          }
        }}
        aria-label={label}
        className="h-full w-12 bg-transparent text-center font-mono text-xs font-bold text-zinc-900 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none dark:text-white"
      />
      <button
        type="button"
        onClick={() => step(1)}
        disabled={value >= max}
        aria-label={`Increase ${label}`}
        className="flex h-full w-8 items-center justify-center border-l border-purple-500/15 text-zinc-500 transition-colors hover:bg-purple-500/10 hover:text-purple-600 disabled:cursor-not-allowed disabled:opacity-30 dark:border-purple-400/10 dark:text-zinc-400 dark:hover:text-purple-300"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};

interface ChannelSelectProps {
  value: SequenceChannel;
  options: SequenceChannel[];
  counts: ChannelCounts;
  onChange: (value: SequenceChannel) => void;
  label: string;
}

export const ChannelSelect: React.FC<ChannelSelectProps> = ({
  value,
  options,
  counts,
  onChange,
  label,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const wheelAccumulator = useRef(0);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    const node = rootRef.current;
    if (!node || open || options.length < 2) return;

    const handleWheel = (event: WheelEvent) => {
      wheelAccumulator.current += event.deltaY;
      if (Math.abs(wheelAccumulator.current) < 16) return;

      const direction = wheelAccumulator.current > 0 ? 1 : -1;
      wheelAccumulator.current = 0;

      const currentIndex = Math.max(0, options.indexOf(value));
      let next: SequenceChannel | null = null;
      for (let offset = 1; offset <= options.length; offset += 1) {
        const index = (currentIndex + direction * offset + options.length) % options.length;
        const candidate = options[index];
        if (candidate === value) break;
        if (counts[candidate] < MAX_TOUCHES_PER_CHANNEL) {
          next = candidate;
          break;
        }
      }
      if (!next) return;

      event.preventDefault();
      onChange(next);
    };

    node.addEventListener('wheel', handleWheel, { passive: false });
    return () => node.removeEventListener('wheel', handleWheel);
  }, [open, options, value, counts, onChange]);

  const selectedMeta = CHANNEL_META.find((meta) => meta.id === value) || CHANNEL_META[0];
  const SelectedIcon = selectedMeta.icon;

  return (
    <div ref={rootRef} title="Scroll to change channel" className="relative">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        className="flex h-9 w-full items-center justify-between gap-2 rounded-xl border border-purple-500/25 bg-white/85 px-2.5 text-xs font-bold text-zinc-800 shadow-sm transition-colors hover:border-purple-500 focus:border-purple-500 focus:outline-none dark:border-purple-400/20 dark:bg-zinc-900/75 dark:text-zinc-100"
      >
        <span className="flex min-w-0 items-center gap-2">
          <SelectedIcon className="h-3.5 w-3.5 shrink-0 text-purple-600 dark:text-purple-300" />
          <span className="truncate">{selectedMeta.shortLabel}</span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={label}
          className="absolute left-0 right-0 top-full z-40 mt-1 overflow-hidden rounded-xl border border-purple-500/25 bg-white/95 p-1 shadow-xl backdrop-blur-md dark:border-purple-400/20 dark:bg-zinc-900/95"
        >
          {options.map((id) => {
            const meta = CHANNEL_META.find((item) => item.id === id)!;
            const Icon = meta.icon;
            const selected = id === value;
            const maxed = counts[id] >= MAX_TOUCHES_PER_CHANNEL && !selected;

            return (
              <button
                key={id}
                type="button"
                role="option"
                aria-selected={selected}
                disabled={maxed}
                onClick={() => {
                  onChange(id);
                  setOpen(false);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] font-semibold transition-colors ${
                  selected
                    ? 'bg-purple-600 text-white shadow-xs'
                    : 'text-zinc-700 hover:bg-purple-500/10 hover:text-purple-700 dark:text-zinc-200 dark:hover:text-purple-300'
                } ${maxed ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'}`}
              >
                <Icon
                  className={`h-3.5 w-3.5 shrink-0 ${selected ? 'text-white' : 'text-purple-600 dark:text-purple-300'}`}
                />
                <span className="truncate">{meta.label}</span>
                {maxed && <span className="ml-auto text-[9px] font-mono">max</span>}
                {selected && <Check className="ml-auto h-3 w-3 shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
