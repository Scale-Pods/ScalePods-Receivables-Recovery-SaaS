export type SetupChannelId = 'ai' | 'call' | 'email' | 'whatsapp';

export type AllowedSetupChannels = Record<SetupChannelId, boolean>;

export const SETUP_CHANNEL_IDS: readonly SetupChannelId[];

export function resolveAllowedSetupChannels(
  row: Record<string, unknown> | null | undefined,
  tier: string
): AllowedSetupChannels;
