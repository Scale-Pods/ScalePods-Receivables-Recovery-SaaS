/**
 * Shared browser helpers for the per-account AI configuration.
 *
 * The dashboard never receives the API key itself — only a masked hint and
 * whether the account can run AI features.
 */

export const AI_SETUP_EVENT = 'recovr:open-channel-setup';
export const AI_CREDENTIALS_UPDATED_EVENT = 'recovr:ai-credentials-updated';

export interface AiCredentialStatus {
  configured: boolean;
  provider: string;
  model: string;
  keyHint: string;
  hasKey: boolean;
  /** A key is stored but this server cannot decrypt it; the user must reconnect. */
  needsReconnect: boolean;
}

export interface AiCredentialIdentity {
  uid?: string;
  email?: string;
}

export const EMPTY_AI_CREDENTIAL_STATUS: AiCredentialStatus = {
  configured: false,
  provider: '',
  model: '',
  keyHint: '',
  hasKey: false,
  needsReconnect: false,
};

/** Ask the dashboard to open Configure Channels (AI tab). */
export function requestAiChannelSetup(reason = 'invoice-upload'): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(AI_SETUP_EVENT, { detail: { reason } }));
}

/** Broadcast that the saved AI model/key changed so dependent screens refetch. */
export function notifyAiCredentialsUpdated(configured: boolean): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(AI_CREDENTIALS_UPDATED_EVENT, { detail: { configured } }));
}

/** Read the account's AI configuration. Never returns the API key. */
export async function fetchAiCredentialStatus(
  identity: AiCredentialIdentity
): Promise<AiCredentialStatus> {
  const params = new URLSearchParams();
  const uid = String(identity.uid || '').trim();
  const email = String(identity.email || '').trim();

  if (uid && uid !== 'local_user') params.set('uid', uid);
  if (email) params.set('email', email);
  if (![...params.keys()].length) return EMPTY_AI_CREDENTIAL_STATUS;

  try {
    const response = await fetch(`/api/ai-credentials?${params.toString()}`);
    if (!response.ok) return EMPTY_AI_CREDENTIAL_STATUS;
    const data = await response.json();
    return {
      configured: Boolean(data?.configured && data?.hasKey && data?.model),
      provider: typeof data?.provider === 'string' ? data.provider : '',
      model: typeof data?.model === 'string' ? data.model : '',
      keyHint: typeof data?.keyHint === 'string' ? data.keyHint : '',
      hasKey: Boolean(data?.hasKey),
      needsReconnect: Boolean(data?.needsReconnect),
    };
  } catch {
    // Static/offline host: AI extraction is unavailable until the API exists.
    return EMPTY_AI_CREDENTIAL_STATUS;
  }
}
