/**
 * Resolve which Configure Channels options a plan tier may connect.
 * Uses only the server-provided `recovery_plan_limits` projection plus the
 * fallback tier rules; never reads Supabase directly from the browser.
 */

export const SETUP_CHANNEL_IDS = ['ai', 'call', 'email', 'whatsapp'];

/** Fallback rules when /api/plan-limits has no row for the account's tier. */
const TIER_DEFAULTS = {
  free: { ai: true, call: false, email: true, whatsapp: false },
  basic: { ai: true, call: false, email: true, whatsapp: true },
  growth: { ai: true, call: true, email: true, whatsapp: true },
  enterprise: { ai: true, call: true, email: true, whatsapp: true },
};

function normalizeTier(value) {
  const normalized = String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normalized.includes('enterprise')) return 'enterprise';
  if (normalized.includes('growth') || normalized.includes('pro')) return 'growth';
  if (normalized.includes('basic') || normalized.includes('starter')) return 'basic';
  if (normalized.includes('free')) return 'free';
  return 'free';
}

function asStringArray(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return value.split(',').map((item) => item.trim()).filter(Boolean);
  }
  return null;
}

function channelFromToken(value) {
  const key = String(value || '').toLowerCase().trim();
  if (!key) return null;
  if (key.includes('whatsapp') || /\bwa\b/.test(key)) return 'whatsapp';
  if (key.includes('email') || key.includes('mail')) return 'email';
  if (key.includes('voice') || key.includes('call') || key.includes('phone')) return 'call';
  if (key.includes('ai') || key.includes('assistant') || key.includes('llm')) return 'ai';
  return null;
}

/**
 * @param {Record<string, unknown> | null | undefined} row
 * @param {string} tier
 * @returns {{ ai: boolean, call: boolean, email: boolean, whatsapp: boolean }}
 */
export function resolveAllowedSetupChannels(row, tier) {
  const base = TIER_DEFAULTS[normalizeTier(tier)];
  if (!row || typeof row !== 'object') return { ...base };

  // The AI Assistant holds the per-account LLM key used for invoice extraction
  // and has no dedicated column in recovery_plan_limits, so it stays on every plan.
  const allowed = { ai: true, call: base.call, email: base.email, whatsapp: base.whatsapp };

  const configured = asStringArray(row.allowed_channels);
  const mapped = configured ? configured.map(channelFromToken).filter(Boolean) : [];
  if (mapped.some((channel) => channel === 'email' || channel === 'whatsapp' || channel === 'call')) {
    return {
      ai: true,
      call: mapped.includes('call'),
      email: mapped.includes('email'),
      whatsapp: mapped.includes('whatsapp'),
    };
  }

  if (typeof row.email_enabled === 'boolean') allowed.email = row.email_enabled;
  if (typeof row.whatsapp_enabled === 'boolean') allowed.whatsapp = row.whatsapp_enabled;
  if (typeof row.ai_calls_enabled === 'boolean') allowed.call = row.ai_calls_enabled;

  return allowed;
}
