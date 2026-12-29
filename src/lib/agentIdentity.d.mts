export type AgentNameGender = 'female' | 'male' | '';

export const DEFAULT_AGENT_NAME: string;
export const DEFAULT_AGENT_SYSTEM_PROMPT: string;
export const DEFAULT_AGENT_WELCOME_MESSAGE: string;
export const AGENT_NAME_MAX_LENGTH: number;
export const WELCOME_MESSAGE_MAX_LENGTH: number;

export function cleanAgentNameInput(value: unknown): string;
export function sanitizeAgentName(value: unknown): string;
export function resolveAgentName(value: unknown, fallback?: unknown): string;
export function inferAgentNameGender(name: unknown): AgentNameGender;
export function normalizeVoiceGender(value: unknown): '' | 'female' | 'male';
export function applyAgentIdentityToPrompt(
  text: unknown,
  options?: { name?: unknown; previousNames?: string[] | string }
): string;
export function buildAgentSystemPrompt(name?: unknown): string;
export function buildAgentWelcomeMessage(name?: unknown): string;
export function filterVoicesByGender<T extends { gender?: unknown }>(
  voices: readonly T[] | null | undefined,
  gender?: unknown
): T[];
export function pickVoiceForGender<T>(
  voices: readonly T[] | null | undefined,
  gender?: unknown
): T | null;
