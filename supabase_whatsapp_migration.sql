-- ==============================================================================
-- RECOVR SaaS �?" WhatsApp (Meta Embedded Signup + Cloud API) Migration
-- ==============================================================================
-- Safe to re-run. Adds:
--   * account_channel_integrations: per-account WhatsApp credentials (server-only)
--   * whatsapp_webhook_events: idempotency / audit ledger for webhook deliveries
--   * outreach_log: lightweight two-way WhatsApp message log (delivery + replies)
--
-- The dashboard never reads secrets directly; server endpoints use the service
-- role and only expose safe status/hints to the browser.
-- ==============================================================================

-- 1. Per-account channel integrations (WhatsApp WABA credentials).
create table if not exists public.account_channel_integrations (
  id bigint generated always as identity primary key,
  account_id text not null,
  channel text not null default 'whatsapp',
  provider text not null default 'meta_embedded',
  status text not null default 'pending',
  phone_number text,
  phone_number_id text,
  waba_id text,
  access_token text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint account_channel_integrations_account_channel_provider_key
    unique (account_id, channel, provider)
);

create index if not exists idx_account_channel_integrations_account
  on public.account_channel_integrations (account_id, channel, status);
create index if not exists idx_account_channel_integrations_phone_number_id
  on public.account_channel_integrations (phone_number_id);

comment on table public.account_channel_integrations is
  'Per-account outbound/inbound channel credentials. WhatsApp access tokens are server-only.';
comment on column public.account_channel_integrations.access_token is
  'Meta WhatsApp access token. Server-only; never return to the browser.';

alter table public.account_channel_integrations enable row level security;

-- No policies for anon/authenticated: only the service role (server endpoints)
-- can read/write channel secrets. This matches the DialNexa webhook ledger model.
revoke all on public.account_channel_integrations from anon, authenticated;
grant select, insert, update, delete on public.account_channel_integrations to service_role;

-- 2. Webhook idempotency / audit ledger.
create table if not exists public.whatsapp_webhook_events (
  event_id text primary key,
  object_type text,
  field text,
  account_id text,
  waba_id text,
  phone_number_id text,
  payload jsonb,
  received_at timestamptz not null default now()
);

create index if not exists idx_whatsapp_webhook_events_received
  on public.whatsapp_webhook_events (received_at desc);
create index if not exists idx_whatsapp_webhook_events_account
  on public.whatsapp_webhook_events (account_id, received_at desc);

alter table public.whatsapp_webhook_events enable row level security;
revoke all on public.whatsapp_webhook_events from anon, authenticated;
grant select, insert, update on public.whatsapp_webhook_events to service_role;

-- 3. Two-way WhatsApp message log (outbound + inbound) for delivery tracking
-- and the 24-hour customer service window.
create table if not exists public.outreach_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  account_id text not null,
  entity_type text not null default 'recovery_outreach',
  entity_id text,
  channel text not null default 'whatsapp',
  direction text not null default 'outbound',
  message_type text not null default 'text',
  to_phone text,
  from_phone text,
  body text,
  template_name text,
  delivery_state text not null default 'queued',
  provider_message_id text,
  reply_to_wamid text,
  fallback_used boolean not null default false,
  error_message text,
  metadata jsonb not null default '{}'::jsonb,
  sent_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_outreach_log_provider_message_id
  on public.outreach_log (provider_message_id);
create index if not exists idx_outreach_log_whatsapp_thread
  on public.outreach_log (account_id, entity_id, channel, direction, sent_at desc);
create index if not exists idx_outreach_log_account_created
  on public.outreach_log (account_id, created_at desc);

alter table public.outreach_log enable row level security;
revoke all on public.outreach_log from anon, authenticated;
grant select, insert, update on public.outreach_log to service_role;
