import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { notifyAiCredentialsUpdated } from '../../lib/aiCredentials';
import { validateEmailFormat, validatePhoneNumber } from '../../lib/contactValidation.mjs';
import { formatCallPhoneNumber, inferCountryISOFromPhoneNumber } from '../../lib/callPhoneNumber.mjs';
import { getEmailIntegration, type EmailIntegration } from '../../lib/emailIntegration';
import { supabase } from '../../lib/supabase';
import { fetchLiveExchangeRates } from '../../lib/fxRates';
import { BASELINE_RATES, COUNTRY_CURRENCY, DIALNEXA_BASE_CURRENCY, formatPhoneNumberMonthlyPrice } from '../../lib/phoneNumberPricing';
import { EmailIntegrationCard } from './EmailIntegrationCard';
import DialNexaConnectCard, {
  DialNexaAgentSteps,
  DialNexaKeyHelpCard,
  DialNexaVerifiedNode,
  type DialNexaSetupStep,
} from './DialNexaConnectCard';
import {
  X,
  Sparkles,
  PhoneCall,
  Mail,
  CheckCircle2,
  ShieldCheck,
  Save,
  Unplug,
  Lock,
  ChevronRight,
  ChevronDown,
  Check,
  Play,
  Square,
  Search,
  Volume2,
  Loader2,
  RefreshCw,
  Trash2,
  ExternalLink,
  Bot,
  Mic,
  Globe,
  Cpu,
  User,
} from 'lucide-react';
import { WhatsAppLogo } from '../../components/WhatsAppLogo';
import { WhatsAppIntegrationCard } from './WhatsAppIntegrationCard';
import type { WhatsAppIntegration } from '../lib/whatsappIntegration';
import type { AllowedSetupChannels, SetupChannelId } from '../../lib/setupChannels.mjs';
import { MorphOrbInput } from '@/components/ui/ai-thiking-orb-and-input';
import {
  DEFAULT_AGENT_NAME,
  applyAgentIdentityToPrompt,
  cleanAgentNameInput,
  filterVoicesByGender,
  inferAgentNameGender,
  normalizeVoiceGender,
  pickVoiceForGender,
  sanitizeAgentName,
} from '../../lib/agentIdentity.mjs';

type ChannelId = SetupChannelId;

const ALL_CHANNELS_ALLOWED: AllowedSetupChannels = {
  ai: true,
  call: true,
  email: true,
  whatsapp: true,
};

const DIALNEXA_APP_URL = 'https://app.dialnexa.com/';
const DIALNEXA_KYC_URL = 'https://app.dialnexa.com/dashboard/workspace/telephony?tab=kyc';
const CALL_SETUP_ROTATION_MS = 10_000;
type CallAgentVoiceKind = 'reminder' | 'followup';
type CallPhase = 'key' | 'number' | CallAgentVoiceKind;
type CallFocus = CallPhase | null;

const CALL_FLOW_STEPS: Array<{ id: 'number' | CallAgentVoiceKind; label: string }> = [
  { id: 'number', label: 'Calling number' },
  { id: 'reminder', label: 'Reminder name & voice' },
  { id: 'followup', label: 'FollowUp name & voice' },
];

/**
 * Single Voice Calls onboarding card that alternates between KYC instructions
 * and setup requirements every 10 seconds. Hovering/focusing pauses rotation;
 * scrolling, swiping or clicking the tabs switches slides manually.
 */
function CallSetupRotatingCard({
  phoneKycRequired,
  isCheckingOwnedNumbers,
  onCheckKyc,
  filledRequiredCount,
  requiredFieldsCount,
  requirements,
  isConnected,
}: {
  phoneKycRequired: boolean;
  isCheckingOwnedNumbers: boolean;
  onCheckKyc: () => void;
  filledRequiredCount: number;
  requiredFieldsCount: number;
  requirements: string[];
  isConnected: boolean;
}) {
  const [slide, setSlide] = useState<0 | 1>(0);
  const [paused, setPaused] = useState(false);
  const wheelLockRef = useRef(0);
  const touchStartYRef = useRef<number | null>(null);

  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(
      () => setSlide((current) => (current === 0 ? 1 : 0)),
      CALL_SETUP_ROTATION_MS
    );
    return () => window.clearInterval(timer);
  }, [paused]);

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (Math.abs(event.deltaY) < 12) return;
    const now = Date.now();
    if (now - wheelLockRef.current < 450) return;
    wheelLockRef.current = now;
    setSlide((current) =>
      event.deltaY > 0 ? (current === 0 ? 1 : 0) : current === 1 ? 0 : 1
    );
  };

  const handleTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    touchStartYRef.current = event.touches[0]?.clientY ?? null;
  };

  const handleTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartYRef.current;
    touchStartYRef.current = null;
    if (start === null) return;
    const delta = start - (event.changedTouches[0]?.clientY ?? start);
    if (Math.abs(delta) < 30) return;
    setSlide((current) => (delta > 0 ? (current === 0 ? 1 : 0) : current === 1 ? 0 : 1));
  };

  return (
    <div
      className="mt-2.5 rounded-lg border border-amber-300/70 bg-amber-50/70 p-2.5 dark:border-amber-500/40 dark:bg-amber-950/20"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused(false);
      }}
      onWheel={handleWheel}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 text-[10px] font-bold text-amber-900 dark:text-amber-200">
          <ShieldCheck className="h-3 w-3 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="truncate">
            {slide === 0 ? 'Complete DialNexa KYC first' : 'Setup requirements'}
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label="Show KYC instructions"
            onClick={() => setSlide(0)}
            className={`h-1 cursor-pointer rounded-full transition-all ${
              slide === 0 ? 'w-3.5 bg-amber-600' : 'w-1 bg-amber-300 dark:bg-amber-800'
            }`}
          />
          <button
            type="button"
            aria-label="Show setup requirements"
            onClick={() => setSlide(1)}
            className={`h-1 cursor-pointer rounded-full transition-all ${
              slide === 1 ? 'w-3.5 bg-purple-500' : 'w-1 bg-amber-300 dark:bg-amber-800'
            }`}
          />
        </div>
      </div>

      <div className="relative mt-1.5 overflow-hidden min-h-[92px]">
        <div
          className={`transition-all duration-300 ease-out ${
            slide === 0
              ? 'translate-y-0 opacity-100'
              : 'pointer-events-none absolute inset-0 -translate-y-1 opacity-0'
          }`}
          aria-hidden={slide !== 0}
        >
          <p className="text-[10px] leading-snug text-amber-800 dark:text-amber-300/90">
            {phoneKycRequired
              ? 'DialNexa needs approved telephony KYC before it will release numbers for this workspace.'
              : 'Log in to DialNexa and finish telephony KYC. Outbound numbers stay locked until KYC is approved.'}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <a
              href={DIALNEXA_KYC_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2 py-1 text-[10px] font-semibold text-white transition-colors hover:bg-amber-700"
            >
              Open DialNexa KYC
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
            <button
              type="button"
              onClick={onCheckKyc}
              disabled={isCheckingOwnedNumbers}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-300 bg-white px-2 py-1 text-[10px] font-semibold text-amber-700 transition-colors hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-amber-700 dark:bg-zinc-900 dark:text-amber-300 dark:hover:bg-amber-950/40"
            >
              {isCheckingOwnedNumbers ? (
                <Loader2 className="h-2.5 w-2.5 animate-spin" />
              ) : (
                <RefreshCw className="h-2.5 w-2.5" />
              )}
              {isCheckingOwnedNumbers ? 'Checking…' : "I've completed KYC"}
            </button>
          </div>
          <p className="mt-1.5 text-[9px] leading-snug text-amber-700 dark:text-amber-300/80">
            Once KYC is approved, copy an API key from DialNexa Settings → API Keys and paste it in
            Connection details below. We will then check whether your workspace already has a number
            before offering a new one.
          </p>
        </div>

        <div
          className={`transition-all duration-300 ease-out ${
            slide === 1
              ? 'translate-y-0 opacity-100'
              : 'pointer-events-none absolute inset-0 translate-y-1 opacity-0'
          }`}
          aria-hidden={slide !== 1}
        >
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="font-mono text-[9px] text-zinc-500 dark:text-zinc-400">
              {filledRequiredCount}/{requiredFieldsCount} required fields
            </span>
          </div>
          <ul className="space-y-0.5">
            {requirements.map((requirement) => (
              <li
                key={requirement}
                className="flex items-start gap-1.5 text-[10px] leading-snug text-zinc-600 dark:text-zinc-400"
              >
                <CheckCircle2
                  className={`mt-0.5 h-2.5 w-2.5 shrink-0 ${
                    isConnected ? 'text-emerald-500' : 'text-zinc-300 dark:text-zinc-600'
                  }`}
                />
                <span>{requirement}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

interface ChannelField {
  key: string;
  label: string;
  placeholder?: string;
  type?: 'text' | 'password' | 'email' | 'tel' | 'select';
  options?: string[];
  /** Resolve options from another field's selected value (e.g. provider → models). */
  optionsBy?: {
    field: string;
    options: Record<string, string[]>;
  };
  required?: boolean;
}

interface ChannelDefinition {
  id: ChannelId;
  name: string;
  shortName: string;
  tagline: string;
  icon: React.ElementType;
  iconClass: string;
  iconWrapClass: string;
  activeClass: string;
  fields: ChannelField[];
  requirements: string[];
}

interface ChannelSetupState {
  values: Partial<Record<ChannelId, Record<string, string>>>;
  connected: ChannelId[];
}

interface DialnexaVoice {
  id: string;
  name: string;
  gender?: string;
  provider?: string;
  accent?: string;
  previewUrl?: string;
}

interface DialnexaPhoneNumber {
  id: string;
  phoneNumber: string;
  telephonyProviderId: string;
  countryISO: string;
  price?: string;
  currency?: string;
  providerName?: string;
  region?: string;
  label?: string;
  type?: string;
}

interface DialnexaAgent {
  id: string;
  name: string;
  description?: string;
  status?: string;
  published?: boolean;
  pipeline?: string;
  agentType?: string;
  versionNumber?: string;
  voice?: string;
  voiceId?: string;
  voiceProvider?: string;
  voiceGender?: string;
  voiceAccent?: string;
  voicePreviewUrl?: string;
  language?: string;
  languageCode?: string;
  llm?: string;
  llmProvider?: string;
  systemPrompt?: string;
  welcomeMessage?: string;
  updatedAt?: string;
}

interface DialnexaAgentDetail extends DialnexaAgent {
  raw?: Record<string, unknown>;
}

function normalizePhoneNumberPayload(raw: unknown): DialnexaPhoneNumber | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const phoneNumber = String(record.phoneNumber ?? '').trim();
  if (!phoneNumber) return null;

  const textValue = (value: unknown): string =>
    value !== undefined && value !== null && typeof value !== 'object' ? String(value).trim() : '';

  return {
    id: textValue(record.id) || phoneNumber,
    phoneNumber,
    telephonyProviderId: textValue(record.telephonyProviderId),
    countryISO: textValue(record.countryISO).toUpperCase(),
    price: textValue(record.price) || undefined,
    currency: textValue(record.currency) || undefined,
    providerName: textValue(record.providerName) || undefined,
    region: textValue(record.region) || undefined,
    label: textValue(record.label) || undefined,
    type: textValue(record.type) || undefined,
  };
}

/**
 * Normalize a saved phoneNumbers payload. An account may only use one calling
 * number, so only the first entry is kept.
 */
function normalizeSavedPhoneNumbers(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];

  for (const value of raw) {
    const number =
      typeof value === 'string'
        ? value.trim()
        : value && typeof value === 'object'
          ? String((value as Record<string, unknown>).phoneNumber ?? '').trim()
          : '';
    if (number) return [number];
  }
  return [];
}

function normalizeVoicePayload(raw: unknown): DialnexaVoice | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id = String(record.id ?? '').trim();
  const name = String(record.name ?? '').trim();
  if (!id || !name) return null;

  return {
    id,
    name,
    gender: String(record.gender ?? '').trim() || undefined,
    provider: String(record.provider ?? '').trim() || undefined,
    accent: String(record.accent ?? '').trim() || undefined,
    previewUrl:
      String(record.previewUrl ?? record.recording ?? '').trim() || undefined,
  };
}

function textField(value: unknown): string {
  return value !== undefined && value !== null && typeof value !== 'object'
    ? String(value).trim()
    : '';
}

function normalizeAgentPayload(raw: unknown): DialnexaAgent | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id = textField(record.id);
  if (!id) return null;

  return {
    id,
    name: textField(record.name) || id,
    description: textField(record.description) || undefined,
    status: textField(record.status) || undefined,
    published: typeof record.published === 'boolean' ? record.published : undefined,
    pipeline: textField(record.pipeline) || undefined,
    agentType: textField(record.agentType) || undefined,
    versionNumber: textField(record.versionNumber) || undefined,
    voice: textField(record.voice) || undefined,
    voiceId: textField(record.voiceId) || undefined,
    voiceProvider: textField(record.voiceProvider) || undefined,
    voiceGender: textField(record.voiceGender) || undefined,
    voiceAccent: textField(record.voiceAccent) || undefined,
    voicePreviewUrl: textField(record.voicePreviewUrl) || undefined,
    language: textField(record.language) || undefined,
    languageCode: textField(record.languageCode) || undefined,
    llm: textField(record.llm) || undefined,
    llmProvider: textField(record.llmProvider) || undefined,
    systemPrompt: textField(record.systemPrompt) || undefined,
    welcomeMessage: textField(record.welcomeMessage) || undefined,
    updatedAt: textField(record.updatedAt) || undefined,
  };
}

function normalizeAgentDetailPayload(raw: unknown): DialnexaAgentDetail | null {
  const agent = normalizeAgentPayload(raw);
  if (!agent) return null;

  const record = raw as Record<string, unknown>;
  const rawDetail =
    record.raw && typeof record.raw === 'object' && !Array.isArray(record.raw)
      ? (record.raw as Record<string, unknown>)
      : record;

  return { ...agent, raw: rawDetail };
}

const CALL_AGENT_VALUE_KEYS = ['agentId', 'agentName', 'agentVersion', 'agentVoiceId'] as const;

function stripCallAgentValues(values: Record<string, string>): Record<string, string> {
  const next = { ...values };
  for (const key of CALL_AGENT_VALUE_KEYS) delete next[key];
  return next;
}

function agentInitials(name: string): string {
  return name
    .split(/\s+/)
    .map((word) => word.trim()[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

function agentStatusClass(published: boolean | undefined, status: string | undefined): string {
  const value = String(status || '').toLowerCase();
  if (published === true || value === 'published' || value === 'active') {
    return 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-400';
  }
  if (value === 'deleted' || value === 'failed') {
    return 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/80 dark:bg-rose-950/50 dark:text-rose-400';
  }
  if (value) {
    return 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-400';
  }
  return 'border-zinc-200 bg-zinc-100 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400';
}

const AgentFact: React.FC<{ label: string; value?: string; sub?: string }> = ({
  label,
  value,
  sub,
}) => {
  if (!value) return null;
  return (
    <div className="rounded-lg border border-zinc-200 bg-white/80 px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-950/40">
      <div className="text-[9px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
        {label}
      </div>
      <div className="mt-0.5 truncate text-[11px] font-semibold text-zinc-900 dark:text-white">
        {value}
      </div>
      {sub && (
        <div className="mt-0.5 truncate text-[9px] text-zinc-500 dark:text-zinc-400">{sub}</div>
      )}
    </div>
  );
};

interface ChannelSetupModalProps {
  customerUid?: string;
  customerEmail?: string;
  /** Channels permitted by the account's plan tier; hidden ones cannot be connected. */
  allowedChannels?: AllowedSetupChannels;
  onOpenUpgrade?: () => void;
  onClose: () => void;
  onToast?: (type: 'success' | 'warning' | 'info', title: string, message?: string) => void;
}

const PROVIDER_CANONICAL: Record<string, string> = {
  OpenAI: 'openai',
  Anthropic: 'anthropic',
  'Google Gemini': 'google',
};

const PROVIDER_DISPLAY: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google Gemini',
};

const DB_PROVIDER_TO_UI: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  claude: 'Anthropic',
  gemini: 'Google Gemini',
  google: 'Google Gemini',
  'google gemini': 'Google Gemini',
};

const FALLBACK_AI_MODELS: Record<string, string[]> = {
  OpenAI: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1', 'o4-mini'],
  Anthropic: ['claude-3-5-haiku-latest', 'claude-3-5-sonnet-latest', 'claude-3-7-sonnet-latest', 'claude-sonnet-4'],
  'Google Gemini': ['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-2.5-pro'],
};

type AiModelMap = Record<string, string[]>;

function toUiProvider(value: string): string | null {
  const key = String(value || '').trim().toLowerCase();
  return DB_PROVIDER_TO_UI[key] || null;
}

function parseAiModelRows(raw: unknown): AiModelMap {
  let rows: unknown = raw;
  if (typeof rows === 'string') {
    try { rows = JSON.parse(rows); } catch { return {}; }
  }
  if (!Array.isArray(rows)) return {};

  const map: AiModelMap = {};
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as Record<string, unknown>;
    const provider = toUiProvider(String(rec.provider || ''));
    const model = String(rec.model_name || rec.model || rec.name || '').trim();
    if (!provider || !model) continue;
    if (!map[provider]) map[provider] = [];
    if (!map[provider].includes(model)) map[provider].push(model);
  }
  return map;
}

const CHANNELS: ChannelDefinition[] = [
  {
    id: 'ai',
    name: 'AI Assistant',
    shortName: 'AI',
    tagline: 'Drafts follow-ups, reads replies and decides the next recovery step.',
    icon: Sparkles,
    iconClass: 'text-purple-600 dark:text-purple-400',
    iconWrapClass: 'bg-purple-500/10 border-purple-200/70 dark:border-purple-800/60',
    activeClass: 'border-purple-400/70 bg-purple-500/[0.07] dark:border-purple-500/40',
    requirements: [
      'LLM provider account with API billing enabled',
      'API key scoped to chat completions and classification',
      'Preferred drafting model selected',
    ],
    fields: [
      { key: 'provider', label: 'Provider', type: 'select', options: ['OpenAI', 'Anthropic', 'Google Gemini'], required: true },
      { key: 'apiKey', label: 'API key', placeholder: 'sk-...', type: 'password', required: true },
      {
        key: 'model',
        label: 'Drafting model',
        type: 'select',
        required: true,
        optionsBy: {
          field: 'provider',
          options: {
            OpenAI: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1', 'o4-mini'],
            Anthropic: ['claude-3-5-haiku-latest', 'claude-3-5-sonnet-latest', 'claude-3-7-sonnet-latest', 'claude-sonnet-4'],
            'Google Gemini': ['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-2.5-pro'],
          },
        },
      },
    ],
  },
  {
    id: 'call',
    name: 'Voice Calls',
    shortName: 'Call',
    tagline: 'Places DialNexa AI voice calls and logs the outcome against each invoice.',
    icon: PhoneCall,
    iconClass: 'text-indigo-600 dark:text-indigo-400',
    iconWrapClass: 'bg-indigo-500/10 border-indigo-200/70 dark:border-indigo-800/60',
    activeClass: 'border-indigo-400/70 bg-indigo-500/[0.07] dark:border-indigo-500/40',
    requirements: [
      'DialNexa workspace with a published voice agent',
      'Organization API key from Settings → API Keys',
      'Name each agent and pick a matching voice (male or female)',
      'Verified KYC and an outbound number enabled for India',
      'TRAI-compliant calling hours (9 AM – 7 PM IST)',
    ],
    fields: [
      { key: 'apiKey', label: 'DialNexa API key', placeholder: 'Paste your DialNexa API key', type: 'password', required: true },
    ],
  },
  {
    id: 'email',
    name: 'Email',
    shortName: 'Email',
    tagline: 'Sends reminders from your own mailbox and detects customer replies.',
    icon: Mail,
    iconClass: 'text-sky-600 dark:text-sky-400',
    iconWrapClass: 'bg-sky-500/10 border-sky-200/70 dark:border-sky-800/60',
    activeClass: 'border-sky-400/70 bg-sky-500/[0.07] dark:border-sky-500/40',
    requirements: [],
    fields: [],
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    shortName: 'WA',
    tagline: 'Sends approved payment reminders and captures read receipts.',
    icon: WhatsAppLogo,
    iconClass: 'text-emerald-600 dark:text-emerald-400',
    iconWrapClass: 'bg-emerald-500/10 border-emerald-200/70 dark:border-emerald-800/60',
    activeClass: 'border-emerald-400/70 bg-emerald-500/[0.07] dark:border-emerald-500/40',
    requirements: [
      'Meta WhatsApp Business account (WABA)',
      'Approved utility template for payment reminders',
      'Permanent access token and webhook verify token',
    ],
    fields: [
      { key: 'businessAccountId', label: 'Business account ID', placeholder: 'WABA ID', required: true },
      { key: 'phoneNumberId', label: 'Phone number ID', placeholder: 'Meta phone number ID', required: true },
      { key: 'accessToken', label: 'Permanent access token', placeholder: 'EAAG...', type: 'password', required: true },
      { key: 'webhookVerifyToken', label: 'Webhook verify token', placeholder: 'Choose a verify token', required: true },
    ],
  },
];

const AI_PROVIDER_OPTIONS = ['OpenAI', 'Anthropic', 'Google Gemini'];

const resolveFieldOptions = (
  field: ChannelField,
  values: Record<string, string>,
  aiModelMap?: AiModelMap
): string[] => {
  const activeAiMap = aiModelMap && Object.keys(aiModelMap).length ? aiModelMap : undefined;

  if (field.type === 'select' && field.key === 'provider' && field.options?.some((o) => AI_PROVIDER_OPTIONS.includes(o))) {
    return activeAiMap ? Object.keys(activeAiMap) : (field.options || []);
  }

  if (field.optionsBy) {
    const dependencyValue = values[field.optionsBy.field];
    const source = activeAiMap && field.optionsBy.field === 'provider' ? activeAiMap : field.optionsBy.options;
    const configured = dependencyValue ? source[dependencyValue] : undefined;
    const options = configured || Object.values(source)[0] || [];
    const stored = values[field.key];
    // Keep a model that was saved before the catalog changed selectable.
    if (
      field.key === 'model' &&
      stored &&
      !options.includes(stored) &&
      !Object.values(source).some((list) => list.includes(stored))
    ) {
      return [stored, ...options];
    }
    return options;
  }
  return field.options || [];
};

interface SelectOption {
  value: string;
  label: string;
}

interface CustomSelectProps {
  id?: string;
  value: string;
  options: Array<string | SelectOption>;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  monospace?: boolean;
  compact?: boolean;
}

/**
 * Shared dropdown used by every channel setting.
 *
 * The menu is rendered in a portal with fixed positioning so it is never
 * clipped by the modal's scroll container, and it flips above the trigger when
 * there is not enough space below.
 */
const CustomSelect: React.FC<CustomSelectProps> = ({
  id,
  value,
  options,
  onChange,
  placeholder = 'Select an option',
  ariaLabel,
  disabled = false,
  monospace = false,
  compact = false,
}) => {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const normalizedOptions = useMemo<SelectOption[]>(
    () =>
      options.map((option) =>
        typeof option === 'string' ? { value: option, label: option } : option
      ),
    [options]
  );
  const selected = normalizedOptions.find((option) => option.value === value);

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    if (!trigger) return;

    const rect = trigger.getBoundingClientRect();
    const gap = 6;
    const viewportHeight = window.innerHeight;
    const spaceBelow = viewportHeight - rect.bottom - gap - 12;
    const spaceAbove = rect.top - gap - 12;
    const openUp = spaceBelow < 200 && spaceAbove > spaceBelow;

    setMenuStyle({
      position: 'fixed',
      left: rect.left,
      top: openUp ? undefined : rect.bottom + gap,
      bottom: openUp ? viewportHeight - rect.top + gap : undefined,
      width: rect.width,
      maxHeight: Math.max(140, Math.min(300, openUp ? spaceAbove : spaceBelow)),
      zIndex: 100,
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const closeOnReflow = (event: Event) => {
      // Scrolling inside the menu is fine; scrolling the page/panel is not.
      if (
        event.type === 'scroll' &&
        menuRef.current &&
        event.target instanceof Node &&
        menuRef.current.contains(event.target)
      ) {
        return;
      }
      setOpen(false);
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', closeOnReflow);
    // Scrolling the panel would detach a fixed menu; close it instead.
    window.addEventListener('scroll', closeOnReflow, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', closeOnReflow);
      window.removeEventListener('scroll', closeOnReflow, true);
    };
  }, [open]);

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        id={id}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border bg-white text-left text-zinc-900 outline-none transition-colors hover:border-purple-300 focus:border-purple-400 focus:ring-2 focus:ring-purple-500/20 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-zinc-900 dark:text-white dark:hover:border-purple-500/50 ${
          compact ? 'px-2 py-1.5 text-[11px]' : 'px-3 py-2 text-xs'
        } ${
          open
            ? 'border-purple-400 ring-2 ring-purple-500/20 dark:border-purple-500/60'
            : 'border-zinc-200 dark:border-zinc-800'
        }`}
      >
        <span
          className={`truncate ${monospace ? 'font-mono' : ''} ${
            selected ? '' : 'text-zinc-400 dark:text-zinc-500'
          }`}
        >
          {selected ? selected.label : placeholder}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel}
            style={menuStyle}
            className="overflow-y-auto rounded-xl border border-zinc-200 bg-white p-1 shadow-xl shadow-zinc-900/15 dark:border-zinc-700 dark:bg-[#0D0E16] dark:shadow-black/50"
          >
            {normalizedOptions.length === 0 ? (
              <p className="px-2.5 py-3 text-center text-[11px] text-zinc-500 dark:text-zinc-400">
                No options available.
              </p>
            ) : (
              normalizedOptions.map((option) => {
                const isSelected = option.value === value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => {
                      onChange(option.value);
                      setOpen(false);
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] transition-colors ${
                      monospace ? 'font-mono' : ''
                    } ${
                      isSelected
                        ? 'bg-purple-500/10 text-purple-700 dark:bg-purple-500/15 dark:text-purple-300'
                        : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    <span className="truncate">{option.label}</span>
                    {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                  </button>
                );
              })
            )}
          </div>,
          document.body
        )}
    </div>
  );
};

const isFieldFilled = (field: ChannelField, values: Record<string, string>, aiModelMap?: AiModelMap): boolean => {
  const stored = values[field.key];
  if (field.type === 'select') {
    const options = resolveFieldOptions(field, values, aiModelMap);
    return stored !== undefined && stored !== '' ? options.includes(stored) : options.length > 0;
  }
  return stored !== undefined && stored.trim().length > 0;
};

const storageKeyFor = (customerUid: string) => `recovr_channel_setup_${customerUid}`;

const loadSetup = (customerUid: string): ChannelSetupState => {
  try {
    const raw = localStorage.getItem(storageKeyFor(customerUid));
    if (!raw) return { values: {}, connected: [] };
    const parsed = JSON.parse(raw) as Partial<ChannelSetupState>;
    const validIds = new Set<ChannelId>(CHANNELS.map((channel) => channel.id));
    return {
      values: parsed.values && typeof parsed.values === 'object' ? parsed.values : {},
      connected: Array.isArray(parsed.connected)
        ? parsed.connected.filter((id): id is ChannelId => validIds.has(id as ChannelId))
        : [],
    };
  } catch {
    return { values: {}, connected: [] };
  }
};

export const ChannelSetupModal: React.FC<ChannelSetupModalProps> = ({
  customerUid = 'local_user',
  customerEmail = '',
  allowedChannels = ALL_CHANNELS_ALLOWED,
  onOpenUpgrade,
  onClose,
  onToast,
}) => {
  const visibleChannels = useMemo(
    () => CHANNELS.filter((channel) => allowedChannels[channel.id] !== false),
    [allowedChannels]
  );
  const [setup, setSetup] = useState<ChannelSetupState>(() => loadSetup(customerUid));
  const [activeId, setActiveId] = useState<ChannelId>(() => visibleChannels[0]?.id || 'ai');
  const [aiKeyHint, setAiKeyHint] = useState('');
  const [callKeyHint, setCallKeyHint] = useState('');
  const [callKeyValidated, setCallKeyValidated] = useState(false);
  const [callKeyError, setCallKeyError] = useState('');
  const [followupVoice, setFollowupVoice] = useState<DialnexaVoice | null>(null);
  const [reminderVoice, setReminderVoice] = useState<DialnexaVoice | null>(null);
  const [savedFollowupVoice, setSavedFollowupVoice] = useState<DialnexaVoice | null>(null);
  const [savedReminderVoice, setSavedReminderVoice] = useState<DialnexaVoice | null>(null);
  const [reminderAgentName, setReminderAgentName] = useState('');
  const [followupAgentName, setFollowupAgentName] = useState('');
  const [savedReminderAgentName, setSavedReminderAgentName] = useState('');
  const [savedFollowupAgentName, setSavedFollowupAgentName] = useState('');
  const [reminderVoiceGender, setReminderVoiceGender] = useState<'female' | 'male'>('female');
  const [followupVoiceGender, setFollowupVoiceGender] = useState<'female' | 'male'>('female');
  const [reminderVoiceAutoMatched, setReminderVoiceAutoMatched] = useState(true);
  const [followupVoiceAutoMatched, setFollowupVoiceAutoMatched] = useState(true);
  const appliedPromptNamesRef = useRef<{ reminder: string; followup: string }>({
    reminder: DEFAULT_AGENT_NAME,
    followup: DEFAULT_AGENT_NAME,
  });
  const defaultPromptsRef = useRef<{ reminder: string; followup: string }>({
    reminder: '',
    followup: '',
  });
  const agentPrefsRef = useRef({
    reminderName: '',
    followupName: '',
    reminderGender: 'female' as 'female' | 'male',
    followupGender: 'female' as 'female' | 'male',
    reminderAuto: true,
    followupAuto: true,
  });
  const updateAgentPrefs = (patch: Partial<typeof agentPrefsRef.current>) => {
    agentPrefsRef.current = { ...agentPrefsRef.current, ...patch };
  };
  const [callVoices, setCallVoices] = useState<DialnexaVoice[]>([]);
  const [callVoiceQuery, setCallVoiceQuery] = useState('');
  const [isLoadingVoices, setIsLoadingVoices] = useState(false);
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);
  const [previewLoadingVoiceId, setPreviewLoadingVoiceId] = useState<string | null>(null);
  const [voicePreviewNote, setVoicePreviewNote] = useState('');
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const voicePreviewRequestRef = useRef(0);
  const voicePreviewBlobCacheRef = useRef<Map<string, string>>(new Map());
  const [isSavingAi, setIsSavingAi] = useState(false);
  const [isSavingCall, setIsSavingCall] = useState(false);
  const [callReminderPrompt, setCallReminderPrompt] = useState('');
  const [callFollowupPrompt, setCallFollowupPrompt] = useState('');
  const [savedCallReminderPrompt, setSavedCallReminderPrompt] = useState('');
  const [savedCallFollowupPrompt, setSavedCallFollowupPrompt] = useState('');
  const [defaultReminderPrompt, setDefaultReminderPrompt] = useState('');
  const [defaultFollowupPrompt, setDefaultFollowupPrompt] = useState('');
  const [aiPromptTarget, setAiPromptTarget] = useState<'reminder' | 'followup' | null>(null);
  const [aiCapsuleOpen, setAiCapsuleOpen] = useState(false);
  const [aiPromptGenerating, setAiPromptGenerating] = useState(false);
  const [aiPromptError, setAiPromptError] = useState('');
  const [aiPromptFlash, setAiPromptFlash] = useState<'reminder' | 'followup' | null>(null);
  const [callPhoneNumbers, setCallPhoneNumbers] = useState<string[]>([]);
  const [callPhoneNumber, setCallPhoneNumber] = useState<string>(
    () => String(setup.values.call?.phoneNumber || '')
  );
  const [callPhoneOptions, setCallPhoneOptions] = useState<DialnexaPhoneNumber[]>([]);
  const [isLoadingPhoneNumbers, setIsLoadingPhoneNumbers] = useState(false);
  const [isCheckingOwnedNumbers, setIsCheckingOwnedNumbers] = useState(false);
  const [ownedNumbersChecked, setOwnedNumbersChecked] = useState(false);
  const [phoneKycRequired, setPhoneKycRequired] = useState(false);
  const [buyingPhoneNumber, setBuyingPhoneNumber] = useState<string | null>(null);
  const [isRemovingCallKey, setIsRemovingCallKey] = useState(false);
  const [phoneCountry, setPhoneCountry] = useState('');
  const [phoneType, setPhoneType] = useState('tollfree');
  const [phoneRegion, setPhoneRegion] = useState('');
  const [phoneRates, setPhoneRates] = useState<Record<string, number>>(BASELINE_RATES);
  const [aiModelMap, setAiModelMap] = useState<AiModelMap>(FALLBACK_AI_MODELS);
  const lastCheckedCallKeyRef = useRef('');
  const lastFetchedAgentsKeyRef = useRef('');
  const [showNumberPicker, setShowNumberPicker] = useState(false);
  const [editingVoiceFor, setEditingVoiceFor] = useState<CallAgentVoiceKind | null>(null);
  const [showAgentBrowser, setShowAgentBrowser] = useState(false);
  const [callNumberConfirmed, setCallNumberConfirmed] = useState(false);
  const [callFocus, setCallFocus] = useState<CallFocus>(null);
  const loadedVoicesForStepRef = useRef('');
  const [callAgentId, setCallAgentId] = useState(() => String(setup.values.call?.agentId || ''));
  const [savedCallAgentId, setSavedCallAgentId] = useState('');
  const [savedFollowupAgentId, setSavedFollowupAgentId] = useState('');
  const [savedReminderAgentId, setSavedReminderAgentId] = useState('');
  const [callAgentName, setCallAgentName] = useState(() => String(setup.values.call?.agentName || ''));
  const [callAgentVersion, setCallAgentVersion] = useState(() =>
    String(setup.values.call?.agentVersion || '')
  );
  const [callAgentVoiceId, setCallAgentVoiceId] = useState(() =>
    String(setup.values.call?.agentVoiceId || '')
  );
  const [callAgents, setCallAgents] = useState<DialnexaAgent[]>([]);
  const [callAgentQuery, setCallAgentQuery] = useState('');
  const [isLoadingAgents, setIsLoadingAgents] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [agentDetail, setAgentDetail] = useState<DialnexaAgentDetail | null>(null);
  const [isLoadingAgentDetail, setIsLoadingAgentDetail] = useState(false);
  const [agentWelcomeMessage, setAgentWelcomeMessage] = useState('');
  const [agentBoostedKeywords, setAgentBoostedKeywords] = useState('');
  const [agentSilenceSeconds, setAgentSilenceSeconds] = useState('20');
  const [agentRingSeconds, setAgentRingSeconds] = useState('20');
  const [agentMaxDurationSeconds, setAgentMaxDurationSeconds] = useState('600');
  const [isPublishingAgent, setIsPublishingAgent] = useState(false);
  const agentListRequestRef = useRef(0);
  const agentDetailRequestRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    fetchLiveExchangeRates().then((snapshot) => {
      if (!cancelled && snapshot?.rates) setPhoneRates(snapshot.rates);
    }).catch(() => {
      // Keep baseline rates so number prices can still be approximated.
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const resetAgentBrowser = () => {
    agentListRequestRef.current += 1;
    agentDetailRequestRef.current += 1;
    setCallAgents([]);
    setCallAgentQuery('');
    setSelectedAgentId('');
    setAgentDetail(null);
    setIsLoadingAgents(false);
    setIsLoadingAgentDetail(false);
  };

  /** Remember which agent the chosen calling voice belongs to. */
  const persistCallAgent = (agent: DialnexaAgent) => {
    const id = String(agent.id || '').trim();
    if (!id) return;

    const name = String(agent.name || '').trim() || id;
    const version = String(agent.versionNumber || '').trim();
    const voiceId = String(agent.voiceId || '').trim();

    setCallAgentId(id);
    setCallAgentName(name);
    setCallAgentVersion(version);
    setCallAgentVoiceId(voiceId);

    setSetup((prev) => ({
      ...prev,
      values: {
        ...prev.values,
        call: {
          ...(prev.values.call || {}),
          agentId: id,
          agentName: name,
          agentVersion: version,
          agentVoiceId: voiceId,
        },
      },
    }));
  };

  const clearCallAgentSelection = () => {
    setCallAgentId('');
    setCallAgentName('');
    setCallAgentVersion('');
    setCallAgentVoiceId('');
    setSetup((prev) => ({
      ...prev,
      values: {
        ...prev.values,
        call: stripCallAgentValues(prev.values.call || {}),
      },
    }));
  };

  useEffect(() => {
    let cancelled = false;
    const loadAiModels = async () => {
      // Prefer server API (service role) so model catalog loads even when
      // Miscellaneous RLS blocks anon reads.
      try {
        const res = await fetch('/api/ai-models');
        if (res.ok) {
          const payload = await res.json().catch(() => ({} as any));
          const models = payload?.models;
          if (!cancelled && models && typeof models === 'object' && Object.keys(models).length > 0) {
            setAiModelMap(models as AiModelMap);
            return;
          }
        }
      } catch {
        // fall back to direct Supabase read below
      }

      if (!supabase) return;
      const { data, error } = await supabase
        .from('Miscellaneous')
        .select('"AI Models"')
        .order('id', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (cancelled || error || !data) return;
      const parsed = parseAiModelRows((data as Record<string, unknown>)['AI Models']);
      if (Object.keys(parsed).length) setAiModelMap(parsed);
    };
    void loadAiModels();
    return () => { cancelled = true; };
  }, []);

  const activeChannel =
    visibleChannels.find((channel) => channel.id === activeId) || visibleChannels[0] || CHANNELS[0];
  const ActiveIcon = activeChannel.icon;
  const activeValues = setup.values[activeChannel.id] || {};
  const isConnected = setup.connected.includes(activeChannel.id);
  const visibleIds = useMemo(() => new Set(visibleChannels.map((channel) => channel.id)), [visibleChannels]);
  const connectedCount = setup.connected.filter((id) => visibleIds.has(id)).length;
  const hasLockedChannels = visibleChannels.length < CHANNELS.length;
  const serverStoredChannelNames = (['ai', 'call', 'whatsapp'] as const)
    .filter((id) => visibleIds.has(id))
    .map((id) => (id === 'ai' ? 'AI' : id === 'call' ? 'DialNexa' : 'WhatsApp'));

  useEffect(() => {
    if (activeChannel.id !== activeId) setActiveId(activeChannel.id);
  }, [activeChannel.id, activeId]);
  const isSaving = isSavingAi || isSavingCall;
  const enteredCallKey = String(setup.values.call?.apiKey || '').trim();
  const hasCallKey = Boolean(enteredCallKey || callKeyHint);
  const callKeyReady = Boolean(callKeyHint) || callKeyValidated;
  const selectedCallNumber = callPhoneNumber || callPhoneNumbers[0] || '';
  const reminderIdentityReady = Boolean(sanitizeAgentName(reminderAgentName)) && Boolean(reminderVoice);
  const followupIdentityReady = Boolean(sanitizeAgentName(followupAgentName)) && Boolean(followupVoice);
  const callPhase: CallPhase =
    !callKeyReady || callFocus === 'key'
      ? 'key'
      : callFocus === 'number' || !callNumberConfirmed || !selectedCallNumber
        ? 'number'
        : callFocus === 'reminder' || callFocus === 'followup'
          ? callFocus
          : !reminderIdentityReady
            ? 'reminder'
            : !followupIdentityReady
              ? 'followup'
              : 'reminder';

  const handleWhatsAppIntegrationChange = useCallback((integration: WhatsAppIntegration | null) => {
    const active = Boolean(integration?.status === 'active' && integration?.phone_number_id);
    setSetup((prev) => {
      const wasConnected = prev.connected.includes('whatsapp');
      const prevValues: Record<string, string> = prev.values.whatsapp || {};
      const nextWhatsappValues: Record<string, string> = active
        ? {
            ...prevValues,
            businessAccountId: integration?.waba_id || '',
            phoneNumberId: integration?.phone_number_id || '',
            webhookVerifyToken: prevValues.webhookVerifyToken || 'meta_shared_webhook',
          }
        : {};
      // Avoid a state update (and localStorage write) when nothing changed.
      if (
        wasConnected === active &&
        (!active ||
          (String(prevValues.businessAccountId || '') === String(nextWhatsappValues.businessAccountId || '') &&
            String(prevValues.phoneNumberId || '') === String(nextWhatsappValues.phoneNumberId || '')))
      ) {
        return prev;
      }
      const next: ChannelSetupState = {
        values: { ...prev.values, whatsapp: nextWhatsappValues },
        connected: active
          ? wasConnected ? prev.connected : [...prev.connected, 'whatsapp']
          : prev.connected.filter((id) => id !== 'whatsapp'),
      };
      persist(next);
      return next;
    });
  }, []);

  const handleEmailIntegrationChange = (integration: EmailIntegration | null) => {
    setSetup((prev) => {
      if (integration?.is_active) {
        const nextEmailValues = {
          ...(prev.values.email || {}),
          provider: prev.values.email?.provider || 'Google Workspace',
          senderEmail: prev.values.email?.senderEmail || integration.connected_email || '',
        };
        const next: ChannelSetupState = {
          values: { ...prev.values, email: nextEmailValues },
          connected: prev.connected.includes('email')
            ? prev.connected
            : [...prev.connected, 'email'],
        };
        persist(next);
        return next;
      }

      if (prev.connected.includes('email')) {
        const next: ChannelSetupState = {
          ...prev,
          connected: prev.connected.filter((id) => id !== 'email'),
        };
        persist(next);
        return next;
      }
      return prev;
    });
  };

  useEffect(() => {
    let cancelled = false;
    void getEmailIntegration(customerUid).then((integration) => {
      if (!cancelled && integration?.is_active) {
        handleEmailIntegrationChange(integration);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [customerUid]);

  // Hydrate the AI channel from the Credentials row. The key itself is never
  // returned; only its last four characters are used as a placeholder hint.
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams();
    if (customerUid && customerUid !== 'local_user') params.set('uid', customerUid);
    if (customerEmail) params.set('email', customerEmail);
    if (![...params.keys()].length) return;

    fetch(`/api/ai-credentials?${params.toString()}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        // A failed request (offline / static host) leaves the browser-local
        // setup untouched; a successful response is the source of truth.
        if (cancelled || !data) return;
        setAiKeyHint(typeof data.keyHint === 'string' ? data.keyHint : '');
        setSetup((prev) => {
          const previousAi = prev.values.ai || {};
          const aiValues = {
            ...previousAi,
            provider: PROVIDER_DISPLAY[data.provider] || previousAi.provider || 'OpenAI',
            model: data.model || previousAi.model || '',
            apiKey: '',
          };
          return {
            ...prev,
            values: { ...prev.values, ai: aiValues },
            connected: data.configured
              ? prev.connected.includes('ai')
                ? prev.connected
                : [...prev.connected, 'ai']
              : prev.connected.filter((id) => id !== 'ai'),
          };
        });
      })
      .catch(() => {
        // Offline / static host: keep the browser-local setup as-is.
      });

    return () => {
      cancelled = true;
    };
  }, [customerUid, customerEmail]);

  // Hydrate the Call channel from Credentials.call_key. Only the last four
  // characters are returned; the key itself never reaches the browser.
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams();
    if (customerUid && customerUid !== 'local_user') params.set('uid', customerUid);
    if (customerEmail) params.set('email', customerEmail);
    if (![...params.keys()].length) return;

    fetch(`/api/call-credentials?${params.toString()}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const numbers = normalizeSavedPhoneNumbers(data.phoneNumbers);
        const preferredNumber = String(data.phoneNumber || '').trim();
        setCallPhoneNumbers(numbers);
        setCallNumberConfirmed(numbers.length > 0);
        setCallPhoneNumber(
          (current) =>
            (preferredNumber && numbers.includes(preferredNumber) ? preferredNumber : '') ||
            (current && numbers.includes(current) ? current : '') ||
            numbers[0] ||
            ''
        );

        // The server stores followup/reminder agent IDs (and legacy agentId).
        const savedFollowupId = String(data.followupAgentId || '').trim();
        const savedReminderId = String(data.reminderAgentId || '').trim();
        const savedAgentId = String(data.agentId || savedFollowupId || savedReminderId || '').trim();
        const localAgentId = String(setup.values.call?.agentId || '').trim();
        const replaceAgent = savedAgentId !== localAgentId;
        setSavedCallAgentId(savedAgentId);
        setSavedFollowupAgentId(savedFollowupId);
        setSavedReminderAgentId(savedReminderId);
        if (replaceAgent) {
          setCallAgentId(savedAgentId);
          setCallAgentName('');
          setCallAgentVersion('');
          setCallAgentVoiceId('');
        }
        const loadedReminderPrompt = typeof data.reminderPrompt === 'string' ? data.reminderPrompt : '';
        const loadedFollowupPrompt = typeof data.followupPrompt === 'string' ? data.followupPrompt : '';
        setSavedCallReminderPrompt(loadedReminderPrompt);
        setSavedCallFollowupPrompt(loadedFollowupPrompt);
        // Prefill with saved value; if none, keep default (loaded from Miscellaneous).
        if (loadedReminderPrompt.trim()) setCallReminderPrompt(loadedReminderPrompt);
        if (loadedFollowupPrompt.trim()) setCallFollowupPrompt(loadedFollowupPrompt);
        const withSavedAgent = (previousCall: Record<string, string>) =>
          replaceAgent
            ? {
                ...stripCallAgentValues(previousCall),
                ...(savedAgentId ? { agentId: savedAgentId } : {}),
              }
            : previousCall;

        if (!data.hasKey) {
          setFollowupVoice(null);
          setReminderVoice(null);
          setSavedFollowupVoice(null);
          setSavedReminderVoice(null);
          setReminderAgentName('');
          setFollowupAgentName('');
          setSavedReminderAgentName('');
          setSavedFollowupAgentName('');
          setReminderVoiceGender('female');
          setFollowupVoiceGender('female');
          setReminderVoiceAutoMatched(true);
          setFollowupVoiceAutoMatched(true);
          appliedPromptNamesRef.current = { reminder: DEFAULT_AGENT_NAME, followup: DEFAULT_AGENT_NAME };
          updateAgentPrefs({
            reminderName: '',
            followupName: '',
            reminderGender: 'female',
            followupGender: 'female',
            reminderAuto: true,
            followupAuto: true,
          });
          setSetup((prev) => ({
            ...prev,
            values: {
              ...prev.values,
              call: withSavedAgent(prev.values.call || {}),
            },
            connected: prev.connected.includes('call')
              ? prev.connected.filter((id) => id !== 'call')
              : prev.connected,
          }));
          return;
        }

        setCallKeyHint(typeof data.keyHint === 'string' ? data.keyHint : '');
        const legacyVoice = normalizeVoicePayload(data.voice);
        const nextFollowupVoice =
          normalizeVoicePayload(data.followupVoice) ||
          normalizeVoicePayload(data.voices?.followup) ||
          legacyVoice;
        const nextReminderVoice =
          normalizeVoicePayload(data.reminderVoice) ||
          normalizeVoicePayload(data.voices?.reminder) ||
          legacyVoice;
        setSavedFollowupVoice(nextFollowupVoice);
        setSavedReminderVoice(nextReminderVoice);
        setFollowupVoice(nextFollowupVoice);
        setReminderVoice(nextReminderVoice);
        const storedReminderName = String(
          data.reminderAgentName ?? data.agentNames?.reminder ?? ''
        );
        const storedFollowupName = String(
          data.followupAgentName ?? data.agentNames?.followup ?? ''
        );
        const nextReminderName = sanitizeAgentName(storedReminderName) || DEFAULT_AGENT_NAME;
        const nextFollowupName = sanitizeAgentName(storedFollowupName) || DEFAULT_AGENT_NAME;
        const nextReminderGender =
          inferAgentNameGender(nextReminderName) ||
          normalizeVoiceGender(nextReminderVoice?.gender) ||
          'female';
        const nextFollowupGender =
          inferAgentNameGender(nextFollowupName) ||
          normalizeVoiceGender(nextFollowupVoice?.gender) ||
          'female';
        setReminderAgentName(nextReminderName);
        setFollowupAgentName(nextFollowupName);
        setSavedReminderAgentName(nextReminderName);
        setSavedFollowupAgentName(nextFollowupName);
        setReminderVoiceGender(nextReminderGender);
        setFollowupVoiceGender(nextFollowupGender);
        setReminderVoiceAutoMatched(!nextReminderVoice);
        setFollowupVoiceAutoMatched(!nextFollowupVoice);
        appliedPromptNamesRef.current = { reminder: nextReminderName, followup: nextFollowupName };
        updateAgentPrefs({
          reminderName: nextReminderName,
          followupName: nextFollowupName,
          reminderGender: nextReminderGender,
          followupGender: nextFollowupGender,
          reminderAuto: !nextReminderVoice,
          followupAuto: !nextFollowupVoice,
        });
        if (!loadedReminderPrompt.trim() && defaultPromptsRef.current.reminder) {
          setCallReminderPrompt(
            applyAgentIdentityToPrompt(defaultPromptsRef.current.reminder, { name: nextReminderName })
          );
        }
        if (!loadedFollowupPrompt.trim() && defaultPromptsRef.current.followup) {
          setCallFollowupPrompt(
            applyAgentIdentityToPrompt(defaultPromptsRef.current.followup, { name: nextFollowupName })
          );
        }
        setCallVoices(
          [nextFollowupVoice, nextReminderVoice].filter(
            (voice, index, all): voice is DialnexaVoice =>
              Boolean(voice) && all.findIndex((other) => other?.id === voice?.id) === index
          )
        );
        setSetup((prev) => {
          const previousCall = prev.values.call || {};
          const chosenNumber =
            (preferredNumber && numbers.includes(preferredNumber) ? preferredNumber : '') ||
            (previousCall.phoneNumber && numbers.includes(previousCall.phoneNumber)
              ? previousCall.phoneNumber
              : '') ||
            numbers[0] ||
            '';
          return {
            ...prev,
            values: {
              ...prev.values,
              call: { ...withSavedAgent(previousCall), apiKey: '', phoneNumber: chosenNumber },
            },
            connected: data.configured
              ? prev.connected.includes('call') ? prev.connected : [...prev.connected, 'call']
              : prev.connected.filter((id) => id !== 'call'),
          };
        });
      })
      .catch(() => {
        // Offline / static host: keep the browser-local setup as-is.
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerUid, customerEmail]);

  // The server stores only the agent id. Once the agent list arrives, refill the
  // browser-local name/version/voice so a reload can still PATCH the agent.
  useEffect(() => {
    const id = String(callAgentId || '').trim();
    if (!id || !callAgents.length) return;
    const agent = callAgents.find((entry) => entry.id === id);
    if (!agent) return;

    const name = String(agent.name || '').trim();
    const version = String(agent.versionNumber || '').trim();
    const voiceId = String(agent.voiceId || '').trim();
    if (!callAgentName && name) setCallAgentName(name);
    if (!callAgentVersion && version) setCallAgentVersion(version);
    if (!callAgentVoiceId && voiceId) setCallAgentVoiceId(voiceId);

    setSetup((prev) => {
      const call = prev.values.call || {};
      if (call.agentName && call.agentVersion && call.agentVoiceId) return prev;
      return {
        ...prev,
        values: {
          ...prev.values,
          call: {
            ...call,
            agentName: call.agentName || name,
            agentVersion: call.agentVersion || version,
            agentVoiceId: call.agentVoiceId || voiceId,
          },
        },
      };
    });
  }, [callAgents, callAgentId, callAgentName, callAgentVersion, callAgentVoiceId]);

  function stopVoicePreview() {
    voicePreviewRequestRef.current += 1;
    if (voiceAudioRef.current) {
      voiceAudioRef.current.onended = null;
      voiceAudioRef.current.onerror = null;
      voiceAudioRef.current.pause();
      voiceAudioRef.current.src = '';
      voiceAudioRef.current = null;
    }
    setPreviewingVoiceId(null);
    setPreviewLoadingVoiceId(null);
  }

  useEffect(() => {
    const blobCache = voicePreviewBlobCacheRef.current;
    return () => {
      voicePreviewRequestRef.current += 1;
      if (voiceAudioRef.current) {
        voiceAudioRef.current.onended = null;
        voiceAudioRef.current.onerror = null;
        voiceAudioRef.current.pause();
        voiceAudioRef.current.src = '';
        voiceAudioRef.current = null;
      }
      for (const objectUrl of blobCache.values()) {
        URL.revokeObjectURL(objectUrl);
      }
      blobCache.clear();
    };
  }, []);

  const playVoiceSampleAudio = (voice: DialnexaVoice, audioUrl: string, requestToken: number) => {
    if (requestToken !== voicePreviewRequestRef.current) return;
    const audio = new Audio(audioUrl);
    voiceAudioRef.current = audio;
    setPreviewLoadingVoiceId(null);
    setPreviewingVoiceId(voice.id);
    setVoicePreviewNote(`Playing the DialNexa sample for ${voice.name}.`);
    const stop = () => {
      if (voiceAudioRef.current === audio) voiceAudioRef.current = null;
      setPreviewingVoiceId((current) => (current === voice.id ? null : current));
    };
    audio.onended = stop;
    audio.onerror = () => {
      stop();
      setVoicePreviewNote(`Could not play the DialNexa sample for ${voice.name}.`);
    };
    void audio.play().catch(() => {
      stop();
      setVoicePreviewNote(`Could not play the DialNexa sample for ${voice.name}.`);
    });
  };

  const previewVoice = async (voice: DialnexaVoice) => {
    if (previewingVoiceId === voice.id || previewLoadingVoiceId === voice.id) {
      stopVoicePreview();
      setVoicePreviewNote('');
      return;
    }

    stopVoicePreview();
    const requestToken = voicePreviewRequestRef.current;
    setVoicePreviewNote('');

    const cachedObjectUrl = voicePreviewBlobCacheRef.current.get(voice.id);
    if (cachedObjectUrl) {
      playVoiceSampleAudio(voice, cachedObjectUrl, requestToken);
      return;
    }

    const keyField = activeChannel.fields.find((field) => field.key === 'apiKey');
    const apiKey = keyField ? getFieldValue(keyField).trim() : '';
    if (!apiKey && !callKeyHint) {
      setVoicePreviewNote('Add or connect your DialNexa API key to hear this voice.');
      return;
    }

    setPreviewLoadingVoiceId(voice.id);
    setVoicePreviewNote(`Loading the DialNexa sample for ${voice.name}…`);

    try {
      const response = await fetch('/api/dialnexa-voices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'preview',
          voiceId: voice.id,
          uid: customerUid,
          email: customerEmail,
          ...(apiKey ? { apiKey } : {}),
        }),
      });
      if (!response.ok) {
        const raw = await response.text().catch(() => '');
        let message = '';
        try {
          const parsed = raw ? (JSON.parse(raw) as { error?: string }) : {};
          message = String(parsed.error || '').trim();
        } catch {
          message = raw.slice(0, 200);
        }
        throw new Error(message || `Could not load a sample for ${voice.name}.`);
      }

      const arrayBuffer = await response.arrayBuffer();
      if (requestToken !== voicePreviewRequestRef.current) return;
      if (!arrayBuffer.byteLength) {
        throw new Error(`DialNexa returned an empty sample for ${voice.name}.`);
      }

      const objectUrl = URL.createObjectURL(new Blob([arrayBuffer], { type: 'audio/mpeg' }));
      voicePreviewBlobCacheRef.current.set(voice.id, objectUrl);
      playVoiceSampleAudio(voice, objectUrl, requestToken);
    } catch (error) {
      if (requestToken !== voicePreviewRequestRef.current) return;
      setPreviewLoadingVoiceId(null);
      setVoicePreviewNote(
        error instanceof Error ? error.message : `Could not play a sample for ${voice.name}.`
      );
    }
  };

  const getFieldValue = (field: ChannelField): string => {
    const stored = activeValues[field.key];
    if (field.type === 'select') {
      const options = resolveFieldOptions(field, activeValues, aiModelMap);
      if (stored !== undefined && stored !== null && options.includes(stored)) return stored;
      return options[0] || '';
    }
    if (stored !== undefined && stored !== null) return stored;
    return '';
  };

  const filteredCallVoices = useMemo(() => {
    const query = callVoiceQuery.trim().toLowerCase();
    if (!query) return callVoices;
    return callVoices.filter((voice) =>
      [voice.name, voice.provider, voice.gender, voice.accent].some((value) =>
        String(value || '').toLowerCase().includes(query)
      )
    );
  }, [callVoices, callVoiceQuery]);

  const filteredCallAgents = useMemo(() => {
    const query = callAgentQuery.trim().toLowerCase();
    if (!query) return callAgents;
    return callAgents.filter((agent) =>
      [
        agent.name,
        agent.description,
        agent.pipeline,
        agent.agentType,
        agent.status,
        agent.voice,
        agent.language,
        agent.llm,
      ].some((value) => String(value || '').toLowerCase().includes(query))
    );
  }, [callAgents, callAgentQuery]);

  const handleLoadVoices = async () => {
    const keyField = activeChannel.fields.find((field) => field.key === 'apiKey');
    const apiKey = keyField ? getFieldValue(keyField).trim() : '';

    if (!apiKey && !callKeyHint) {
      onToast?.(
        'warning',
        'DialNexa key needed',
        'Enter your DialNexa API key above, then load the voice catalogue.'
      );
      return;
    }

    setIsLoadingVoices(true);
    try {
      let response: Response;
      if (apiKey) {
        response = await fetch('/api/dialnexa-voices', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uid: customerUid, email: customerEmail, apiKey }),
        });
      } else {
        const params = new URLSearchParams();
        if (customerUid && customerUid !== 'local_user') params.set('uid', customerUid);
        if (customerEmail) params.set('email', customerEmail);
        response = await fetch(`/api/dialnexa-voices?${params.toString()}`);
      }

      const raw = await response.text().catch(() => '');
      let data: { success?: boolean; error?: string; voices?: unknown[] } = {};
      try {
        data = raw ? (JSON.parse(raw) as typeof data) : {};
      } catch {
        data = { error: raw.slice(0, 200) || `Request failed (${response.status}).` };
      }

      if (!response.ok || !data.success) {
        throw new Error(data.error || `Could not load DialNexa voices (HTTP ${response.status}).`);
      }

      const voices = Array.isArray(data.voices)
        ? data.voices
            .map((voice) => normalizeVoicePayload(voice))
            .filter((voice): voice is DialnexaVoice => Boolean(voice))
        : [];

      setCallVoices(voices);
      const pickForAgent = (current: DialnexaVoice | null, which: CallAgentVoiceKind) => {
        if (!voices.length) return current;
        const prefs = agentPrefsRef.current;
        const gender = which === 'reminder' ? prefs.reminderGender : prefs.followupGender;
        const auto = which === 'reminder' ? prefs.reminderAuto : prefs.followupAuto;
        if (current && !auto) return voices.find((voice) => voice.id === current.id) || current;
        return pickVoiceForGender(voices, gender) || current;
      };
      setFollowupVoice((current) => pickForAgent(current, 'followup'));
      setReminderVoice((current) => pickForAgent(current, 'reminder'));

      if (!voices.length) {
        onToast?.(
          'info',
          'No voices returned',
          'DialNexa did not return any voices for this key. Check the workspace and try again.'
        );
      }
    } catch (error) {
      onToast?.(
        'warning',
        'Could not load voices',
        error instanceof Error ? error.message : 'Check the DialNexa key and try again.'
      );
    } finally {
      setIsLoadingVoices(false);
    }
  };

  // Voices load on their own once a number is confirmed and an agent voice step
  // opens, and again when reopening that agent's voice picker.
  useEffect(() => {
    if (activeId !== 'call') return;
    if (!callKeyReady || !callNumberConfirmed || !selectedCallNumber) return;
    if (callPhase !== 'reminder' && callPhase !== 'followup') return;

    const activeVoice = callPhase === 'reminder' ? reminderVoice : followupVoice;
    const pickerOpen = editingVoiceFor === callPhase;
    if (activeVoice && !pickerOpen && callVoices.length) return;

    const keyToken = enteredCallKey || callKeyHint || '__saved__';
    const token = `${keyToken}:${selectedCallNumber}:${callPhase}:${pickerOpen ? 'picker' : 'auto'}:${activeVoice ? 'has' : 'none'}:${callVoices.length ? 'loaded' : 'empty'}`;
    if (loadedVoicesForStepRef.current === token) return;
    loadedVoicesForStepRef.current = token;
    void handleLoadVoices();
    // handleLoadVoices closes over the latest key and is intentionally not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, callKeyReady, callNumberConfirmed, selectedCallNumber, callPhase, reminderVoice, followupVoice, editingVoiceFor, callVoices.length, enteredCallKey, callKeyHint]);

  const handleLoadAgents = async ({ silent = false }: { silent?: boolean } = {}) => {
    const keyField = activeChannel.fields.find((field) => field.key === 'apiKey');
    const apiKey = keyField ? getFieldValue(keyField).trim() : '';

    if (!apiKey && !callKeyHint) {
      if (!silent) {
        onToast?.(
          'warning',
          'DialNexa key needed',
          'Enter your DialNexa API key above, then load your agents.'
        );
      }
      return;
    }

    resetAgentBrowser();
    const requestId = agentListRequestRef.current;
    setIsLoadingAgents(true);
    try {
      let response: Response;
      if (apiKey) {
        response = await fetch('/api/dialnexa-agents', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uid: customerUid, email: customerEmail, apiKey }),
        });
      } else {
        const params = new URLSearchParams();
        if (customerUid && customerUid !== 'local_user') params.set('uid', customerUid);
        if (customerEmail) params.set('email', customerEmail);
        response = await fetch(`/api/dialnexa-agents?${params.toString()}`);
      }

      const raw = await response.text().catch(() => '');
      let data: { success?: boolean; error?: string; agents?: unknown[] } = {};
      try {
        data = raw ? (JSON.parse(raw) as typeof data) : {};
      } catch {
        data = { error: raw.slice(0, 200) || `Request failed (${response.status}).` };
      }

      if (!response.ok || !data.success) {
        throw new Error(data.error || `Could not load DialNexa agents (HTTP ${response.status}).`);
      }

      const agents = Array.isArray(data.agents)
        ? data.agents
            .map((agent) => normalizeAgentPayload(agent))
            .filter((agent): agent is DialnexaAgent => Boolean(agent))
        : [];

      if (agentListRequestRef.current !== requestId) return;
      setCallAgents(agents);

      if (!agents.length) {
        if (!silent) {
          onToast?.(
            'info',
            'No agents returned',
            'DialNexa did not return any agents for this key. Check the workspace and try again.'
          );
        }
      }
    } catch (error) {
      if (agentListRequestRef.current !== requestId) return;
      if (!silent) {
        onToast?.(
          'warning',
          'Could not load agents',
          error instanceof Error ? error.message : 'Check the DialNexa key and try again.'
        );
      }
    } finally {
      if (agentListRequestRef.current === requestId) {
        setIsLoadingAgents(false);
      }
    }
  };

  const handleOpenAgent = async (agent: DialnexaAgent) => {
    const keyField = activeChannel.fields.find((field) => field.key === 'apiKey');
    const apiKey = keyField ? getFieldValue(keyField).trim() : '';

    if (!apiKey && !callKeyHint) {
      onToast?.(
        'warning',
        'DialNexa key needed',
        'Enter your DialNexa API key above, then open an agent.'
      );
      return;
    }

    // Clicking the open agent again collapses the detail panel.
    if (selectedAgentId === agent.id && agentDetail && !isLoadingAgentDetail) {
      setSelectedAgentId('');
      setAgentDetail(null);
      return;
    }

    const requestId = agentDetailRequestRef.current + 1;
    agentDetailRequestRef.current = requestId;
    setSelectedAgentId(agent.id);
    setAgentDetail(null);
    setIsLoadingAgentDetail(true);
    persistCallAgent(agent);

    try {
      let response: Response;
      if (apiKey) {
        response = await fetch('/api/dialnexa-agents', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uid: customerUid,
            email: customerEmail,
            apiKey,
            id: agent.id,
          }),
        });
      } else {
        const params = new URLSearchParams();
        if (customerUid && customerUid !== 'local_user') params.set('uid', customerUid);
        if (customerEmail) params.set('email', customerEmail);
        params.set('id', agent.id);
        response = await fetch(`/api/dialnexa-agents?${params.toString()}`);
      }

      const raw = await response.text().catch(() => '');
      let data: { success?: boolean; error?: string; agent?: unknown } = {};
      try {
        data = raw ? (JSON.parse(raw) as typeof data) : {};
      } catch {
        data = { error: raw.slice(0, 200) || `Request failed (${response.status}).` };
      }

      if (!response.ok || !data.success) {
        throw new Error(
          data.error || `Could not load that agent's details (HTTP ${response.status}).`
        );
      }

      const detail = normalizeAgentDetailPayload(data.agent);
      if (!detail) {
        throw new Error('DialNexa did not return any details for that agent.');
      }

      if (agentDetailRequestRef.current !== requestId) return;
      setAgentDetail(detail);
      persistCallAgent({
        ...agent,
        name: detail.name || agent.name,
        versionNumber: detail.versionNumber || agent.versionNumber,
        voiceId: detail.voiceId || agent.voiceId,
      });
    } catch (error) {
      if (agentDetailRequestRef.current !== requestId) return;
      setSelectedAgentId('');
      setAgentDetail(null);
      onToast?.(
        'warning',
        'Could not load agent',
        error instanceof Error ? error.message : 'Check the DialNexa key and try again.'
      );
    } finally {
      if (agentDetailRequestRef.current === requestId) {
        setIsLoadingAgentDetail(false);
      }
    }
  };

  const syncAgentEditorFromDetail = (detail: DialnexaAgentDetail) => {
    const raw = detail.raw || {};
    const currentVersion =
      (raw.current_version && typeof raw.current_version === 'object'
        ? (raw.current_version as Record<string, unknown>)
        : null) ||
      (Array.isArray(raw.versions)
        ? (raw.versions as Record<string, unknown>[]).find(
            (version) => String(version?.version_number) === String(detail.versionNumber)
          ) || null
        : null) ||
      {};

    const rawString = (value: unknown): string =>
      value !== undefined && value !== null && typeof value !== 'object' ? String(value).trim() : '';
    const keywords = currentVersion.boosted_keywords ?? raw.boosted_keywords;
    const keywordText = Array.isArray(keywords)
      ? keywords.map((term) => rawString(term)).filter(Boolean).join(', ')
      : rawString(keywords);

    setAgentWelcomeMessage(
      (rawString(currentVersion.welcome_message) || detail.welcomeMessage || '').slice(0, 240)
    );
    setAgentBoostedKeywords(keywordText);
    setAgentSilenceSeconds(rawString(currentVersion.end_call_on_silence_sec) || '20');
    setAgentRingSeconds(rawString(currentVersion.ring_duration_sec) || '20');
    setAgentMaxDurationSeconds(rawString(currentVersion.max_call_duration_sec) || '600');
  };

  useEffect(() => {
    if (agentDetail) syncAgentEditorFromDetail(agentDetail);
  }, [agentDetail]);

  const handlePublishAgentConfig = async () => {
    if (!agentDetail) return;
    const keyField = activeChannel.fields.find((field) => field.key === 'apiKey');
    const apiKey = keyField ? getFieldValue(keyField).trim() : '';

    setIsPublishingAgent(true);
    try {
      const keywords = agentBoostedKeywords
        .split(/[\n,;|]+/)
        .map((term) => term.replace(/[^a-zA-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50))
        .filter(Boolean)
        .filter((term, index, all) => all.findIndex((other) => other.toLowerCase() === term.toLowerCase()) === index)
        .slice(0, 100);

      const isFollowupTarget =
        agentDetail.id === savedFollowupAgentId || agentDetail.name === 'Receivables FollowUp Agent';
      const isReminderTarget =
        agentDetail.id === savedReminderAgentId || agentDetail.name === 'Receivables Reminder Agent';
      const publishVoice = isFollowupTarget ? followupVoice : isReminderTarget ? reminderVoice : null;
      const publishPersonaName = isFollowupTarget
        ? sanitizeAgentName(followupAgentName)
        : isReminderTarget
          ? sanitizeAgentName(reminderAgentName)
          : '';
      const publishWelcome = publishPersonaName
        ? applyAgentIdentityToPrompt(agentWelcomeMessage, { name: publishPersonaName })
        : agentWelcomeMessage;
      const response = await fetch('/api/dialnexa-agents', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uid: customerUid,
          email: customerEmail,
          apiKey,
          action: 'publish',
          id: agentDetail.id,
          welcome_message: publishWelcome.slice(0, 240),
          boosted_keywords: keywords,
          end_call_on_silence_sec: Number(agentSilenceSeconds) || 20,
          ring_duration_sec: Number(agentRingSeconds) || 20,
          max_call_duration_sec: Number(agentMaxDurationSeconds) || 600,
          ...(publishVoice?.id ? { voice_id: publishVoice.id } : {}),
          is_published: true,
        }),
      });

      const raw = await response.text().catch(() => '');
      let data: { success?: boolean; error?: string; versionNumber?: number; agent?: unknown } = {};
      try {
        data = raw ? (JSON.parse(raw) as typeof data) : {};
      } catch {
        data = { error: raw.slice(0, 200) || `Request failed (${response.status}).` };
      }
      if (!response.ok || !data.success) {
        throw new Error(data.error || `Could not publish agent (HTTP ${response.status}).`);
      }

      onToast?.(
        'success',
        'Agent published',
        `${agentDetail.name} is live with the latest voice and guardrails.`
      );
      void handleLoadAgents({ silent: true });
    } catch (error) {
      onToast?.(
        'warning',
        'Agent not published',
        error instanceof Error ? error.message : 'Could not publish the DialNexa agent.'
      );
    } finally {
      setIsPublishingAgent(false);
    }
  };

  const checkOwnedNumbers = async (
    apiKeyOverride: string = enteredCallKey,
    { silent = false }: { silent?: boolean } = {}
  ) => {
    const apiKey = apiKeyOverride.trim();
    if (!apiKey && !callKeyHint) {
      setOwnedNumbersChecked(false);
      setCallKeyValidated(false);
      return false;
    }

    setIsCheckingOwnedNumbers(true);
    try {
      const response = await fetch('/api/dialnexa-phone-numbers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uid: customerUid,
          email: customerEmail,
          action: 'owned',
          apiKey,
        }),
      });

      const raw = await response.text().catch(() => '');
      let data: {
        success?: boolean;
        error?: string;
        phoneNumbers?: unknown[];
        count?: number;
        warning?: string;
      } = {};
      try {
        data = raw ? (JSON.parse(raw) as typeof data) : {};
      } catch {
        data = { error: raw.slice(0, 200) || `Request failed (${response.status}).` };
      }

      if (!response.ok || !data.success) {
        throw new Error(
          data.error || `Could not check DialNexa phone numbers (HTTP ${response.status}).`
        );
      }

      const numbers = normalizeSavedPhoneNumbers(data.phoneNumbers);
      if (numbers.length) {
        const onlyNumber = numbers[0];
        setCallPhoneNumbers([onlyNumber]);
        setCallPhoneNumber(onlyNumber);
        setShowNumberPicker(false);
        setSetup((prev) => ({
          ...prev,
          values: {
            ...prev.values,
            call: { ...(prev.values.call || {}), phoneNumber: onlyNumber },
          },
        }));
      }
      setPhoneKycRequired(false);
      setOwnedNumbersChecked(true);
      setCallKeyValidated(true);
      // Key verified: move it into the right-hand flowchart node and open the
      // next step immediately (no extra "continue" click).
      if (!silent) setCallFocus(null);
      setCallKeyError('');

      if (!silent) {
        if (numbers.length) {
          onToast?.(
            'success',
            'DialNexa key validated',
            `${numbers[0]} is already on your workspace and ready for calls.`
          );
        } else {
          onToast?.(
            'success',
            'DialNexa key validated',
            'Key works. Your workspace has no outbound number yet — buy one below to continue.'
          );
        }
      }
      return true;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Could not check DialNexa phone numbers.';
      if (/kyc|verification/i.test(message)) setPhoneKycRequired(true);
      if (apiKey || !callKeyHint) setCallKeyValidated(false);
      setCallKeyError(message);
      if (!silent) {
        onToast?.('warning', 'Key validation failed', message);
      }
      return false;
    } finally {
      setIsCheckingOwnedNumbers(false);
    }
  };

  // New key entry means the key must be validated again (first-time guided flow).
  useEffect(() => {
    setCallKeyValidated(false);
    setCallKeyError('');
  }, [enteredCallKey]);

  // As soon as a usable DialNexa key is pasted, validate it automatically and
  // check the workspace's own numbers. If one exists the purchase step is
  // skipped; if not, the number search below becomes the "get a new number" option.
  useEffect(() => {
    if (activeId !== 'call') return;

    const key = enteredCallKey || (callKeyHint ? '__saved__' : '');
    if (!key) {
      lastCheckedCallKeyRef.current = '';
      setOwnedNumbersChecked(false);
      setPhoneKycRequired(false);
      return;
    }

    const ready = Boolean(callKeyHint) || enteredCallKey.length >= 16;
    if (!ready || lastCheckedCallKeyRef.current === key) return;

    const timer = window.setTimeout(() => {
      lastCheckedCallKeyRef.current = key;
      // Pasted keys validate with feedback; saved-key hydration stays silent.
      void checkOwnedNumbers(enteredCallKey, { silent: !enteredCallKey });
    }, enteredCallKey ? 450 : 0);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, enteredCallKey, callKeyHint]);

  // Agents are read-only, so load them automatically as soon as a usable key is
  // present instead of making the user press "Load agents".
  useEffect(() => {
    if (activeId !== 'call') return;

    const key = enteredCallKey || (callKeyHint ? '__saved__' : '');
    if (!key) {
      lastFetchedAgentsKeyRef.current = '';
      return;
    }

    const ready = Boolean(callKeyHint) || enteredCallKey.length >= 16;
    if (!ready || lastFetchedAgentsKeyRef.current === key) return;

    const timer = window.setTimeout(() => {
      lastFetchedAgentsKeyRef.current = key;
      void handleLoadAgents({ silent: true });
    }, enteredCallKey ? 900 : 0);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, enteredCallKey, callKeyHint]);

  const handleLoadPhoneNumbers = async () => {
    const keyField = activeChannel.fields.find((field) => field.key === 'apiKey');
    const apiKey = keyField ? getFieldValue(keyField).trim() : '';

    if (!apiKey && !callKeyHint) {
      onToast?.(
        'warning',
        'DialNexa key needed',
        'Enter your DialNexa API key above, then load the available phone numbers.'
      );
      return;
    }

    setIsLoadingPhoneNumbers(true);
    try {
      const response = await fetch('/api/dialnexa-phone-numbers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uid: customerUid,
          email: customerEmail,
          action: 'available',
          apiKey,
          countryISO: phoneCountry,
          type: phoneType,
          region: phoneRegion.trim(),
        }),
      });

      const raw = await response.text().catch(() => '');
      let data: {
        success?: boolean;
        error?: string;
        phoneNumbers?: unknown[];
        providerId?: string;
        warning?: string;
      } = {};
      try {
        data = raw ? (JSON.parse(raw) as typeof data) : {};
      } catch {
        data = { error: raw.slice(0, 200) || `Request failed (${response.status}).` };
      }

      if (!response.ok || !data.success) {
        throw new Error(data.error || `Could not load phone numbers (HTTP ${response.status}).`);
      }

      const providerId = String(data.providerId ?? '').trim();
      const options = Array.isArray(data.phoneNumbers)
        ? data.phoneNumbers
            .map((number) => normalizePhoneNumberPayload(number))
            .filter((number): number is DialnexaPhoneNumber => Boolean(number))
            .map((number) => ({
              ...number,
              telephonyProviderId: number.telephonyProviderId || providerId,
              countryISO:
                number.countryISO ||
                phoneCountry ||
                inferCountryISOFromPhoneNumber(number.phoneNumber),
            }))
        : [];

      setCallPhoneOptions(options);
      setPhoneKycRequired(false);
      if (!options.length) {
        onToast?.(
          'info',
          'No phone numbers available',
          data.warning ||
            `DialNexa has no ${phoneType} numbers${phoneCountry ? ` for ${phoneCountry}` : ''} right now. Try another country, type or region.`
        );
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Check the DialNexa key and try again.';
      if (/kyc|verification/i.test(message)) setPhoneKycRequired(true);
      onToast?.('warning', 'Could not load phone numbers', message);
    } finally {
      setIsLoadingPhoneNumbers(false);
    }
  };

  const handleBuyPhoneNumber = async (option: DialnexaPhoneNumber) => {
    const keyField = activeChannel.fields.find((field) => field.key === 'apiKey');
    const apiKey = keyField ? getFieldValue(keyField).trim() : '';

    if (!apiKey && !callKeyHint) {
      onToast?.(
        'warning',
        'DialNexa key needed',
        'Enter your DialNexa API key above before buying a phone number.'
      );
      return;
    }

    if (!option.telephonyProviderId || !option.countryISO) {
      onToast?.(
        'warning',
        'Phone number details missing',
        'Reload the number list and try again. DialNexa did not return the provider or country for this number.'
      );
      return;
    }

    setBuyingPhoneNumber(option.phoneNumber);
    try {
      const response = await fetch('/api/dialnexa-phone-numbers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uid: customerUid,
          email: customerEmail,
          action: 'purchase',
          apiKey,
          phoneNumber: option.phoneNumber,
          telephonyProviderId: option.telephonyProviderId,
          countryISO: option.countryISO,
        }),
      });

      const raw = await response.text().catch(() => '');
      let data: {
        success?: boolean;
        error?: string;
        phoneNumber?: string;
        phoneNumbers?: unknown[];
      } = {};
      try {
        data = raw ? (JSON.parse(raw) as typeof data) : {};
      } catch {
        data = { error: raw.slice(0, 200) || `Request failed (${response.status}).` };
      }

      if (!response.ok || !data.success) {
        throw new Error(data.error || `Could not buy the phone number (HTTP ${response.status}).`);
      }

      const saved = normalizeSavedPhoneNumbers(data.phoneNumbers);
      const boughtNumber =
        saved[0] ||
        formatCallPhoneNumber(
          String(data.phoneNumber || option.phoneNumber || ''),
          option.countryISO
        );
      if (boughtNumber) {
        // Only one calling number is allowed, so the bought number replaces any
        // previous selection instead of being appended.
        setCallPhoneNumbers([boughtNumber]);
        setCallPhoneNumber(boughtNumber);
        setSetup((prev) => ({
          ...prev,
          values: {
            ...prev.values,
            call: { ...(prev.values.call || {}), phoneNumber: boughtNumber },
          },
        }));
      }
      setShowNumberPicker(false);
      setCallNumberConfirmed(true);
      setCallFocus(null);
      setCallPhoneOptions((current) =>
        current.filter((number) => number.phoneNumber !== option.phoneNumber)
      );
      setPhoneKycRequired(false);

      onToast?.(
        'success',
        'Phone number added',
        `${boughtNumber || option.phoneNumber} was bought and saved to your Voice Calls setup.`
      );

      // The agent voice cards load the catalogue once they open.
      if ((!reminderVoice || !followupVoice) && !callVoices.length) void handleLoadVoices();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Check the DialNexa key and try again.';
      if (/kyc|verification/i.test(message)) setPhoneKycRequired(true);
      onToast?.('warning', 'Phone number not bought', message);
    } finally {
      setBuyingPhoneNumber(null);
    }
  };

  const handleRemoveCallKey = async () => {
    setIsRemovingCallKey(true);
    try {
      const response = await fetch('/api/call-credentials', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: customerUid, email: customerEmail, keyOnly: true }),
      });

      const raw = await response.text().catch(() => '');
      let data: { success?: boolean; error?: string } = {};
      try {
        data = raw ? (JSON.parse(raw) as typeof data) : {};
      } catch {
        data = { error: raw.slice(0, 200) || `Request failed (${response.status}).` };
      }

      if (!response.ok || !data.success) {
        throw new Error(data.error || `Could not remove the DialNexa key (HTTP ${response.status}).`);
      }
    } catch (error) {
      onToast?.(
        'warning',
        'API key not removed',
        error instanceof Error ? error.message : 'Check the connection and try again.'
      );
      setIsRemovingCallKey(false);
      return;
    }

    stopVoicePreview();
    setVoicePreviewNote('');
    setCallKeyHint('');
    setCallKeyValidated(false);
    setCallKeyError('');
    setCallFocus(null);
    setFollowupVoice(null);
    setReminderVoice(null);
    setSavedFollowupVoice(null);
    setSavedReminderVoice(null);
    setReminderAgentName('');
    setFollowupAgentName('');
    setSavedReminderAgentName('');
    setSavedFollowupAgentName('');
    setReminderVoiceGender('female');
    setFollowupVoiceGender('female');
    setReminderVoiceAutoMatched(true);
    setFollowupVoiceAutoMatched(true);
    appliedPromptNamesRef.current = { reminder: DEFAULT_AGENT_NAME, followup: DEFAULT_AGENT_NAME };
    updateAgentPrefs({
      reminderName: '',
      followupName: '',
      reminderGender: 'female',
      followupGender: 'female',
      reminderAuto: true,
      followupAuto: true,
    });
    setCallVoices([]);
    setCallVoiceQuery('');
    setCallPhoneNumbers([]);
    setCallPhoneNumber('');
    setCallPhoneOptions([]);
    setOwnedNumbersChecked(false);
    setPhoneKycRequired(false);
    resetAgentBrowser();
    clearCallAgentSelection();
    setSavedCallAgentId('');
    setSavedFollowupAgentId('');
    setSavedReminderAgentId('');
    setShowNumberPicker(false);
    setEditingVoiceFor(null);
    setCallNumberConfirmed(false);
    setCallFocus(null);
    loadedVoicesForStepRef.current = '';
    lastCheckedCallKeyRef.current = '';
    lastFetchedAgentsKeyRef.current = '';

    const next: ChannelSetupState = {
      ...setup,
      values: {
        ...setup.values,
        call: { ...stripCallAgentValues(setup.values.call || {}), apiKey: '' },
      },
      connected: setup.connected.filter((id) => id !== 'call'),
    };
    setSetup(next);
    persist(next);
    onToast?.(
      'info',
      'DialNexa API key removed',
      'Add a key again to search phone numbers and finish Voice Calls setup.'
    );
    setIsRemovingCallKey(false);
  };

  const requiredFields = useMemo(
    () => activeChannel.fields.filter((field) => field.required),
    [activeChannel]
  );

  const isFieldSatisfied = (field: ChannelField): boolean => {
    const savedKeyHint =
      activeChannel.id === 'ai' ? aiKeyHint : activeChannel.id === 'call' ? callKeyHint : '';
    if (field.key === 'apiKey' && !getFieldValue(field).trim() && savedKeyHint) {
      return true;
    }
    return isFieldFilled(field, activeValues, aiModelMap);
  };

  const filledRequiredCount = requiredFields.filter(isFieldSatisfied).length;

  const persist = (next: ChannelSetupState) => {
    try {
      localStorage.setItem(storageKeyFor(customerUid), JSON.stringify(next));
    } catch {
      // Storage may be unavailable (private mode); keep the in-memory setup.
    }
  };

  /** Pick a voice for one agent and reveal that agent's prompt. */
  const chooseAgentVoice = (which: CallAgentVoiceKind, voice: DialnexaVoice) => {
    if (which === 'reminder') setReminderVoice(voice);
    else setFollowupVoice(voice);
    if (which === 'reminder') setReminderVoiceAutoMatched(false);
    else setFollowupVoiceAutoMatched(false);
    const voiceGender = normalizeVoiceGender(voice.gender);
    if (voiceGender) {
      if (which === 'reminder') setReminderVoiceGender(voiceGender);
      else setFollowupVoiceGender(voiceGender);
    }
    updateAgentPrefs(
      which === 'reminder'
        ? { reminderAuto: false, ...(voiceGender ? { reminderGender: voiceGender } : {}) }
        : { followupAuto: false, ...(voiceGender ? { followupGender: voiceGender } : {}) }
    );
    setEditingVoiceFor(null);
    setCallVoiceQuery('');
    stopVoicePreview();
    setVoicePreviewNote('');
    setCallFocus(which);
  };

  /** Name one agent: rewrite its persona identity everywhere in the prompt and match voice gender. */
  const handleAgentNameChange = (which: CallAgentVoiceKind, raw: string) => {
    const nextInput = cleanAgentNameInput(raw);
    const prevInput = which === 'reminder' ? reminderAgentName : followupAgentName;
    const nextClean = sanitizeAgentName(nextInput);

    if (which === 'reminder') setReminderAgentName(nextInput);
    else setFollowupAgentName(nextInput);
    updateAgentPrefs(which === 'reminder' ? { reminderName: nextInput } : { followupName: nextInput });

    if (!nextClean) return;

    const previousApplied = appliedPromptNamesRef.current[which];
    const rewritePrompt = (value: string) =>
      value
        ? applyAgentIdentityToPrompt(value, {
            name: nextClean,
            previousNames: [previousApplied, prevInput, DEFAULT_AGENT_NAME].filter(Boolean),
          }).slice(0, 12000)
        : value;
    if (which === 'reminder') setCallReminderPrompt((prev) => rewritePrompt(prev));
    else setCallFollowupPrompt((prev) => rewritePrompt(prev));
    appliedPromptNamesRef.current = { ...appliedPromptNamesRef.current, [which]: nextClean };

    const inferred = inferAgentNameGender(nextClean);
    if (!inferred) return;

    const currentVoice = which === 'reminder' ? reminderVoice : followupVoice;
    const currentAuto = which === 'reminder' ? reminderVoiceAutoMatched : followupVoiceAutoMatched;
    if (which === 'reminder') setReminderVoiceGender(inferred);
    else setFollowupVoiceGender(inferred);
    updateAgentPrefs(which === 'reminder' ? { reminderGender: inferred } : { followupGender: inferred });

    if (!currentVoice || currentAuto) {
      if (which === 'reminder') setReminderVoiceAutoMatched(true);
      else setFollowupVoiceAutoMatched(true);
      updateAgentPrefs(which === 'reminder' ? { reminderAuto: true } : { followupAuto: true });
      const picked = pickVoiceForGender(callVoices, inferred);
      if (picked) {
        if (which === 'reminder') setReminderVoice(picked);
        else setFollowupVoice(picked);
      }
    }
  };

  /** Explicit Female/Male override: filter voices and switch to a matching voice if needed. */
  const handleAgentGenderSelect = (which: CallAgentVoiceKind, gender: 'female' | 'male') => {
    if (which === 'reminder') setReminderVoiceGender(gender);
    else setFollowupVoiceGender(gender);
    updateAgentPrefs(which === 'reminder' ? { reminderGender: gender } : { followupGender: gender });

    const currentVoice = which === 'reminder' ? reminderVoice : followupVoice;
    if (!currentVoice || normalizeVoiceGender(currentVoice.gender) !== gender) {
      if (which === 'reminder') setReminderVoiceAutoMatched(true);
      else setFollowupVoiceAutoMatched(true);
      updateAgentPrefs(which === 'reminder' ? { reminderAuto: true } : { followupAuto: true });
      const picked = pickVoiceForGender(callVoices, gender);
      if (picked) {
        if (which === 'reminder') setReminderVoice(picked);
        else setFollowupVoice(picked);
      }
      if (!callVoices.length && !isLoadingVoices && callKeyReady) void handleLoadVoices();
    }
  };

  const switchCallFocus = (target: CallFocus) => {
    setCallFocus(target);
    setEditingVoiceFor(null);
    setCallVoiceQuery('');
    setAiCapsuleOpen(false);
    setAiPromptTarget(null);
    setAiPromptError('');
  };

  const handleFieldChange = (field: ChannelField, value: string) => {
    if (activeChannel.id === 'call' && field.key === 'apiKey') {
      stopVoicePreview();
      setVoicePreviewNote('');
      setCallVoices([]);
      setCallPhoneOptions([]);
      resetAgentBrowser();
      loadedVoicesForStepRef.current = '';
      setEditingVoiceFor(null);
      // A new key may belong to a different workspace, so drop any fetched
      // selection. Clearing the field falls back to the saved voices.
      clearCallAgentSelection();
      setFollowupVoice(value.trim() ? null : savedFollowupVoice);
      setReminderVoice(value.trim() ? null : savedReminderVoice);
      if (value.trim()) {
        setReminderVoiceAutoMatched(true);
        setFollowupVoiceAutoMatched(true);
        updateAgentPrefs({ reminderAuto: true, followupAuto: true });
      }
    }

    setSetup((prev) => {
      const currentValues = prev.values[activeChannel.id] || {};
      const nextValues: Record<string, string> = { ...currentValues, [field.key]: value };

      // When a dependency changes (e.g. provider), keep dependent selects on a
      // value that is valid for the new selection.
      activeChannel.fields.forEach((dependent) => {
        if (dependent.optionsBy?.field !== field.key) return;
        const options = resolveFieldOptions(dependent, nextValues, aiModelMap);
        if (!options.includes(nextValues[dependent.key])) {
          nextValues[dependent.key] = options[0] || '';
        }
      });

      return {
        ...prev,
        values: {
          ...prev.values,
          [activeChannel.id]: nextValues,
        },
      };
    });
  };

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams();
    if (customerUid && customerUid !== 'local_user') params.set('uid', customerUid);
    if (customerEmail) params.set('email', customerEmail);
    fetch(`/api/call-prompts?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data?.success) return;
        const defReminder = String(data.defaults?.reminder || '');
        const defFollowup = String(data.defaults?.followup || '');
        defaultPromptsRef.current = { reminder: defReminder, followup: defFollowup };
        setDefaultReminderPrompt(defReminder);
        setDefaultFollowupPrompt(defFollowup);
        const prefs = agentPrefsRef.current;
        const reminderName = sanitizeAgentName(prefs.reminderName);
        const followupName = sanitizeAgentName(prefs.followupName);
        const identifiedDefReminder = reminderName
          ? applyAgentIdentityToPrompt(defReminder, { name: reminderName })
          : defReminder;
        const identifiedDefFollowup = followupName
          ? applyAgentIdentityToPrompt(defFollowup, { name: followupName })
          : defFollowup;
        // If no saved/custom prompt exists yet, prefill with default from Miscellaneous.
        setCallReminderPrompt((prev) =>
          prev.trim()
            ? prev
            : identifiedDefReminder
        );
        setCallFollowupPrompt((prev) =>
          prev.trim()
            ? prev
            : identifiedDefFollowup
        );
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [customerUid, customerEmail]);

  /**
   * MorphOrb input handler. The instruction is the user's requested change;
   * the returned text is the rewritten prompt shown in the review textarea.
   */
  const handleAiCustomizePrompt = async (
    which: 'reminder' | 'followup',
    instruction: string
  ): Promise<string> => {
    const change = String(instruction || '').trim();
    if (!change) {
      const message = 'Please describe what you want to change.';
      setAiPromptError(message);
      return message;
    }

    const currentPrompt = which === 'reminder' ? callReminderPrompt : callFollowupPrompt;
    if (!currentPrompt.trim()) {
      const message = 'No prompt to customize yet.';
      setAiPromptError(message);
      return message;
    }

    setAiPromptError('');
    setAiCapsuleOpen(false);
    setAiPromptGenerating(true);
    try {
      const res = await fetch('/api/call-prompts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'customize',
          uid: customerUid,
          email: customerEmail,
          which,
          currentPrompt,
          instruction: change,
          agentName: sanitizeAgentName(which === 'reminder' ? reminderAgentName : followupAgentName),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success || !data?.prompt) {
        throw new Error(data?.error || 'Could not customize the prompt.');
      }

      const personaName = sanitizeAgentName(which === 'reminder' ? reminderAgentName : followupAgentName);
      const rawUpdated = String(data.prompt);
      const updated = (personaName ? applyAgentIdentityToPrompt(rawUpdated, { name: personaName }) : rawUpdated).slice(
        0,
        12000
      );
      if (which === 'reminder') setCallReminderPrompt(updated);
      else setCallFollowupPrompt(updated);
      setAiPromptFlash(which);
      window.setTimeout(() => setAiPromptFlash((cur) => (cur === which ? null : cur)), 1200);

      onToast?.(
        'success',
        'Prompt updated',
        'Review the AI-customized prompt, then click Create agent or Save changes.'
      );
      return updated;
    } catch (err: any) {
      const message = err?.message || 'Could not customize the prompt.';
      setAiPromptError(message);
      return `Could not customize the prompt: ${message}`;
    } finally {
      setAiPromptGenerating(false);
    }
  };

  const handleSave = async () => {
    const missing = requiredFields.filter((field) => !isFieldSatisfied(field));
    if (missing.length > 0) {
      onToast?.(
        'warning',
        `${activeChannel.name} setup incomplete`,
        `Add ${missing.map((field) => field.label).join(', ')} to connect this channel.`
      );
      return;
    }

    for (const field of activeChannel.fields) {
      const rawValue = getFieldValue(field).trim();
      if (!rawValue) continue;
      if (field.type === 'email') {
        const check = validateEmailFormat(rawValue);
        if (!check.isValid) {
          onToast?.('warning', `Invalid ${field.label}`, check.error || 'Enter a valid email address.');
          return;
        }
      } else if (field.type === 'tel') {
        const check = validatePhoneNumber(rawValue);
        if (!check.isValid) {
          onToast?.('warning', `Invalid ${field.label}`, check.error || 'Enter a valid phone number.');
          return;
        }
      }
    }

    const normalizedValues = activeChannel.fields.reduce<Record<string, string>>((acc, field) => {
      acc[field.key] = getFieldValue(field).trim();
      return acc;
    }, {});

    if (activeChannel.id === 'call' && callAgentId) {
      normalizedValues.agentId = callAgentId;
      normalizedValues.agentName = callAgentName;
      normalizedValues.agentVersion = callAgentVersion;
      normalizedValues.agentVoiceId = callAgentVoiceId;
    }

    if (activeChannel.id === 'ai') {
      const fieldByKey = (key: string) => activeChannel.fields.find((field) => field.key === key);
      const providerField = fieldByKey('provider');
      const modelField = fieldByKey('model');
      const keyField = fieldByKey('apiKey');
      const providerDisplay = providerField ? getFieldValue(providerField) : 'OpenAI';
      const model = modelField ? getFieldValue(modelField) : '';
      const apiKey = keyField ? getFieldValue(keyField).trim() : '';

      setIsSavingAi(true);
      try {
        const response = await fetch('/api/ai-credentials', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uid: customerUid,
            email: customerEmail,
            provider: PROVIDER_CANONICAL[providerDisplay] || providerDisplay,
            model,
            apiKey,
          }),
        });
        const data = (await response.json().catch(() => ({}))) as {
          success?: boolean;
          error?: string;
          keyHint?: string;
        };
        if (!response.ok || !data.success) {
          throw new Error(data.error || 'Could not save the AI model and key.');
        }

        // The browser never keeps the plaintext provider key.
        normalizedValues.apiKey = '';
        setAiKeyHint(data.keyHint || aiKeyHint);
        notifyAiCredentialsUpdated(true);
        onToast?.(
          'success',
          `${activeChannel.name} connected`,
          'Model saved and API key encrypted in your account. Extraction and the AI agent will use it.'
        );
      } catch (error) {
        onToast?.(
          'warning',
          'AI credentials not saved',
          error instanceof Error ? error.message : 'Could not save the AI model and key.'
        );
        return;
      } finally {
        setIsSavingAi(false);
      }
    }

    if (activeChannel.id === 'call') {
      const keyField = activeChannel.fields.find((field) => field.key === 'apiKey');
      const apiKey = keyField ? getFieldValue(keyField).trim() : '';

      if (!apiKey && !callKeyHint) {
        onToast?.(
          'warning',
          'DialNexa key needed',
          'Enter your DialNexa API key before connecting Voice Calls.'
        );
        return;
      }

      if (!callPhoneNumbers.length) {
        onToast?.(
          'warning',
          'Buy a phone number first',
          'Search for a DialNexa number and buy one before choosing the calling voice.'
        );
        return;
      }

      const phoneNumber = selectedCallNumber.trim();
      if (!phoneNumber || !callPhoneNumbers.includes(phoneNumber)) {
        onToast?.(
          'warning',
          'Choose a calling number',
          'Select the DialNexa number that outbound calls should use, then finalize the voice.'
        );
        return;
      }

      if (!reminderVoice || !followupVoice) {
        onToast?.(
          'warning',
          'Choose a voice for each agent',
          !reminderVoice
            ? 'Choose a voice for the Reminder agent before creating agents.'
            : 'Choose a voice for the FollowUp agent before creating agents.'
        );
        setCallFocus(!reminderVoice ? 'reminder' : 'followup');
        return;
      }

      const cleanReminderName = sanitizeAgentName(reminderAgentName);
      const cleanFollowupName = sanitizeAgentName(followupAgentName);
      if (!cleanReminderName || !cleanFollowupName) {
        onToast?.(
          'warning',
          'Name each agent',
          !cleanReminderName
            ? 'Give the Reminder agent a name so it can introduce itself with a matching voice.'
            : 'Give the FollowUp agent a name so it can introduce itself with a matching voice.'
        );
        setCallFocus(!cleanReminderName ? 'reminder' : 'followup');
        return;
      }

      normalizedValues.phoneNumber = phoneNumber;

      const savedNumber = String(setup.values.call?.phoneNumber || '').trim();
      const promptsUnchanged =
        callReminderPrompt === savedCallReminderPrompt &&
        callFollowupPrompt === savedCallFollowupPrompt;
      const namesUnchanged =
        savedReminderAgentName === cleanReminderName && savedFollowupAgentName === cleanFollowupName;
      const hasProvisionedAgents = Boolean(savedFollowupAgentId) && Boolean(savedReminderAgentId);
      const unchanged =
        !apiKey &&
        Boolean(callKeyHint) &&
        savedReminderVoice?.id === reminderVoice.id &&
        savedFollowupVoice?.id === followupVoice.id &&
        savedNumber === phoneNumber &&
        promptsUnchanged &&
        namesUnchanged &&
        hasProvisionedAgents;

      if (unchanged && isConnected) {
        normalizedValues.apiKey = '';
        onToast?.(
          'info',
          'Voice Calls already connected',
          `Reminder (${cleanReminderName}) uses ${reminderVoice.name} and FollowUp (${cleanFollowupName}) uses ${followupVoice.name} on ${phoneNumber}.`
        );
      } else {
        setIsSavingCall(true);
        try {
          const response = await fetch('/api/call-credentials', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              uid: customerUid,
              email: customerEmail,
              apiKey,
              phoneNumber,
              followupVoice,
              reminderVoice,
              followupAgentName: cleanFollowupName,
              reminderAgentName: cleanReminderName,
              reminderPrompt: callReminderPrompt,
              followupPrompt: callFollowupPrompt,
            }),
          });
          const raw = await response.text().catch(() => '');
          let data: {
            success?: boolean;
            error?: string;
            keyHint?: string;
            voice?: DialnexaVoice;
            followupVoice?: DialnexaVoice;
            reminderVoice?: DialnexaVoice;
            voices?: { followup?: DialnexaVoice; reminder?: DialnexaVoice };
            agentId?: string;
            followupAgentId?: string;
            reminderAgentId?: string;
            reminderPrompt?: string;
            followupPrompt?: string;
            followupAgentName?: string;
            reminderAgentName?: string;
            agentNames?: { followup?: string; reminder?: string };
            webhookSent?: boolean;
            webhookSkipped?: boolean;
            webhookError?: string;
            agentCreated?: boolean;
            webhookMessage?: string;
            agentSyncUpdated?: boolean;
            agentSyncWarnings?: string[];
            provisioned?: { warnings?: string[] } | null;
          } = {};
          try {
            data = raw ? (JSON.parse(raw) as typeof data) : {};
          } catch {
            data = { error: raw.slice(0, 200) || `Request failed (${response.status}).` };
          }
          if (!response.ok || !data.success) {
            throw new Error(
              data.error || `Could not finalize Voice Calls (HTTP ${response.status}).`
            );
          }

          // The browser never keeps the plaintext DialNexa key.
          normalizedValues.apiKey = '';
          setCallKeyHint(data.keyHint || callKeyHint);
          const nextFollowupAgentId = String(data.followupAgentId || '').trim();
          const nextReminderAgentId = String(data.reminderAgentId || '').trim();
          const nextAgentId = String(data.agentId || nextFollowupAgentId || nextReminderAgentId || callAgentId || '').trim();
          setSavedCallAgentId(nextAgentId);
          if (nextFollowupAgentId) {
            setSavedFollowupAgentId(nextFollowupAgentId);
            setCallAgentId((current) => current || nextFollowupAgentId);
          }
          if (nextReminderAgentId) setSavedReminderAgentId(nextReminderAgentId);
          const savedReminder =
            typeof data.reminderPrompt === 'string' ? data.reminderPrompt : callReminderPrompt;
          const savedFollowup =
            typeof data.followupPrompt === 'string' ? data.followupPrompt : callFollowupPrompt;
          setCallReminderPrompt(savedReminder);
          setCallFollowupPrompt(savedFollowup);
          setSavedCallReminderPrompt(savedReminder);
          setSavedCallFollowupPrompt(savedFollowup);
          const nextSavedReminderName =
            sanitizeAgentName(data.reminderAgentName ?? data.agentNames?.reminder) || cleanReminderName;
          const nextSavedFollowupName =
            sanitizeAgentName(data.followupAgentName ?? data.agentNames?.followup) || cleanFollowupName;
          setReminderAgentName(nextSavedReminderName);
          setFollowupAgentName(nextSavedFollowupName);
          setSavedReminderAgentName(nextSavedReminderName);
          setSavedFollowupAgentName(nextSavedFollowupName);
          appliedPromptNamesRef.current = {
            reminder: nextSavedReminderName,
            followup: nextSavedFollowupName,
          };

          const nextSavedFollowupVoice =
            normalizeVoicePayload(data.followupVoice) ||
            normalizeVoicePayload(data.voices?.followup) ||
            followupVoice;
          const nextSavedReminderVoice =
            normalizeVoicePayload(data.reminderVoice) ||
            normalizeVoicePayload(data.voices?.reminder) ||
            reminderVoice;
          setFollowupVoice(nextSavedFollowupVoice);
          setReminderVoice(nextSavedReminderVoice);
          setSavedFollowupVoice(nextSavedFollowupVoice);
          setSavedReminderVoice(nextSavedReminderVoice);
          setEditingVoiceFor(null);
          setShowNumberPicker(false);
          setCallVoices((current) => {
            const next = [...current];
            for (const voice of [nextSavedFollowupVoice, nextSavedReminderVoice]) {
              if (!next.some((entry) => entry.id === voice.id)) next.unshift(voice);
            }
            return next;
          });
          stopVoicePreview();
          setVoicePreviewNote('');

          const syncWarning = Array.isArray(data.agentSyncWarnings)
            ? String(data.agentSyncWarnings.filter(Boolean).join(' ')).trim()
            : '';
          const agentCreated =
            data.agentCreated === true ||
            Boolean(nextFollowupAgentId && nextReminderAgentId && (data.webhookSent || data.webhookSkipped)) ||
            /successfully\s+created\s+an\s+agent/i.test(String(data.webhookMessage || ''));
          const voicesSummary = `Reminder: ${nextSavedReminderName} (${nextSavedReminderVoice.name}) · FollowUp: ${nextSavedFollowupName} (${nextSavedFollowupVoice.name})`;
          const provisioningFailed =
            data.webhookSent === false &&
            !data.webhookSkipped &&
            Boolean(String(data.webhookError || '').trim()) &&
            (!nextFollowupAgentId || !nextReminderAgentId);

          if (provisioningFailed) {
            onToast?.(
              'warning',
              'Voices saved, agent setup incomplete',
              `${voicesSummary}. ${syncWarning || String(data.webhookError)}`
            );
          } else if (syncWarning) {
            onToast?.(
              'warning',
              `${activeChannel.name} saved with warnings`,
              `${voicesSummary}. ${syncWarning}`
            );
          } else if (agentCreated && !isConnected) {
            onToast?.(
              'success',
              'Agents created',
              `Both receivables agents are ready from ${phoneNumber}. ${voicesSummary}.`
            );
          } else {
            onToast?.(
              'success',
              `${activeChannel.name} ${isConnected ? 'updated' : 'connected'}`,
              `${voicesSummary} · calling from ${phoneNumber}.`
            );
          }

          if (nextFollowupAgentId && nextReminderAgentId) {
            void handleLoadAgents({ silent: true });
          }
        } catch (error) {
          onToast?.(
            'warning',
            'Voice Calls not finalized',
            error instanceof Error
              ? error.message
              : 'Could not save the DialNexa key and agent voices.'
          );
          return;
        } finally {
          setIsSavingCall(false);
        }
      }
    }

    const next: ChannelSetupState = {
      values: {
        ...setup.values,
        [activeChannel.id]: normalizedValues,
      },
      connected: setup.connected.includes(activeChannel.id)
        ? setup.connected
        : [...setup.connected, activeChannel.id],
    };

    setSetup(next);
    persist(next);
    if (activeChannel.id !== 'ai' && activeChannel.id !== 'call') {
      onToast?.(
        'success',
        `${activeChannel.name} connected`,
        'Configuration saved. This channel is now available to the outreach engine.'
      );
    }
  };

  /** Create/retry missing receivables agents, persisting key, voices and prompts first. */
  const handleProvisionAgents = async () => {
    if (!reminderVoice || !followupVoice || !selectedCallNumber) {
      onToast?.('warning', 'Setup incomplete', 'Choose a calling number and a voice for each agent first.');
      return;
    }
    if (!sanitizeAgentName(reminderAgentName) || !sanitizeAgentName(followupAgentName)) {
      onToast?.('warning', 'Name each agent', 'Give both the Reminder and FollowUp agents a name first.');
      setCallFocus(!sanitizeAgentName(reminderAgentName) ? 'reminder' : 'followup');
      return;
    }
    await handleSave();
  };

  const handleDisconnect = async () => {
    if (activeChannel.id === 'ai') {
      try {
        await fetch('/api/ai-credentials', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uid: customerUid, email: customerEmail }),
        });
      } catch {
        // Clear locally even if the server is unreachable.
      }
      setAiKeyHint('');
      notifyAiCredentialsUpdated(false);
    }

    if (activeChannel.id === 'call') {
      try {
        await fetch('/api/call-credentials', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uid: customerUid, email: customerEmail }),
        });
      } catch {
        // Clear locally even if the server is unreachable.
      }
      setCallKeyHint('');
      setCallKeyValidated(false);
      setCallKeyError('');
      setCallFocus(null);
      setFollowupVoice(null);
      setReminderVoice(null);
      setSavedFollowupVoice(null);
      setSavedReminderVoice(null);
      setReminderAgentName('');
      setFollowupAgentName('');
      setSavedReminderAgentName('');
      setSavedFollowupAgentName('');
      setReminderVoiceGender('female');
      setFollowupVoiceGender('female');
      setReminderVoiceAutoMatched(true);
      setFollowupVoiceAutoMatched(true);
      appliedPromptNamesRef.current = { reminder: DEFAULT_AGENT_NAME, followup: DEFAULT_AGENT_NAME };
      updateAgentPrefs({
        reminderName: '',
        followupName: '',
        reminderGender: 'female',
        followupGender: 'female',
        reminderAuto: true,
        followupAuto: true,
      });
      setCallVoices([]);
      setCallVoiceQuery('');
      setCallPhoneNumbers([]);
      setCallPhoneNumber('');
      setCallPhoneOptions([]);
      setIsCheckingOwnedNumbers(false);
      setOwnedNumbersChecked(false);
      setPhoneKycRequired(false);
      resetAgentBrowser();
      clearCallAgentSelection();
      setSavedCallAgentId('');
      setSavedFollowupAgentId('');
      setSavedReminderAgentId('');
      setShowNumberPicker(false);
      setEditingVoiceFor(null);
      setCallNumberConfirmed(false);
      setCallFocus(null);
      loadedVoicesForStepRef.current = '';
      lastCheckedCallKeyRef.current = '';
      lastFetchedAgentsKeyRef.current = '';
      stopVoicePreview();
      setVoicePreviewNote('');
    }

    const next: ChannelSetupState = {
      ...setup,
      values:
        activeChannel.id === 'call'
          ? {
              ...setup.values,
              call: { ...stripCallAgentValues(setup.values.call || {}), apiKey: '' },
            }
          : setup.values,
      connected: setup.connected.filter((id) => id !== activeChannel.id),
    };
    setSetup(next);
    persist(next);
    onToast?.(
      'info',
      `${activeChannel.name} disconnected`,
      'Outreach will skip this channel until it is connected again.'
    );
  };

  const callApiKeyField = CHANNELS.find((channel) => channel.id === 'call')?.fields.find(
    (field) => field.key === 'apiKey'
  );

  const canCreateCallAgents =
    callKeyReady &&
    Boolean(callNumberConfirmed && selectedCallNumber) &&
    Boolean(reminderIdentityReady) &&
    Boolean(followupIdentityReady) &&
    (!savedFollowupAgentId || !savedReminderAgentId);

  const agentSetupSteps: DialNexaSetupStep[] = [
    {
      label: 'DialNexa key verified',
      detail: callKeyHint ? `Saved key ${callKeyHint}` : 'Workspace authenticated',
      state: callKeyReady ? 'done' : 'pending',
    },
    {
      label: 'Calling number ready',
      detail: selectedCallNumber || 'Choose an outbound number next',
      state: selectedCallNumber ? 'done' : 'pending',
    },
    {
      label: 'Reminder name & voice',
      detail: reminderIdentityReady
        ? `${sanitizeAgentName(reminderAgentName)} · ${reminderVoice?.name}`
        : sanitizeAgentName(reminderAgentName)
          ? `${sanitizeAgentName(reminderAgentName)} · pick a ${reminderVoiceGender} voice`
          : 'Name the Reminder agent and pick a voice',
      state: reminderIdentityReady ? 'done' : 'pending',
    },
    {
      label: 'FollowUp name & voice',
      detail: followupIdentityReady
        ? `${sanitizeAgentName(followupAgentName)} · ${followupVoice?.name}`
        : sanitizeAgentName(followupAgentName)
          ? `${sanitizeAgentName(followupAgentName)} · pick a ${followupVoiceGender} voice`
          : 'Name the FollowUp agent and pick a voice',
      state: followupIdentityReady ? 'done' : 'pending',
    },
    {
      label: 'Receivables FollowUp Agent',
      detail: savedFollowupAgentId || 'Publishes with its voice and follow-up prompt',
      state: savedFollowupAgentId ? 'done' : 'pending',
    },
    {
      label: 'Receivables Reminder Agent',
      detail: savedReminderAgentId || 'Publishes with its voice and reminder prompt',
      state: savedReminderAgentId ? 'done' : 'pending',
    },
    {
      label: 'Shared outbound & webhook enabled',
      detail:
        savedFollowupAgentId && savedReminderAgentId
          ? 'Both agents share the calling number'
          : 'Enabled when agents are provisioned',
      state: savedFollowupAgentId && savedReminderAgentId ? 'done' : 'pending',
    },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-md animate-in fade-in duration-200 sm:p-4">
      <div className="relative my-auto flex max-h-[min(720px,90vh)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white text-zinc-900 shadow-2xl dark:border-purple-500/30 dark:bg-[#090A10] dark:text-zinc-100">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-200 bg-zinc-50 px-4 py-2.5 dark:border-zinc-800 dark:bg-[#0D0E16] sm:px-5 sm:py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-tr from-purple-600 to-indigo-600 text-white">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-zinc-900 dark:text-white">Outreach Channel Setup</h3>
              <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                Connect the channels included in your plan for your recovery sequences.
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-white"
            aria-label="Close channel setup"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Channel selector */}
          <div className="shrink-0 border-b border-zinc-200 p-2.5 dark:border-zinc-800 md:w-48 md:border-b-0 md:border-r lg:w-56">
            <div className="mb-1.5 flex items-center justify-between px-1">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Channels
              </span>
              <span className="rounded-full bg-zinc-100 px-2 py-0.5 font-mono text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                {connectedCount}/{visibleChannels.length} live
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5 md:grid-cols-1">
              {visibleChannels.map((channel) => {
                const Icon = channel.icon;
                const selected = channel.id === activeChannel.id;
                const channelConnected = setup.connected.includes(channel.id);
                const channelFields = channel.fields.filter((field) => field.required);
                const channelValues = setup.values[channel.id] || {};
                const ready = channelFields.every((field) => {
                  if (field.key === 'apiKey') {
                    if (channel.id === 'ai' && aiKeyHint) return true;
                    if (channel.id === 'call' && callKeyHint) return true;
                  }
                  return isFieldFilled(field, channelValues);
                }) &&
                  (channel.id !== 'call' || (Boolean(reminderVoice) && Boolean(followupVoice))) &&
                  channel.id !== 'whatsapp';

                return (
                  <button
                    key={channel.id}
                    onClick={() => setActiveId(channel.id)}
                    className={`flex w-full cursor-pointer items-center gap-2 rounded-xl border p-2 text-left transition-colors ${
                      selected
                        ? channel.activeClass
                        : 'border-zinc-200 bg-white hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#0B0C12] dark:hover:bg-zinc-900'
                    }`}
                  >
                    <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${channel.iconWrapClass}`}>
                      <Icon className={`h-4 w-4 ${channel.iconClass}`} />
                    </span>

                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-zinc-900 dark:text-white">
                          {channel.shortName}
                        </span>
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            channelConnected
                              ? 'bg-emerald-500'
                              : ready
                                ? 'bg-amber-400'
                                : 'bg-zinc-300 dark:bg-zinc-600'
                          }`}
                        />
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] text-zinc-500 dark:text-zinc-400">
                        {channelConnected ? 'Connected' : ready ? 'Ready to save' : 'Needs setup'}
                      </span>
                    </span>

                    <ChevronRight
                      className={`hidden h-3.5 w-3.5 shrink-0 md:block ${
                        selected ? channel.iconClass : 'text-zinc-300 dark:text-zinc-600'
                      }`}
                    />
                  </button>
                );
              })}
            </div>

            <div className="mt-2 flex items-start gap-1.5 rounded-xl border border-amber-500/25 bg-amber-500/10 p-2 text-[10px] leading-relaxed text-amber-800 dark:text-amber-300">
              <Lock className="mt-0.5 h-3 w-3 shrink-0" />
              <span>
                {serverStoredChannelNames.length > 0 &&
                  `${serverStoredChannelNames.join(', ')} credentials are encrypted/stored on the server.`}
                {visibleIds.has('email') ? ' Email setup stays in this browser.' : ''}
              </span>
            </div>
          </div>

          {/* Active channel setup */}
          <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto p-3 sm:p-4">
            <div className="flex flex-col gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-2.5">
                <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${activeChannel.iconWrapClass}`}>
                  <ActiveIcon className={`h-4 w-4 ${activeChannel.iconClass}`} />
                </span>
                <div>
                  <h4 className="text-sm font-bold text-zinc-900 dark:text-white">{activeChannel.name}</h4>
                  <p className="mt-0.5 max-w-xl text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {activeChannel.tagline}
                  </p>
                </div>
              </div>

              <span
                className={`inline-flex shrink-0 items-center gap-1.5 self-start rounded-full border px-2.5 py-1 text-[10px] font-semibold ${
                  isConnected
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-400'
                    : 'border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400'
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${isConnected ? 'animate-pulse bg-emerald-500' : 'bg-zinc-400'}`} />
                {isConnected ? 'Connected' : 'Not configured'}
              </span>
            </div>

            {/* Google Workspace OAuth Mailbox Card (Email Channel) */}
            {activeChannel.id === 'email' && (
              <div className="mt-3">
                <EmailIntegrationCard
                  customerUid={customerUid}
                  onToast={onToast}
                  onIntegrationChange={handleEmailIntegrationChange}
                />
              </div>
            )}

            {/* Meta Embedded Signup Card (WhatsApp Channel) */}
            {activeChannel.id === 'whatsapp' && (
              <div className="mt-3">
                <WhatsAppIntegrationCard
                  customerUid={customerUid}
                  customerEmail={customerEmail}
                  onToast={onToast}
                  onIntegrationChange={handleWhatsAppIntegrationChange}
                />
              </div>
            )}

            {/* Requirements (other channels) */}
            {activeChannel.id !== 'email' && activeChannel.id !== 'call' && activeChannel.id !== 'whatsapp' && (
            <div className="mt-3 rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-[#0E0F16]">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-800 dark:text-zinc-200">
                  <ShieldCheck className="h-3.5 w-3.5 text-purple-500" />
                  Setup requirements
                </span>
                <span className="font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                  {filledRequiredCount}/{requiredFields.length} required fields
                </span>
              </div>

              <ul className="space-y-1.5">
                {activeChannel.requirements.map((requirement) => (
                  <li key={requirement} className="flex items-start gap-2 text-[11px] text-zinc-600 dark:text-zinc-400">
                    <CheckCircle2
                      className={`mt-0.5 h-3 w-3 shrink-0 ${
                        isConnected ? 'text-emerald-500' : 'text-zinc-300 dark:text-zinc-600'
                      }`}
                    />
                    <span>{requirement}</span>
                  </li>
                ))}
              </ul>
            </div>
            )}

            {/* Voice Calls: KYC card, API key card, then right-hand flowchart node */}
            {activeChannel.id === 'call' && (callKeyReady || phoneKycRequired) && (
              <CallSetupRotatingCard
                phoneKycRequired={phoneKycRequired}
                isCheckingOwnedNumbers={isCheckingOwnedNumbers}
                onCheckKyc={() => void checkOwnedNumbers()}
                filledRequiredCount={filledRequiredCount}
                requiredFieldsCount={requiredFields.length}
                requirements={activeChannel.requirements}
                isConnected={isConnected}
              />
            )}

            {activeChannel.id === 'call' && callPhase === 'key' && (
              <div className="my-auto flex w-full flex-col items-center justify-center gap-3 lg:flex-row">
                <div className="w-full min-w-0 max-w-md">
                  <DialNexaConnectCard
                    apiKey={enteredCallKey}
                    onApiKeyChange={(value) => {
                      if (callApiKeyField) handleFieldChange(callApiKeyField, value);
                    }}
                    onOpenKyc={() => window.open(DIALNEXA_KYC_URL, '_blank', 'noopener,noreferrer')}
                    hasSavedKey={Boolean(callKeyHint)}
                    isChecking={isCheckingOwnedNumbers}
                    error={callKeyError}
                    kycRequired={phoneKycRequired || /kyc/i.test(callKeyError)}
                  />
                  {callKeyHint && (
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 px-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                      <span>Encrypted key ending in {callKeyHint} is saved on your account.</span>
                      <button
                        type="button"
                        onClick={handleRemoveCallKey}
                        disabled={isRemovingCallKey}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-rose-200 px-2 py-0.5 font-semibold text-rose-600 transition-colors hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-rose-800 dark:text-rose-400 dark:hover:bg-rose-950/40"
                      >
                        {isRemovingCallKey ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Trash2 className="h-3 w-3" />
                        )}
                        Remove saved key
                      </button>
                    </div>
                  )}
                </div>
                {!hasCallKey && (
                  <div className="w-full lg:w-auto">
                    <DialNexaKeyHelpCard
                      onOpenDialNexa={() =>
                        window.open(DIALNEXA_APP_URL, '_blank', 'noopener,noreferrer')
                      }
                    />
                  </div>
                )}
              </div>
            )}

            {activeChannel.id === 'call' && callKeyReady && callPhase !== 'key' && (
              <motion.div
                key="call-flowchart"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                className="mt-3 flex flex-col gap-3 lg:flex-row lg:items-stretch"
              >
                <div className="min-w-0 flex-1 rounded-xl border border-indigo-200/70 bg-indigo-50/40 p-3 dark:border-indigo-900/50 dark:bg-indigo-950/20">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-800 dark:text-zinc-200">
                      <span className="flex h-4 w-4 items-center justify-center rounded-full bg-indigo-600 text-[9px] font-bold text-white">
                        {callPhase === 'number' ? '1' : callPhase === 'reminder' ? '2' : '3'}
                      </span>
                      {callPhase === 'number'
                        ? 'Calling number'
                        : callPhase === 'reminder'
                          ? 'Reminder name, voice & prompt'
                          : 'FollowUp name, voice & prompt'}
                    </span>
                    <span className="font-mono text-[9px] uppercase tracking-widest text-emerald-600 dark:text-emerald-400">
                      Next step open
                    </span>
                  </div>
                  <div className="mt-2.5 flex flex-wrap items-center gap-1">
                    {CALL_FLOW_STEPS.map((step, index) => {
                      const done =
                        step.id === 'number'
                          ? callNumberConfirmed && Boolean(selectedCallNumber)
                          : step.id === 'reminder'
                            ? reminderIdentityReady
                            : followupIdentityReady;
                      const active = callPhase === step.id;
                      const reachable =
                        step.id === 'number' ||
                        (callNumberConfirmed && Boolean(selectedCallNumber));
                      return (
                        <React.Fragment key={step.id}>
                          {index > 0 && (
                            <ChevronRight
                              className="h-3 w-3 shrink-0 text-zinc-300 dark:text-zinc-600"
                              aria-hidden="true"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() => switchCallFocus(step.id)}
                            disabled={!reachable}
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                              active
                                ? 'border-indigo-400 bg-indigo-600 text-white'
                                : done
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                                  : 'border-indigo-200 bg-white text-zinc-600 hover:bg-indigo-50 dark:border-indigo-900/60 dark:bg-zinc-900 dark:text-zinc-400'
                            }`}
                          >
                            {done && !active && <CheckCircle2 className="h-2.5 w-2.5" />}
                            {step.label}
                          </button>
                        </React.Fragment>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {callPhase === 'number'
                      ? 'Pick an existing outbound number or buy a new one below to continue.'
                      : callPhase === 'reminder'
                        ? reminderIdentityReady
                          ? `${sanitizeAgentName(reminderAgentName)} is set up as your Reminder agent. Review its prompt below, or switch to FollowUp.`
                          : 'Name the Reminder agent and choose a male or female voice to unlock its personalized prompt.'
                        : followupIdentityReady
                          ? `${sanitizeAgentName(followupAgentName)} is set up as your FollowUp agent. Review its prompt below, or switch to Reminder.`
                          : 'Name the FollowUp agent and choose a male or female voice to unlock its personalized prompt.'}
                  </p>
                </div>
                <div
                  className="hidden items-center justify-center text-indigo-300 dark:text-indigo-700 lg:flex"
                  aria-hidden="true"
                >
                  <ChevronRight className="h-4 w-4" />
                </div>
                <motion.div
                  key="dialnexa-verified-node"
                  initial={{ opacity: 0, x: 24 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
                  className="w-full shrink-0 lg:w-52 xl:w-56"
                >
                  <DialNexaVerifiedNode
                    keyHint={callKeyHint}
                    isChecking={isCheckingOwnedNumbers}
                    onEditKey={() => {
                      lastCheckedCallKeyRef.current = '';
                      setCallKeyError('');
                      setCallFocus('key');
                    }}
                    onRemoveKey={callKeyHint ? handleRemoveCallKey : undefined}
                    isRemovingKey={isRemovingCallKey}
                  />
                </motion.div>
              </motion.div>
            )}

            {/* Credentials */}
            {activeChannel.id !== 'email' && activeChannel.id !== 'call' && activeChannel.id !== 'whatsapp' && (
            <div className="mt-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-bold text-zinc-800 dark:text-zinc-200">Connection details</span>
                <span className="text-[10px] text-zinc-400 dark:text-zinc-500">Required fields are marked *</span>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                {activeChannel.fields.map((field) => {
                  const inputId = `channel-${activeChannel.id}-${field.key}`;
                  const value = getFieldValue(field);
                  const fieldOptions = field.type === 'select' ? resolveFieldOptions(field, activeValues, aiModelMap) : [];

                  return (
                    <div
                      key={`${activeChannel.id}-${field.key}`}
                      className={
                        field.key === 'replyTo' || (activeChannel.id === 'call' && field.key === 'apiKey')
                          ? 'sm:col-span-2'
                          : ''
                      }
                    >
                      <label
                        htmlFor={inputId}
                        className="mb-1 block text-[10px] font-semibold text-zinc-500 dark:text-zinc-400"
                      >
                        {field.label}
                        {field.required && <span className="ml-0.5 text-rose-500">*</span>}
                      </label>

                      {field.type === 'select' ? (
                        <CustomSelect
                          id={inputId}
                          value={value}
                          options={fieldOptions}
                          onChange={(next) => handleFieldChange(field, next)}
                          placeholder={
                            activeChannel.id === 'ai' && field.key === 'model'
                              ? 'Select a model'
                              : 'Select an option'
                          }
                          ariaLabel={field.label}
                          monospace={activeChannel.id === 'ai' && field.key === 'model'}
                        />
                      ) : (
                        <>
                          {(() => {
                            const trimmedVal = value.trim();
                            const formatError =
                              trimmedVal && field.type === 'email'
                                ? validateEmailFormat(trimmedVal).error || null
                                : trimmedVal && field.type === 'tel'
                                  ? validatePhoneNumber(trimmedVal).error || null
                                  : null;
                            return (
                              <>
                                <input
                                  id={inputId}
                                  type={field.type === 'password' ? 'password' : field.type === 'email' ? 'email' : field.type === 'tel' ? 'tel' : 'text'}
                                  value={value}
                                  placeholder={
                                    field.key === 'apiKey' && activeChannel.id === 'ai' && aiKeyHint
                                      ? `Saved key ${aiKeyHint} — leave blank to keep`
                                      : field.key === 'apiKey' && activeChannel.id === 'call' && callKeyHint
                                        ? `Saved key ${callKeyHint} — leave blank to keep`
                                        : field.placeholder
                                  }
                                  autoComplete="off"
                                  onChange={(event) => handleFieldChange(field, event.target.value)}
                                  className={`w-full rounded-lg border bg-white px-3 py-2 font-mono text-xs text-zinc-900 outline-none transition-colors placeholder:text-zinc-400 focus:ring-2 dark:bg-zinc-900 dark:text-white dark:placeholder:text-zinc-600 ${
                                    formatError
                                      ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-500/20 dark:border-rose-500/70'
                                      : 'border-zinc-200 focus:border-purple-400 focus:ring-purple-500/20 dark:border-zinc-800'
                                  }`}
                                />
                                {formatError && (
                                  <p className="mt-1 text-[10px] font-medium text-rose-600 dark:text-rose-400">
                                    {formatError}
                                  </p>
                                )}
                              </>
                            );
                          })()}
                          {field.key === 'apiKey' && activeChannel.id === 'ai' && aiKeyHint && (
                            <p className="mt-1 text-[10px] text-emerald-600 dark:text-emerald-400">
                              Encrypted key ending in {aiKeyHint} is saved on your account.
                            </p>
                          )}
                          {field.key === 'apiKey' &&
                            activeChannel.id === 'call' &&
                            (callKeyHint || value) && (
                              <div className="mt-1 flex flex-wrap items-center justify-between gap-1.5">
                                <p
                                  className={`text-[10px] ${
                                    callKeyHint
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : 'text-zinc-500 dark:text-zinc-400'
                                  }`}
                                >
                                  {callKeyHint
                                    ? `Encrypted DialNexa key ending in ${callKeyHint} is saved on your account.`
                                    : 'This key is not saved until you finalize Voice Calls.'}
                                  {callKeyHint &&
                                    !callPhoneNumbers.length &&
                                    ' We are checking your DialNexa workspace for an existing number. If none is found, buy one below.'}
                                  {callKeyHint &&
                                    callPhoneNumbers.length > 0 &&
                                    (!reminderIdentityReady || !followupIdentityReady) &&
                                    ' Name each agent and choose a voice to finish Voice Calls setup.'}
                                </p>
                                <button
                                  type="button"
                                  onClick={
                                    callKeyHint
                                      ? handleRemoveCallKey
                                      : () => handleFieldChange(field, '')
                                  }
                                  disabled={isRemovingCallKey}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-rose-200 px-2 py-0.5 text-[10px] font-semibold text-rose-600 transition-colors hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-rose-800 dark:text-rose-400 dark:hover:bg-rose-950/40"
                                >
                                  {isRemovingCallKey ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Trash2 className="h-3 w-3" />
                                  )}
                                  Remove key
                                </button>
                              </div>
                            )}
                          {field.key === 'apiKey' &&
                            activeChannel.id === 'call' &&
                            !callKeyHint &&
                            !value && (
                              <p className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                                Add your DialNexa API key to see phone numbers and voices.
                              </p>
                            )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
            )}

            {activeChannel.id === 'call' && hasCallKey && callKeyReady && callPhase === 'number' && (
              <div className="mt-3 rounded-xl border border-indigo-200/70 bg-indigo-50/40 p-3 dark:border-indigo-900/50 dark:bg-indigo-950/20">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <span className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-800 dark:text-zinc-200">
                      <PhoneCall className="h-3.5 w-3.5 text-indigo-500" />
                      {callPhoneNumbers.length
                        ? showNumberPicker
                          ? 'Replace your number'
                          : 'Calling number'
                        : 'Get a new number'}
                    </span>
                    <p className="mt-0.5 text-[10px] text-zinc-500 dark:text-zinc-400">
                      {callPhoneNumbers.length
                        ? showNumberPicker
                          ? 'Only one calling number can be used. Buying a new number replaces the current one.'
                          : 'This is the only number outbound calls will use. It includes the country code.'
                        : isCheckingOwnedNumbers
                          ? 'Checking your DialNexa workspace for an existing number…'
                          : 'No outbound number is on your DialNexa workspace yet. Search live inventory and buy one to start calls.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(!callPhoneNumbers.length || showNumberPicker) && (
                      <>
                    <button
                      type="button"
                      onClick={() => {
                        void checkOwnedNumbers();
                      }}
                      disabled={isCheckingOwnedNumbers}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-indigo-700 transition-colors hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-indigo-800 dark:bg-zinc-900 dark:text-indigo-300 dark:hover:bg-indigo-950/40"
                    >
                      {isCheckingOwnedNumbers ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      {isCheckingOwnedNumbers ? 'Checking…' : 'Check my numbers'}
                    </button>
                    <button
                      type="button"
                      onClick={handleLoadPhoneNumbers}
                      disabled={isLoadingPhoneNumbers}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-indigo-700 transition-colors hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-indigo-800 dark:bg-zinc-900 dark:text-indigo-300 dark:hover:bg-indigo-950/40"
                    >
                      {isLoadingPhoneNumbers ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      {isLoadingPhoneNumbers
                        ? 'Searching…'
                        : callPhoneOptions.length
                          ? 'Search again'
                          : 'Search numbers'}
                    </button>
                      </>
                    )}
                  </div>
                </div>

                {callPhoneNumbers.length > 0 && selectedCallNumber && !showNumberPicker && (
                  <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-[11px] text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono font-semibold">
                        {selectedCallNumber}
                      </span>
                      <span className="text-[10px] text-emerald-600/80 dark:text-emerald-400/80">
                        Calling number · country code included
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowNumberPicker(true)}
                      className="shrink-0 cursor-pointer rounded-md border border-emerald-300 bg-white px-2 py-1 text-[10px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-50 dark:border-emerald-800 dark:bg-zinc-900 dark:text-emerald-300 dark:hover:bg-emerald-950/60"
                    >
                      Buy new
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCallNumberConfirmed(true);
                        setCallFocus(null);
                        setShowNumberPicker(false);
                      }}
                      className="shrink-0 cursor-pointer rounded-md bg-emerald-600 px-2 py-1 text-[10px] font-semibold text-white transition-colors hover:bg-emerald-700"
                    >
                      Use this number
                    </button>
                  </div>
                )}

                {(!callPhoneNumbers.length || showNumberPicker) && (
                  <>
                <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-[minmax(0,7rem)_minmax(0,7rem)_minmax(0,1fr)]">
                  <CustomSelect
                    ariaLabel="Phone number country"
                    value={phoneCountry}
                    onChange={(next) => setPhoneCountry(next)}
                    compact
                    options={[
                      { value: '', label: 'All countries' },
                      { value: 'IN', label: 'India' },
                      { value: 'US', label: 'United States' },
                      { value: 'GB', label: 'United Kingdom' },
                      { value: 'CA', label: 'Canada' },
                      { value: 'AU', label: 'Australia' },
                      { value: 'AE', label: 'UAE' },
                      { value: 'SG', label: 'Singapore' },
                    ]}
                  />
                  <CustomSelect
                    ariaLabel="Phone number type"
                    value={phoneType}
                    onChange={(next) => setPhoneType(next)}
                    compact
                    options={[
                      { value: 'local', label: 'Local' },
                      { value: 'tollfree', label: 'Tollfree' },
                      { value: 'mobile', label: 'Mobile' },
                    ]}
                  />
                  <input
                    type="text"
                    value={phoneRegion}
                    onChange={(event) => setPhoneRegion(event.target.value)}
                    placeholder="City or region (optional)"
                    className="col-span-2 rounded-lg border border-indigo-200 bg-white px-2 py-1.5 text-[11px] text-zinc-900 outline-none transition-colors placeholder:text-zinc-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/20 sm:col-span-1 dark:border-indigo-900/60 dark:bg-zinc-900 dark:text-white dark:placeholder:text-zinc-600"
                  />
                </div>

                {!callPhoneNumbers.length && !isCheckingOwnedNumbers && (
                  <div className="mt-2.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[10px] leading-relaxed text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-300">
                    {phoneKycRequired
                      ? 'DialNexa needs approved telephony KYC before it can release a number. Complete KYC on DialNexa, then come back and check again. '
                      : ownedNumbersChecked
                        ? 'No number was found on your DialNexa workspace. Buy a new number here, or buy it on DialNexa and then refresh. '
                        : 'If you don’t have a number yet, complete DialNexa KYC and buy a number on DialNexa, or buy one here after KYC is approved. '}
                    <a
                      href={DIALNEXA_KYC_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold underline decoration-amber-400 underline-offset-2 hover:text-amber-900 dark:hover:text-amber-200"
                    >
                      Open DialNexa (KYC / Telephony)
                    </a>
                  </div>
                )}

                {callPhoneOptions.length > 0 && (
                  <div className="mt-2.5 max-h-56 space-y-1.5 overflow-y-auto pr-1">
                    {callPhoneOptions.map((option) => {
                      const displayNumber = formatCallPhoneNumber(
                        option.phoneNumber,
                        option.countryISO
                      );
                      const alreadySaved = callPhoneNumbers.includes(displayNumber);
                      const buying = buyingPhoneNumber === option.phoneNumber;
                      const sourceCurrency = option.currency?.toUpperCase() || DIALNEXA_BASE_CURRENCY;
                      const targetCurrency = COUNTRY_CURRENCY[option.countryISO] || sourceCurrency;
                      const rawPrice = Number(String(option.price ?? '').replace(/,/g, ''));
                      const priceTitle =
                        option.price && Number.isFinite(rawPrice)
                          ? targetCurrency !== sourceCurrency
                            ? `Provider rate: ${sourceCurrency} ${rawPrice.toFixed(2)}/mo. Final DialNexa billing may include margin/taxes.`
                            : `Provider rate. Final DialNexa billing may include margin/taxes.`
                          : undefined;
                      const details = [
                        option.countryISO,
                        option.type,
                        option.providerName || option.telephonyProviderId,
                        option.region,
                        formatPhoneNumberMonthlyPrice(
                          option.price,
                          option.countryISO,
                          option.currency,
                          phoneRates
                        ) || '',
                      ]
                        .filter(Boolean)
                        .join(' · ');

                      return (
                        <div
                          key={option.phoneNumber}
                          title={priceTitle}
                          className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-900/60"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-mono text-[11px] font-semibold text-zinc-900 dark:text-white">
                              {displayNumber}
                            </div>
                            <div className="mt-0.5 truncate text-[10px] text-zinc-500 dark:text-zinc-400">
                              {details || 'DialNexa number'}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleBuyPhoneNumber(option)}
                            disabled={buying || alreadySaved}
                            className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                              alreadySaved
                                ? 'bg-emerald-600 text-white'
                                : 'bg-indigo-600 text-white hover:opacity-90'
                            }`}
                          >
                            {buying && <Loader2 className="h-3 w-3 animate-spin" />}
                            {alreadySaved ? 'Saved' : buying ? 'Buying…' : 'Buy'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {!callPhoneOptions.length && !isLoadingPhoneNumbers && (
                  <p className="mt-2 text-[10px] text-zinc-500 dark:text-zinc-400">
                    {(activeValues.apiKey || '').trim()
                      ? 'Press "Search numbers" to load tollfree numbers from DialNexa, or narrow by country, type and region.'
                      : callKeyHint
                        ? 'Using your saved key. Press "Search numbers" to load tollfree numbers, or choose a country and type.'
                        : 'Add your DialNexa API key above. We will check your workspace for an existing number first.'}
                  </p>
                )}
                  </>
                )}
              </div>
            )}

            {activeChannel.id === 'call' &&
              (callPhase === 'reminder' || callPhase === 'followup') &&
              (() => {
                const agentKind: CallAgentVoiceKind = callPhase === 'followup' ? 'followup' : 'reminder';
                const otherKind: CallAgentVoiceKind = agentKind === 'reminder' ? 'followup' : 'reminder';
                const activeVoice = agentKind === 'reminder' ? reminderVoice : followupVoice;
                const agentLabel = agentKind === 'reminder' ? 'Reminder' : 'FollowUp';
                const otherLabel = otherKind === 'reminder' ? 'Reminder' : 'FollowUp';
                const stepBadge = agentKind === 'reminder' ? '2' : '3';
                const agentName = agentKind === 'reminder' ? reminderAgentName : followupAgentName;
                const cleanAgentName = sanitizeAgentName(agentName);
                const agentGender = agentKind === 'reminder' ? reminderVoiceGender : followupVoiceGender;
                const pillVoices = filterVoicesByGender(filteredCallVoices, agentGender);
                const promptUnlocked = Boolean(cleanAgentName) && Boolean(activeVoice);
                const pickerOpen = !activeVoice || editingVoiceFor === agentKind;
                const promptItem = {
                  key: agentKind,
                  label: `${agentLabel} prompt`,
                  value: agentKind === 'reminder' ? callReminderPrompt : callFollowupPrompt,
                  set: agentKind === 'reminder' ? setCallReminderPrompt : setCallFollowupPrompt,
                  def: applyAgentIdentityToPrompt(
                    agentKind === 'reminder' ? defaultReminderPrompt : defaultFollowupPrompt,
                    { name: cleanAgentName || DEFAULT_AGENT_NAME }
                  ),
                  hint:
                    agentKind === 'reminder'
                      ? 'Used when placing reminder calls for overdue invoices. Syncs to the Receivables Reminder Agent.'
                      : 'Used when placing follow-up calls after a previous reminder. Syncs to the Receivables FollowUp Agent.',
                };
                const previewingActive = Boolean(activeVoice && previewingVoiceId === activeVoice.id);
                const previewLoadingActive = Boolean(
                  activeVoice && previewLoadingVoiceId === activeVoice.id
                );

                return (
                  <motion.div
                    key={`call-agent-card-${agentKind}`}
                    initial={{ opacity: 0, y: 10, scale: 0.99 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
                    className="mt-3 rounded-xl border border-indigo-200/70 bg-indigo-50/40 p-3 dark:border-indigo-900/50 dark:bg-indigo-950/20"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <span className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-800 dark:text-zinc-200">
                          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-indigo-600 text-[9px] font-bold text-white">
                            {stepBadge}
                          </span>
                          <User className="h-3.5 w-3.5 text-indigo-500" />
                          {agentLabel} agent name, voice &amp; prompt
                        </span>
                        <p className="mt-0.5 text-[10px] text-zinc-500 dark:text-zinc-400">
                          Name your {agentLabel} agent and choose a male or female voice. The full prompt is rewritten to use that identity, and it unlocks once both name and voice are set.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            switchCallFocus('number');
                            setShowNumberPicker(false);
                          }}
                          className="cursor-pointer text-[10px] font-semibold text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
                        >
                          Change number
                        </button>
                        <button
                          type="button"
                          onClick={() => switchCallFocus(otherKind)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-indigo-200 bg-white px-2 py-1 text-[10px] font-semibold text-indigo-700 transition-colors hover:bg-indigo-50 dark:border-indigo-800 dark:bg-zinc-900 dark:text-indigo-300 dark:hover:bg-indigo-950/40"
                        >
                          {otherKind === 'followup' ? 'Continue to FollowUp' : 'Back to Reminder'}
                          <ChevronRight className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {/* Step A: Agent persona name + male/female voice matching */}
                    <div className="mt-3 rounded-lg border border-indigo-200/80 bg-white/80 p-2.5 dark:border-indigo-900/60 dark:bg-zinc-900/50">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label
                          htmlFor={`call-${agentKind}-agent-persona-name`}
                          className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-800 dark:text-zinc-200"
                        >
                          <User className="h-3 w-3 text-indigo-500" />
                          Name your {agentLabel} agent
                        </label>
                        <div
                          className="inline-flex items-center rounded-md border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-950"
                          role="group"
                          aria-label={`${agentLabel} voice gender`}
                        >
                          {(['female', 'male'] as const).map((genderOption) => {
                            const selected = agentGender === genderOption;
                            return (
                              <button
                                key={genderOption}
                                type="button"
                                aria-pressed={selected}
                                onClick={() => handleAgentGenderSelect(agentKind, genderOption)}
                                className={`cursor-pointer rounded px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                                  selected
                                    ? 'bg-indigo-600 text-white shadow-sm'
                                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                                }`}
                              >
                                {genderOption === 'female' ? 'Female' : 'Male'}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <input
                        id={`call-${agentKind}-agent-persona-name`}
                        type="text"
                        value={agentName}
                        maxLength={40}
                        autoComplete="off"
                        onChange={(event) => handleAgentNameChange(agentKind, event.target.value)}
                        onBlur={() => {
                          if (cleanAgentName && cleanAgentName !== agentName) {
                            handleAgentNameChange(agentKind, cleanAgentName);
                          }
                        }}
                        placeholder={
                          agentGender === 'male'
                            ? 'e.g. Arjun, Rohan, Vikram, Aarav'
                            : 'e.g. Ananya, Priya, Meera, Sia'
                        }
                        className={`mt-2 w-full rounded-lg border bg-white px-2.5 py-1.5 text-[12px] font-semibold text-zinc-900 outline-none transition-colors placeholder:font-normal placeholder:text-zinc-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/20 dark:bg-zinc-950 dark:text-white dark:placeholder:text-zinc-600 ${
                          cleanAgentName
                            ? 'border-zinc-200 dark:border-zinc-800'
                            : 'border-amber-300/80 dark:border-amber-700/60'
                        }`}
                      />
                    </div>

                    {activeVoice && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-[11px] text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-300">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">
                          {cleanAgentName ? (
                            <>
                              Speaking as <strong>{cleanAgentName}</strong> ·{' '}
                            </>
                          ) : (
                            `${agentLabel} voice: `
                          )}
                          <strong>{activeVoice.name}</strong>
                          {activeVoice.provider ? ` · ${activeVoice.provider}` : ''}
                          {activeVoice.accent ? ` · ${activeVoice.accent}` : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() => void previewVoice(activeVoice)}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-emerald-300 bg-white px-2 py-1 text-[10px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-50 dark:border-emerald-800 dark:bg-zinc-900 dark:text-emerald-300 dark:hover:bg-emerald-950/60"
                          aria-label={
                            previewingActive
                              ? `Stop preview of ${activeVoice.name}`
                              : previewLoadingActive
                                ? `Loading preview of ${activeVoice.name}`
                                : `Preview ${activeVoice.name}`
                          }
                        >
                          {previewLoadingActive ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : previewingActive ? (
                            <Square className="h-3 w-3" />
                          ) : (
                            <Play className="h-3 w-3" />
                          )}
                          {previewLoadingActive ? 'Loading…' : previewingActive ? 'Stop' : 'Play'}
                        </button>
                        {!pickerOpen && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingVoiceFor(agentKind);
                              if (!isLoadingVoices) void handleLoadVoices();
                            }}
                            className="shrink-0 cursor-pointer rounded-md border border-emerald-300 bg-white px-2 py-1 text-[10px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-50 dark:border-emerald-800 dark:bg-zinc-900 dark:text-emerald-300 dark:hover:bg-emerald-950/60"
                          >
                            Change
                          </button>
                        )}
                      </div>
                    )}

                    {pickerOpen && (
                      <div className="mt-2.5">
                        {callVoices.length > 0 && (
                          <>
                            <div className="relative mt-2">
                              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                              <input
                                type="search"
                                value={callVoiceQuery}
                                onChange={(event) => setCallVoiceQuery(event.target.value)}
                                placeholder="Search by name, provider, gender or accent"
                                className="w-full rounded-lg border border-zinc-200 bg-white py-1.5 pl-8 pr-8 text-[11px] text-zinc-900 outline-none transition-colors placeholder:text-zinc-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-800 dark:bg-zinc-900 dark:text-white dark:placeholder:text-zinc-600"
                              />
                              {isLoadingVoices && (
                                <Loader2 className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-indigo-500" />
                              )}
                            </div>

                            <div className="mt-2 max-h-60 space-y-1.5 overflow-y-auto pr-1">
                              {pillVoices.length === 0 ? (
                                <div className="rounded-lg bg-zinc-100 px-2.5 py-3 text-center text-[11px] text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
                                  <p>
                                    {callVoiceQuery.trim()
                                      ? `No ${agentGender} voices match “${callVoiceQuery}”.`
                                      : `No ${agentGender} voices available.`}
                                  </p>
                                </div>
                              ) : (
                                pillVoices.map((voice) => {
                                  const selected = activeVoice?.id === voice.id;
                                  const previewing = previewingVoiceId === voice.id;
                                  const previewLoading = previewLoadingVoiceId === voice.id;
                                  return (
                                    <div
                                      key={voice.id}
                                      className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors ${
                                        selected
                                          ? 'border-indigo-300 bg-indigo-50 dark:border-indigo-700 dark:bg-indigo-950/40'
                                          : 'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900/60'
                                      }`}
                                    >
                                      <button
                                        type="button"
                                        onClick={() => void previewVoice(voice)}
                                        className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-indigo-200 bg-white text-indigo-600 transition-colors hover:bg-indigo-50 dark:border-indigo-800 dark:bg-zinc-900 dark:text-indigo-300 dark:hover:bg-indigo-950/50"
                                        aria-label={
                                          previewing
                                            ? `Stop preview of ${voice.name}`
                                            : previewLoading
                                              ? `Loading preview of ${voice.name}`
                                              : `Preview ${voice.name}`
                                        }
                                        title={
                                          previewing
                                            ? 'Stop preview'
                                            : previewLoading
                                              ? 'Loading DialNexa sample…'
                                              : 'Play DialNexa sample'
                                        }
                                      >
                                        {previewLoading ? (
                                          <Loader2 className="h-3 w-3 animate-spin" />
                                        ) : previewing ? (
                                          <Square className="h-3 w-3" />
                                        ) : (
                                          <Play className="h-3 w-3" />
                                        )}
                                      </button>

                                      <button
                                        type="button"
                                        onClick={() => chooseAgentVoice(agentKind, voice)}
                                        className="min-w-0 flex-1 cursor-pointer text-left"
                                      >
                                        <span className="flex items-center gap-1.5">
                                          <span className="truncate text-[11px] font-semibold text-zinc-900 dark:text-white">
                                            {voice.name}
                                          </span>
                                          {selected && (
                                            <Check className="h-3 w-3 shrink-0 text-indigo-600 dark:text-indigo-400" />
                                          )}
                                        </span>
                                        <span className="mt-0.5 block truncate text-[10px] text-zinc-500 dark:text-zinc-400">
                                          {[voice.provider, voice.gender, voice.accent].filter(Boolean).join(' · ') ||
                                            'DialNexa voice'}
                                        </span>
                                      </button>

                                      <button
                                        type="button"
                                        onClick={() => chooseAgentVoice(agentKind, voice)}
                                        className={`shrink-0 cursor-pointer rounded-md px-2 py-1 text-[10px] font-semibold transition-colors ${
                                          selected
                                            ? 'bg-indigo-600 text-white'
                                            : 'border border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-white/[0.06]'
                                        }`}
                                      >
                                        {selected ? 'Selected' : `Use for ${agentLabel}`}
                                      </button>
                                    </div>
                                  );
                                })
                              )}
                            </div>
                          </>
                        )}

                        {!callVoices.length && isLoadingVoices && (
                          <p className="mt-2 flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                            <Loader2 className="h-3 w-3 animate-spin text-indigo-500" />
                            Loading voices…
                          </p>
                        )}

                        {!callVoices.length && !isLoadingVoices && (
                          <p className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                            No voices loaded yet.{' '}
                            <button
                              type="button"
                              onClick={() => void handleLoadVoices()}
                              className="cursor-pointer font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
                            >
                              Load voices
                            </button>
                          </p>
                        )}
                      </div>
                    )}

                    {voicePreviewNote && (
                      <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-white/70 px-2.5 py-2 text-[10px] text-zinc-600 dark:bg-zinc-900/60 dark:text-zinc-400">
                        <Volume2 className="mt-0.5 h-3 w-3 shrink-0 text-indigo-500" />
                        <span>{voicePreviewNote}</span>
                      </p>
                    )}

                    <div className="mt-3 border-t border-indigo-200/70 pt-3 dark:border-indigo-900/50">
                      {!promptUnlocked ? (
                        <div className="flex items-start gap-2.5 rounded-lg border border-dashed border-zinc-300 bg-white/60 px-3 py-3 dark:border-zinc-700 dark:bg-zinc-900/40">
                          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400" />
                          <div>
                            <p className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-200">
                              {!cleanAgentName && !activeVoice
                                ? `Name your ${agentLabel} agent and choose a voice to reveal its prompt`
                                : !cleanAgentName
                                  ? `Give your ${agentLabel} agent a name to reveal its prompt`
                                  : `Choose a ${agentLabel} voice to reveal its prompt`}
                            </p>
                            <p className="mt-0.5 text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                              Once the name and voice are set, the {agentLabel} prompt opens with every self-introduction using that agent&apos;s name. You can also set up the {otherLabel} agent first using the tabs above.
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div>
                          <p className="mb-2.5 text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                            This agent speaks as <strong className="text-zinc-700 dark:text-zinc-200">{cleanAgentName}</strong> throughout the full prompt and greeting. AI customize changes only tone/wording (adds content if asked), keeps the {cleanAgentName} identity and keeps all {'{{variables}}'} unchanged. Saving syncs and publishes this prompt with {activeVoice?.name} to the {agentLabel} agent.
                          </p>
                          <div>
                            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                              <label htmlFor={`call-${promptItem.key}-prompt`} className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                                {promptItem.label}
                              </label>
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    promptItem.set((promptItem.def || '').slice(0, 12000));
                                    setAiPromptTarget(null);
                                    setAiCapsuleOpen(false);
                                    setAiPromptGenerating(false);
                                    setAiPromptError('');
                                  }}
                                  className="cursor-pointer text-[9px] font-semibold text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
                                  title="Reset to default prompt from Miscellaneous"
                                >
                                  Use default
                                </button>
                                <button
                                  type="button"
                                  disabled={aiPromptGenerating}
                                  onClick={() => {
                                    if (aiPromptTarget === promptItem.key && aiCapsuleOpen) {
                                      setAiCapsuleOpen(false);
                                      setAiPromptTarget(null);
                                      setAiPromptError('');
                                      return;
                                    }
                                    setAiPromptTarget(promptItem.key);
                                    setAiCapsuleOpen(true);
                                    setAiPromptError('');
                                  }}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-indigo-200 bg-white px-1.5 py-0.5 text-[9px] font-semibold text-indigo-600 hover:bg-indigo-50 disabled:opacity-60 dark:border-indigo-800 dark:bg-zinc-900 dark:text-indigo-300 dark:hover:bg-indigo-950/40"
                                  title="Uses your connected AI model/key"
                                >
                                  <Sparkles className="h-3 w-3" />
                                  {aiPromptTarget === promptItem.key && aiCapsuleOpen ? 'Close AI' : 'AI customize'}
                                </button>
                                <span className="text-[9px] text-zinc-400 dark:text-zinc-500">Total: {promptItem.value.length} / 12000 chars</span>
                              </div>
                            </div>

                            <motion.div
                              className="relative"
                              animate={aiPromptFlash === promptItem.key ? { scale: [1, 1.01, 1] } : { scale: 1 }}
                              transition={{ duration: 0.35 }}
                            >
                              <textarea
                                id={`call-${promptItem.key}-prompt`}
                                value={promptItem.value}
                                onChange={(e) => promptItem.set(e.target.value.slice(0, 12000))}
                                rows={5}
                                placeholder="Default prompt will load from Miscellaneous..."
                                className={`w-full resize-y rounded-lg border bg-white px-3 py-2 text-[11px] leading-relaxed text-zinc-900 outline-none transition-all placeholder:text-zinc-400 hover:border-indigo-300 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/20 dark:bg-zinc-900 dark:text-white dark:placeholder:text-zinc-500 dark:hover:border-indigo-500/50 ${
                                  aiPromptFlash === promptItem.key
                                    ? 'border-emerald-400 ring-2 ring-emerald-400/30 dark:border-emerald-500 dark:ring-emerald-500/25'
                                    : 'border-zinc-200 dark:border-zinc-800'
                                }`}
                              />
                              <AnimatePresence>
                                {aiPromptTarget === promptItem.key && aiPromptGenerating && (
                                  <motion.div
                                    key={`generating-${promptItem.key}`}
                                    initial={{ opacity: 0, scale: 0.98 }}
                                    animate={{ opacity: 1, scale: 1 }}
                                    exit={{ opacity: 0, scale: 0.98 }}
                                    transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                                    className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 rounded-lg border border-indigo-300 bg-white/90 text-center backdrop-blur-sm dark:border-indigo-500/40 dark:bg-zinc-900/90"
                                    style={{ boxShadow: '0 0 0 1px rgba(99,102,241,.18), 0 8px 24px rgba(99,102,241,.12)' }}
                                  >
                                    <motion.span
                                      animate={{ rotate: 360, scale: [1, 1.12, 1] }}
                                      transition={{ rotate: { duration: 1.1, repeat: Infinity, ease: 'linear' }, scale: { duration: 1.2, repeat: Infinity, ease: 'easeInOut' } }}
                                      className="flex"
                                    >
                                      <Sparkles className="h-4 w-4 text-indigo-500" />
                                    </motion.span>
                                    <span className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-300">
                                      Generating updated prompt…
                                    </span>
                                    <span className="flex items-center gap-1">
                                      {[0, 1, 2].map((dot) => (
                                        <motion.span
                                          key={dot}
                                          className="h-1 w-1 rounded-full bg-indigo-500"
                                          animate={{ opacity: [0.25, 1, 0.25], y: [0, -2, 0] }}
                                          transition={{ duration: 0.9, repeat: Infinity, delay: dot * 0.15 }}
                                        />
                                      ))}
                                    </span>
                                  </motion.div>
                                )}
                              </AnimatePresence>
                            </motion.div>

                            <AnimatePresence initial={false}>
                              {aiPromptTarget === promptItem.key && aiCapsuleOpen && !aiPromptGenerating && (
                                <motion.div
                                  key={`ai-capsule-${promptItem.key}`}
                                  initial={{ opacity: 0, y: -10, scale: 0.98 }}
                                  animate={{ opacity: 1, y: 0, scale: 1 }}
                                  exit={{ opacity: 0, y: -8, scale: 0.98 }}
                                  transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                                >
                                  <div className="pt-1.5">
                                    <MorphOrbInput
                                      placeholder={`Describe the change to ${promptItem.label.toLowerCase()}...`}
                                      onSubmit={(instruction) =>
                                        handleAiCustomizePrompt(promptItem.key, instruction)
                                      }
                                    />
                                  </div>
                                </motion.div>
                              )}
                            </AnimatePresence>
                            {aiPromptError && aiPromptTarget === promptItem.key && (
                              <p className="mt-1 text-[10px] text-rose-600 dark:text-rose-400">
                                {aiPromptError}
                              </p>
                            )}
                            <p className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">{promptItem.hint}</p>
                          </div>
                        </div>
                      )}
                    </div>
                  </motion.div>
                );
              })()}

            {activeChannel.id === 'call' && (canCreateCallAgents || isSavingCall) && (
              <DialNexaAgentSteps
                steps={agentSetupSteps}
                isProvisioning={isSavingCall}
                onProvision={canCreateCallAgents ? () => void handleProvisionAgents() : undefined}
              />
            )}

            {activeChannel.id === 'call' && hasCallKey && callKeyReady && callPhase !== 'key' && (
              <div className="mt-3 rounded-xl border border-indigo-200/70 bg-indigo-50/40 p-3 dark:border-indigo-900/50 dark:bg-indigo-950/20">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-800 dark:text-zinc-200">
                      <Bot className="h-3.5 w-3.5 text-indigo-500" />
                      AI agents
                    </span>
                    <p className="mt-0.5 text-[10px] text-zinc-500 dark:text-zinc-400">
                      Your receivables agents are created automatically. Expand to inspect workspace agents or publish guardrails.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleLoadAgents()}
                      disabled={isLoadingAgents}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-indigo-700 transition-colors hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-indigo-800 dark:bg-zinc-900 dark:text-indigo-300 dark:hover:bg-indigo-950/40"
                    >
                      {isLoadingAgents ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      {isLoadingAgents
                        ? 'Loading…'
                        : callAgents.length
                          ? 'Reload agents'
                          : 'Load agents'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowAgentBrowser((open) => !open)}
                      aria-expanded={showAgentBrowser}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-indigo-700 transition-colors hover:bg-indigo-50 dark:border-indigo-800 dark:bg-zinc-900 dark:text-indigo-300 dark:hover:bg-indigo-950/40"
                    >
                      {showAgentBrowser ? 'Hide' : 'Browse'}
                      <ChevronDown
                        className={`h-3.5 w-3.5 transition-transform ${showAgentBrowser ? 'rotate-180' : ''}`}
                      />
                    </button>
                  </div>
                </div>

                {showAgentBrowser && (
                <>
                {callAgents.length > 0 && (
                  <>
                    <div className="relative mt-2.5">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                      <input
                        type="search"
                        value={callAgentQuery}
                        onChange={(event) => setCallAgentQuery(event.target.value)}
                        placeholder="Search agents by name, pipeline or status"
                        className="w-full rounded-lg border border-zinc-200 bg-white py-1.5 pl-8 pr-3 text-[11px] text-zinc-900 outline-none transition-colors placeholder:text-zinc-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-800 dark:bg-zinc-900 dark:text-white dark:placeholder:text-zinc-600"
                      />
                    </div>

                    <div className="mt-2 max-h-64 space-y-1.5 overflow-y-auto pr-1">
                      {filteredCallAgents.length === 0 ? (
                        <p className="rounded-lg bg-zinc-100 px-2.5 py-3 text-center text-[11px] text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
                          No agents match “{callAgentQuery}”.
                        </p>
                      ) : (
                        filteredCallAgents.map((agent) => {
                          const selected = selectedAgentId === agent.id;
                          const inUse = callAgentId === agent.id;
                          const statusLabel =
                            agent.published === true
                              ? 'Live'
                              : agent.published === false
                                ? 'Draft'
                                : agent.status || '';
                          const meta = [
                            agent.pipeline,
                            agent.agentType ? agent.agentType.replace(/_/g, ' ') : '',
                            agent.versionNumber ? `v${agent.versionNumber}` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ');
                          const detailVoiceSub = [
                            agentDetail?.voiceProvider,
                            agentDetail?.voiceGender,
                            agentDetail?.voiceAccent,
                          ]
                            .filter(Boolean)
                            .join(' · ');

                          return (
                            <div
                              key={agent.id}
                              className={`overflow-hidden rounded-xl border transition-colors ${
                                selected
                                  ? 'border-indigo-300 bg-indigo-50/70 dark:border-indigo-700 dark:bg-indigo-950/40'
                                  : inUse
                                    ? 'border-indigo-300 bg-indigo-50/40 ring-1 ring-indigo-400/50 dark:border-indigo-700 dark:bg-indigo-950/30 dark:ring-indigo-700/60'
                                    : 'border-zinc-200 bg-white hover:border-indigo-200 dark:border-zinc-800 dark:bg-zinc-900/60 dark:hover:border-indigo-900'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => handleOpenAgent(agent)}
                                className="flex w-full cursor-pointer items-start gap-2.5 px-2.5 py-2.5 text-left"
                                aria-expanded={selected}
                              >
                                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-purple-600 text-[11px] font-bold text-white shadow-sm shadow-indigo-500/30">
                                  {agentInitials(agent.name)}
                                </span>

                                <span className="min-w-0 flex-1">
                                  <span className="flex items-center gap-1.5">
                                    <span className="truncate text-[11px] font-semibold text-zinc-900 dark:text-white">
                                      {agent.name}
                                    </span>
                                    {statusLabel && (
                                      <span
                                        className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${agentStatusClass(
                                          agent.published,
                                          agent.status
                                        )}`}
                                      >
                                        {statusLabel}
                                      </span>
                                    )}
                                    {inUse && (
                                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-indigo-300 bg-indigo-100 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-indigo-700 dark:border-indigo-600 dark:bg-indigo-950/70 dark:text-indigo-200">
                                        <CheckCircle2 className="h-2.5 w-2.5" />
                                        In use
                                      </span>
                                    )}
                                  </span>

                                  <span className="mt-0.5 block truncate text-[10px] text-zinc-500 dark:text-zinc-400">
                                    {meta || agent.description || 'DialNexa agent'}
                                  </span>

                                  {(agent.voice || agent.language || agent.llm) && (
                                    <span className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[9px] text-zinc-500 dark:text-zinc-400">
                                      {agent.voice && (
                                        <span className="inline-flex items-center gap-1">
                                          <Mic className="h-2.5 w-2.5 text-indigo-500" />
                                          {agent.voice}
                                        </span>
                                      )}
                                      {agent.language && (
                                        <span className="inline-flex items-center gap-1">
                                          <Globe className="h-2.5 w-2.5 text-indigo-500" />
                                          {agent.language}
                                        </span>
                                      )}
                                      {agent.llm && (
                                        <span className="inline-flex items-center gap-1">
                                          <Cpu className="h-2.5 w-2.5 text-indigo-500" />
                                          {agent.llm}
                                        </span>
                                      )}
                                    </span>
                                  )}
                                </span>

                                {isLoadingAgentDetail && selected ? (
                                  <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-indigo-500" />
                                ) : (
                                  <ChevronRight
                                    className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform ${
                                      selected ? 'rotate-90' : ''
                                    }`}
                                  />
                                )}
                              </button>

                              {selected && agentDetail && (
                                <div className="border-t border-indigo-200/70 bg-white/50 px-3 py-3 dark:border-indigo-900/60 dark:bg-zinc-950/30">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[9px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                                      Agent configuration
                                    </span>
                                    <span className="truncate font-mono text-[9px] text-zinc-400 dark:text-zinc-500">
                                      {agentDetail.id}
                                    </span>
                                  </div>

                                  {callAgentId === agentDetail.id && (
                                    <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-indigo-50 px-2 py-1.5 text-[10px] leading-relaxed text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300">
                                      <PhoneCall className="mt-0.5 h-3 w-3 shrink-0" />
                                      <span>
                                        Linked for calls. Each receivables agent uses its own configured
                                        voice; saving Voice Calls syncs its voice and prompt.
                                      </span>
                                    </p>
                                  )}

                                  <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                                    <AgentFact
                                      label="Voice"
                                      value={agentDetail.voice}
                                      sub={detailVoiceSub}
                                    />
                                    <AgentFact
                                      label="Language"
                                      value={agentDetail.language}
                                      sub={agentDetail.languageCode}
                                    />
                                    <AgentFact
                                      label="Model"
                                      value={agentDetail.llm}
                                      sub={agentDetail.llmProvider}
                                    />
                                    <AgentFact
                                      label="Pipeline"
                                      value={agentDetail.pipeline}
                                      sub={
                                        agentDetail.agentType
                                          ? agentDetail.agentType.replace(/_/g, ' ')
                                          : undefined
                                      }
                                    />
                                  </div>

                                  {agentDetail.description && (
                                    <p className="mt-2 text-[10px] leading-relaxed text-zinc-600 dark:text-zinc-400">
                                      {agentDetail.description}
                                    </p>
                                  )}

                                  {agentDetail.systemPrompt && (
                                    <div className="mt-2">
                                      <div className="text-[9px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                                        System prompt
                                      </div>
                                      <p className="mt-1 max-h-28 overflow-y-auto whitespace-pre-wrap rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-[10px] leading-relaxed text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300">
                                        {agentDetail.systemPrompt}
                                      </p>
                                    </div>
                                  )}

                                  {agentDetail.welcomeMessage && (
                                    <div className="mt-2">
                                      <div className="text-[9px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                                        Welcome message
                                      </div>
                                      <p className="mt-1 whitespace-pre-wrap rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-[10px] leading-relaxed text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300">
                                        {agentDetail.welcomeMessage}
                                      </p>
                                    </div>
                                  )}

                                  {!agentDetail.voice &&
                                    !agentDetail.language &&
                                    !agentDetail.llm &&
                                    !agentDetail.description &&
                                    !agentDetail.systemPrompt &&
                                    !agentDetail.welcomeMessage && (
                                      <p className="mt-2 text-[10px] text-zinc-500 dark:text-zinc-400">
                                        This agent has no extra configuration fields.
                                      </p>
                                    )}

                                  <div className="mt-3 border-t border-indigo-200/70 pt-3 dark:border-indigo-900/60">
                                    <div className="text-[9px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                                      Voice agent guardrails
                                    </div>
                                    <p className="mt-0.5 text-[10px] text-zinc-500 dark:text-zinc-400">
                                      Publishing resolves the draft version via GET, then PATCHes DialNexa with is_published: true and safe bounds.
                                    </p>

                                    <div className="mt-2 space-y-2">
                                      <div>
                                        <div className="mb-1 flex items-center justify-between text-[10px] font-semibold text-zinc-700 dark:text-zinc-300">
                                          <label htmlFor="dialnexa-welcome-message">Welcome message</label>
                                          <span className="text-[9px] font-normal text-zinc-400">
                                            {agentWelcomeMessage.length}/240
                                          </span>
                                        </div>
                                        <textarea
                                          id="dialnexa-welcome-message"
                                          rows={2}
                                          value={agentWelcomeMessage}
                                          onChange={(event) =>
                                            setAgentWelcomeMessage(event.target.value.slice(0, 240))
                                          }
                                          placeholder="Short greeting spoken when the call connects"
                                          className="w-full resize-y rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] text-zinc-900 outline-none focus:border-indigo-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-white"
                                        />
                                      </div>

                                      <div>
                                        <label
                                          htmlFor="dialnexa-boosted-keywords"
                                          className="mb-1 block text-[10px] font-semibold text-zinc-700 dark:text-zinc-300"
                                        >
                                          Boosted keywords
                                        </label>
                                        <input
                                          id="dialnexa-boosted-keywords"
                                          value={agentBoostedKeywords}
                                          onChange={(event) => setAgentBoostedKeywords(event.target.value)}
                                          placeholder="payment, invoice, promise (max 100 terms)"
                                          className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] text-zinc-900 outline-none focus:border-indigo-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-white"
                                        />
                                      </div>

                                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                                        {[
                                          { id: 'silence', label: 'Silence (15–30s)', value: agentSilenceSeconds, set: setAgentSilenceSeconds },
                                          { id: 'ring', label: 'Ring (10–30s)', value: agentRingSeconds, set: setAgentRingSeconds },
                                          { id: 'max', label: 'Max call (s)', value: agentMaxDurationSeconds, set: setAgentMaxDurationSeconds },
                                        ].map((field) => (
                                          <div key={field.id}>
                                            <label
                                              htmlFor={`dialnexa-${field.id}`}
                                              className="mb-1 block text-[9px] font-semibold text-zinc-600 dark:text-zinc-400"
                                            >
                                              {field.label}
                                            </label>
                                            <input
                                              id={`dialnexa-${field.id}`}
                                              type="number"
                                              value={field.value}
                                              onChange={(event) => field.set(event.target.value)}
                                              className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-900 outline-none focus:border-indigo-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-white"
                                            />
                                          </div>
                                        ))}
                                      </div>

                                      <button
                                        type="button"
                                        disabled={isPublishingAgent}
                                        onClick={() => void handlePublishAgentConfig()}
                                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
                                      >
                                        {isPublishingAgent ? (
                                          <Loader2 className="h-3 w-3 animate-spin" />
                                        ) : (
                                          <CheckCircle2 className="h-3 w-3" />
                                        )}
                                        {isPublishingAgent ? 'Publishing…' : 'Publish agent'}
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </>
                )}

                {!callAgents.length && !isLoadingAgents && (
                  <p className="mt-2 text-[10px] text-zinc-500 dark:text-zinc-400">
                    {enteredCallKey
                      ? 'Agents load automatically once the key is valid.'
                      : callKeyHint
                        ? 'Using your saved key. Agents load automatically.'
                        : 'Enter your DialNexa API key above to load your agents.'}
                  </p>
                )}
                </>
                )}
              </div>
            )}

            {/* Channel actions */}
            {activeChannel.id !== 'email' && activeChannel.id !== 'whatsapp' && (
            <div className="mt-3 flex flex-col-reverse gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800 sm:flex-row sm:items-center sm:justify-between">
              <div>
                {isConnected ? (
                  <button
                    onClick={handleDisconnect}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-rose-200 px-3 py-1.5 text-[11px] font-semibold text-rose-600 transition-colors hover:bg-rose-50 dark:border-rose-800 dark:text-rose-400 dark:hover:bg-rose-950/40"
                  >
                    <Unplug className="h-3.5 w-3.5" />
                    Disconnect
                  </button>
                ) : activeChannel.id !== 'call' ? (
                  <span className="text-[10px] text-zinc-400 dark:text-zinc-500">
                    Save to make this channel available to sequences.
                  </span>
                ) : null}
              </div>

              {(activeChannel.id !== 'call' || isConnected || canCreateCallAgents) && (
                <button
                  onClick={handleSave}
                  disabled={isSaving}
                  className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 px-4 py-2 text-xs font-semibold text-white shadow-md shadow-purple-600/25 transition-all hover:opacity-95 hover:shadow-purple-600/35 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Save className="h-3.5 w-3.5" />
                  {isSaving
                    ? 'Saving…'
                    : isConnected
                      ? 'Save changes'
                      : activeChannel.id === 'call'
                        ? 'Create agent'
                        : 'Save & connect'}
                </button>
              )}
            </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-zinc-200 bg-zinc-50 px-4 py-2.5 dark:border-zinc-800 dark:bg-[#0D0E16] sm:px-5">
          <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
            {connectedCount === visibleChannels.length
              ? 'All channels in your plan are connected.'
              : `${visibleChannels.length - connectedCount} channel${visibleChannels.length - connectedCount === 1 ? '' : 's'} in your plan still need setup.`}
          </span>
          {hasLockedChannels && onOpenUpgrade && (
            <button
              type="button"
              onClick={onOpenUpgrade}
              className="inline-flex cursor-pointer items-center gap-1 text-[10px] font-semibold text-purple-600 hover:text-purple-700 dark:text-purple-400 dark:hover:text-purple-300"
            >
              <Lock className="h-3 w-3" />
              More channels on higher plans — Upgrade
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default ChannelSetupModal;
