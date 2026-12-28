import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Info,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { WhatsAppLogo } from '../../components/WhatsAppLogo';
import {
  checkWhatsAppPayment,
  disconnectWhatsAppIntegration,
  finalizeWhatsAppEmbeddedSignup,
  getWhatsAppConfig,
  getWhatsAppIntegration,
  syncWhatsAppTemplates,
  type WhatsAppConfig,
  type WhatsAppIntegration,
} from '../lib/whatsappIntegration';

declare global {
  interface Window {
    FB?: any;
    fbAsyncInit?: () => void;
  }
}

interface Props {
  customerUid?: string;
  customerEmail?: string;
  onToast?: (type: 'success' | 'warning' | 'info', title: string, message?: string) => void;
  onIntegrationChange?: (integration: WhatsAppIntegration | null) => void;
}

const FB_SDK_ID = 'facebook-jssdk';

function loadFacebookSdk(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.FB) return Promise.resolve();
  const existing = document.getElementById(FB_SDK_ID) as HTMLScriptElement | null;
  if (existing) {
    return new Promise((resolve) => {
      existing.addEventListener('load', () => resolve(), { once: true });
      // If it already loaded, resolve on next tick.
      window.setTimeout(resolve, 1000);
    });
  }
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.id = FB_SDK_ID;
    script.async = true;
    script.defer = true;
    script.crossOrigin = 'anonymous';
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Could not load Facebook SDK.'));
    document.body.appendChild(script);
  });
}

export const WhatsAppIntegrationCard: React.FC<Props> = ({
  customerUid = '',
  customerEmail = '',
  onToast,
  onIntegrationChange,
}) => {
  const [config, setConfig] = useState<WhatsAppConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [integration, setIntegration] = useState<WhatsAppIntegration | null>(null);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [busyAction, setBusyAction] = useState<'disconnect' | 'sync' | 'payment' | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const sessionInfoRef = useRef<{
    waba_id?: string;
    phone_number_id?: string;
    business_id?: string;
  } | null>(null);
  const sdkReadyRef = useRef(false);
  // Keep callbacks in refs so refreshing state never re-runs the load effect.
  const onIntegrationChangeRef = useRef(onIntegrationChange);
  const onToastRef = useRef(onToast);
  onIntegrationChangeRef.current = onIntegrationChange;
  onToastRef.current = onToast;

  const refresh = useCallback(async () => {
    if (!customerUid && !customerEmail) {
      setIntegration(null);
      onIntegrationChangeRef.current?.(null);
      setLoading(false);
      return;
    }
    const [{ config: cfg, error: cfgError }, integ] = await Promise.all([
      getWhatsAppConfig(),
      getWhatsAppIntegration(customerUid, customerEmail),
    ]);
    setConfig(cfg);
    setConfigError(cfgError);
    setIntegration(integ);
    onIntegrationChangeRef.current?.(integ);
    setLoading(false);
  }, [customerUid, customerEmail]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Listen for Embedded Signup session info.
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const origin = String(event.origin || '');
      const allowed =
        origin === 'https://www.facebook.com' ||
        origin === 'https://web.facebook.com' ||
        origin === 'https://business.facebook.com' ||
        origin.endsWith('.facebook.com');
      if (!allowed) return;
      let data = event.data;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch { return; }
      }
      if (!data || data.type !== 'WA_EMBEDDED_SIGNUP') return;

      const eventName = String(data.event || '');
      if (eventName === 'FINISH' || eventName === 'FINISH_ONLY_WABA' || eventName === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
        sessionInfoRef.current = {
          waba_id: data.data?.waba_id || data.data?.wabaId,
          phone_number_id: data.data?.phone_number_id || data.data?.phoneNumberId,
          business_id: data.data?.business_id || data.data?.businessId,
        };
      } else if (eventName === 'CANCEL') {
        setConnecting(false);
        onToastRef.current?.('info', 'WhatsApp setup cancelled', 'No changes were made.');
      } else if (eventName === 'ERROR') {
        setConnecting(false);
        onToastRef.current?.('warning', 'WhatsApp setup failed', data.data?.error_message || data.data?.message || 'Meta reported an error during signup.');
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const ensureSdk = useCallback(async () => {
    if (!config?.app_id) throw new Error('Meta App ID is not configured.');
    await loadFacebookSdk();
    if (!window.FB) throw new Error('Facebook SDK did not initialize.');
    if (!sdkReadyRef.current) {
      window.FB.init({
        appId: config.app_id,
        autoLogAppEvents: true,
        xfbml: true,
        version: config.graph_version || 'v27.0',
      });
      sdkReadyRef.current = true;
    }
  }, [config]);

  const handleConnect = async () => {
    if (!config?.is_configured || !config.config_id) {
      setShowGuide(true);
      onToast?.('warning', 'WhatsApp setup not configured', 'Server is missing Meta app configuration.');
      return;
    }
    if (!customerUid && !customerEmail) {
      onToast?.('warning', 'Account not ready', 'Missing account identity for WhatsApp connection.');
      return;
    }

    setConnecting(true);
    sessionInfoRef.current = null;
    try {
      await ensureSdk();

      const code: string | null = await new Promise((resolve) => {
        window.FB.login(
          (response: any) => {
            resolve(response?.authResponse?.code || null);
          },
          {
            config_id: config.config_id,
            response_type: 'code',
            override_default_response_type: true,
            extras: {
              version: 'v4',
              setup: {},
              featureType: '',
              sessionInfoVersion: '3',
            },
          }
        );
      });

      if (!code) {
        setConnecting(false);
        return;
      }

      // Wait briefly for the postMessage session info to arrive.
      const started = Date.now();
      let currentSession = sessionInfoRef.current as { waba_id?: string; phone_number_id?: string; business_id?: string } | null;
      while (!currentSession?.waba_id && Date.now() - started < 1500) {
        await new Promise((r) => setTimeout(r, 100));
        currentSession = sessionInfoRef.current as { waba_id?: string; phone_number_id?: string; business_id?: string } | null;
      }
      const session: { waba_id?: string; phone_number_id?: string; business_id?: string } =
        sessionInfoRef.current || {};
      if (!session.waba_id || !session.phone_number_id) {
        throw new Error('Meta signup completed but WABA/phone details were not received. Please try again.');
      }

      const result = await finalizeWhatsAppEmbeddedSignup({
        uid: customerUid,
        email: customerEmail,
        code,
        waba_id: session.waba_id,
        phone_number_id: session.phone_number_id,
        business_id: session.business_id,
      });

      if (!result.success) {
        throw new Error(result.error || 'WhatsApp signup failed.');
      }

      const next = result.integration || (await getWhatsAppIntegration(customerUid, customerEmail));
      setIntegration(next);
      onIntegrationChange?.(next);
      onToast?.('success', 'WhatsApp connected', next?.phone_number ? `Connected ${next.phone_number}.` : 'Your WhatsApp Business account is connected.');
    } catch (error: any) {
      onToast?.('warning', 'WhatsApp connection failed', error?.message || 'Could not connect WhatsApp.');
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    if (!window.confirm('Disconnect WhatsApp? Outbound messages will fall back to the platform WhatsApp number until you reconnect.')) return;
    setBusyAction('disconnect');
    try {
      const ok = await disconnectWhatsAppIntegration(customerUid, customerEmail);
      if (!ok) throw new Error('Disconnect failed.');
      setIntegration(null);
      onIntegrationChange?.(null);
      onToast?.('info', 'WhatsApp disconnected', 'The platform fallback number will be used until you reconnect.');
    } catch (error: any) {
      onToast?.('warning', 'Could not disconnect WhatsApp', error?.message || 'Try again.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncTemplates = async () => {
    setBusyAction('sync');
    try {
      const data = await syncWhatsAppTemplates(customerUid, customerEmail);
      if (!data?.success) throw new Error(data?.error || 'Template sync failed.');
      await refresh();
      onToast?.('success', 'Templates synced', 'WhatsApp template statuses were refreshed.');
    } catch (error: any) {
      onToast?.('warning', 'Template sync failed', error?.message || 'Try again.');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePaymentCheck = async () => {
    setBusyAction('payment');
    try {
      const data = await checkWhatsAppPayment(customerUid, customerEmail);
      if (!data?.success) throw new Error(data?.error || 'Payment check failed.');
      await refresh();
      if (data?.billing_url) window.open(data.billing_url, '_blank', 'noopener,noreferrer');
      onToast?.('info', 'Billing status checked', 'Opened Meta Billing Hub for confirmation.');
    } catch (error: any) {
      onToast?.('warning', 'Billing check failed', error?.message || 'Try again.');
    } finally {
      setBusyAction(null);
    }
  };

  const connected = Boolean(integration?.status === 'active' && integration?.phone_number_id);
  const templates = Array.isArray(integration?.templates) ? integration.templates : [];

  return (
    <div className="dashboard-card p-5 sm:p-6">
      <div className="flex flex-col gap-4 border-b border-slate-100 pb-5 dark:border-zinc-800/80 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3.5 sm:items-center">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-emerald-200/60 bg-emerald-500/10 dark:border-emerald-800/60">
            <WhatsAppLogo className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div>
            <h4 className="text-sm font-bold text-zinc-900 dark:text-white sm:text-base">WhatsApp Business Integration</h4>
            <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
              Connect your own WABA via Meta Embedded Signup. Falls back to the platform number when not connected.
            </p>
          </div>
        </div>

        <div className="self-start sm:self-center">
          {loading ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-500 dark:bg-zinc-800">
              <RefreshCw className="h-3 w-3 animate-spin" /> Checking...
            </span>
          ) : connected ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-400">
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
              Connected & Active
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
              <span className="h-2 w-2 rounded-full bg-zinc-400" />
              Not Connected
            </span>
          )}
        </div>
      </div>

      <div className="py-5">
        {connected ? (
          <div className="space-y-4">
            <div className="flex flex-col items-start justify-between gap-4 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#0B0C12] sm:flex-row sm:items-center">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
                  <WhatsAppLogo className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-zinc-900 dark:text-white">
                      {integration?.verified_name || 'WhatsApp Business'}
                    </span>
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                  </div>
                  <div className="text-xs font-mono font-medium text-emerald-700 dark:text-emerald-400">
                    {integration?.phone_number || integration?.phone_number_id || 'Connected'}
                  </div>
                  <div className="mt-0.5 text-[10px] text-zinc-500 dark:text-zinc-400">
                    WABA: {integration?.waba_id || '—'} {integration?.connected_at ? `• Connected ${new Date(integration.connected_at).toLocaleString()}` : ''}
                  </div>
                </div>
              </div>

              <button
                onClick={handleDisconnect}
                disabled={busyAction === 'disconnect'}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-50 disabled:opacity-60 dark:border-rose-800 dark:text-rose-400 dark:hover:bg-rose-950/40 sm:flex-none"
              >
                {busyAction === 'disconnect' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogOut className="h-3.5 w-3.5" />}
                <span>Disconnect</span>
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-[#0E0F16]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-zinc-800 dark:text-zinc-200">Templates</span>
                  <button
                    onClick={handleSyncTemplates}
                    disabled={busyAction === 'sync'}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-medium text-zinc-600 hover:bg-zinc-100 disabled:opacity-60 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    {busyAction === 'sync' ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                    Sync
                  </button>
                </div>
                <p className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                  {templates.length > 0 ? `${templates.length} template(s) on record.` : 'Default templates are provisioned during signup. Sync to refresh status.'}
                </p>
                {templates.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {templates.slice(0, 4).map((t, i) => (
                      <div key={`${t.name || 'tpl'}-${i}`} className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="truncate font-mono text-zinc-600 dark:text-zinc-300">{t.name || 'template'}</span>
                        <span className="shrink-0 text-zinc-500 dark:text-zinc-400">{t.status || 'unknown'}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-[#0E0F16]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-zinc-800 dark:text-zinc-200">Billing / Payment</span>
                  <button
                    onClick={handlePaymentCheck}
                    disabled={busyAction === 'payment'}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-medium text-zinc-600 hover:bg-zinc-100 disabled:opacity-60 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    {busyAction === 'payment' ? <Loader2 className="h-3 w-3 animate-spin" /> : <ExternalLink className="h-3 w-3" />}
                    Check
                  </button>
                </div>
                <p className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                  Status: <span className="font-medium text-zinc-700 dark:text-zinc-200">{integration?.payment?.status || 'not checked'}</span>
                </p>
                <p className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                  Meta requires billing to be set up for production messaging. "Check" opens Meta Billing Hub.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-col items-stretch justify-between gap-3 sm:flex-row sm:items-center">
              <button
                onClick={handleConnect}
                disabled={connecting || loading}
                className="inline-flex items-center justify-center gap-2.5 rounded-xl border border-emerald-300 bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition-all hover:bg-emerald-700 disabled:opacity-60 dark:border-emerald-700"
              >
                {connecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <WhatsAppLogo className="h-4 w-4" color="currentColor" />}
                <span>{connecting ? 'Connecting WhatsApp...' : 'Connect WhatsApp'}</span>
              </button>

              <button
                onClick={() => setShowGuide((v) => !v)}
                className="inline-flex items-center gap-1 self-center text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
              >
                <Info className="h-3.5 w-3.5" />
                <span>Setup guide</span>
              </button>
            </div>

            {configError && !loading && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-[11px] text-amber-900 dark:text-amber-200">
                <div className="flex items-center justify-between gap-2 font-semibold">
                  <span className="flex items-center gap-2">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                    Server Meta config unavailable
                  </span>
                  <button
                    onClick={() => void refresh()}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-500/30 px-2 py-0.5 text-[10px] font-medium hover:bg-amber-500/15"
                  >
                    <RefreshCw className="h-3 w-3" /> Retry
                  </button>
                </div>
                <p className="mt-1 text-amber-800 dark:text-amber-300">{configError}</p>
              </div>
            )}

            {!configError && config && !config.is_configured && !loading && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-[11px] text-amber-900 dark:text-amber-200">
                <div className="flex items-center gap-2 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                  Server Meta config missing
                </div>
                <p className="mt-1 text-amber-800 dark:text-amber-300">
                  Set{(config.missing?.length ? ` ${config.missing.join(', ')} ` : ' the Meta app variables ')}on the server (and redeploy so serverless functions pick them up).
                </p>
              </div>
            )}
          </div>
        )}

        {showGuide && (
          <div className="mt-4 space-y-2 rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-[#0E0F16] dark:text-zinc-300">
            <div className="flex items-center gap-2 font-bold text-zinc-900 dark:text-white">
              <ShieldCheck className="h-4 w-4 text-emerald-500" />
              <span>WhatsApp Embedded Signup (Meta)</span>
            </div>
            <p className="text-[11px] leading-relaxed">
              This uses the shared ScalePods Meta app. Your WABA credentials are stored server-side and never exposed to the browser.
            </p>
            <ul className="list-disc space-y-1 pl-4 text-[11px]">
              <li>Click <strong>Connect WhatsApp</strong> and complete the Meta popup.</li>
              <li>We exchange the code, subscribe webhooks, register the number, and provision default templates.</li>
              <li>Set up billing in Meta Billing Hub for production delivery.</li>
              <li>Webhook URL: <code className="rounded bg-zinc-200 px-1 font-mono dark:bg-zinc-800">/api/whatsapp-webhook</code></li>
            </ul>
          </div>
        )}
      </div>
    </div>
  );
};

export default WhatsAppIntegrationCard;
