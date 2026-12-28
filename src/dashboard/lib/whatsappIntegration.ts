export interface WhatsAppIntegration {
  status: string;
  provider: string;
  phone_number: string | null;
  phone_number_id: string | null;
  waba_id: string | null;
  verified_name: string | null;
  connected_at: string | null;
  payment?: { status?: string; account_review_status?: string | null } | null;
  templates?: Array<{ name?: string; status?: string; language?: string; category?: string }>;
  templates_synced_at?: string | null;
}

export interface WhatsAppConfig {
  app_id: string;
  config_id: string;
  graph_version: string;
  is_configured: boolean;
  missing?: string[];
}

/** Returns `{ config, error }` so the UI can distinguish "unreachable" from "not configured". */
export async function getWhatsAppConfig(): Promise<{ config: WhatsAppConfig | null; error: string | null }> {
  try {
    const res = await fetch('/api/whatsapp-config');
    const contentType = String(res.headers.get('content-type') || '');
    if (!res.ok || !contentType.includes('application/json')) {
      return {
        config: null,
        error: `WhatsApp config endpoint unavailable (HTTP ${res.status}). Check server env and /api routes.`,
      };
    }
    const data = await res.json().catch(() => ({}));
    if (!data?.success) {
      return { config: null, error: data?.error || 'Could not load WhatsApp config.' };
    }
    return {
      config: {
        app_id: String(data.app_id || ''),
        config_id: String(data.config_id || ''),
        graph_version: String(data.graph_version || 'v27.0'),
        is_configured: Boolean(data.is_configured),
        missing: Array.isArray(data.missing) ? data.missing.map(String) : undefined,
      },
      error: null,
    };
  } catch (error: any) {
    return { config: null, error: error?.message || 'Could not reach WhatsApp config endpoint.' };
  }
}

export async function getWhatsAppIntegration(uid: string, email?: string): Promise<WhatsAppIntegration | null> {
  if (!uid && !email) return null;
  try {
    const params = new URLSearchParams();
    if (uid) params.set('uid', uid);
    if (email) params.set('email', email);
    const res = await fetch(`/api/whatsapp-integration?${params.toString()}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) return null;
    return (data.integration as WhatsAppIntegration) || null;
  } catch {
    return null;
  }
}

export async function disconnectWhatsAppIntegration(uid: string, email?: string): Promise<boolean> {
  try {
    const res = await fetch('/api/whatsapp-integration', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid, email }),
    });
    const data = await res.json().catch(() => ({}));
    return Boolean(res.ok && data?.success);
  } catch {
    return false;
  }
}

export async function finalizeWhatsAppEmbeddedSignup(input: {
  uid: string;
  email?: string;
  code: string;
  waba_id?: string;
  phone_number_id?: string;
  business_id?: string;
}): Promise<{ success: boolean; integration?: WhatsAppIntegration; error?: string }> {
  const res = await fetch('/api/whatsapp-embedded-signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    return { success: false, error: data?.error || 'WhatsApp signup failed.' };
  }
  return { success: true, integration: data.integration as WhatsAppIntegration };
}

export async function syncWhatsAppTemplates(uid: string, email?: string) {
  const res = await fetch('/api/whatsapp-templates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uid, email, action: 'sync' }),
  });
  return res.json().catch(() => ({}));
}

export async function checkWhatsAppPayment(uid: string, email?: string) {
  const res = await fetch('/api/whatsapp-payment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uid, email }),
  });
  return res.json().catch(() => ({}));
}
