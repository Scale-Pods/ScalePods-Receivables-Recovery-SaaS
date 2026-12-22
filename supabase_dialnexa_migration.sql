-- ==============================================================================
-- RECOVR SaaS — DialNexa AI Voice & Telephony Additive Migration
-- ==============================================================================
-- Safe to re-run. Keeps the existing data-saving flow intact:
--   * Encrypted DialNexa key: public."Credentials".call_key (AES-256-GCM,
--     encrypted/decrypted by server/aiCredentials.js with AI_CREDENTIALS_SECRET)
--   * Voice, agent, calling number: Credentials.call_voice, "Call_AgentId",
--     "Call_PhNo", call_reminderprompt, call_followupprompt
--   * Call results: recovery_outreach.call_N_* columns (Steps 1..10)
--
-- This migration only adds entity mapping columns, a server-only webhook
-- idempotency/metering ledger, and column-level protection for encrypted keys.
-- ==============================================================================

-- 1. Entity mapping columns on the domain table (recovery_outreach).
alter table public.recovery_outreach add column if not exists dialnexa_agent_id text;
alter table public.recovery_outreach add column if not exists dialnexa_agent_version integer;
alter table public.recovery_outreach add column if not exists phone_number_id text;
alter table public.recovery_outreach add column if not exists voice_call_config jsonb;

create index if not exists idx_recovery_outreach_dialnexa_agent
  on public.recovery_outreach (dialnexa_agent_id);

comment on column public.recovery_outreach.dialnexa_agent_id is
  'DialNexa agent dedicated to this invoice/entity (conversation_start_type: agent_defined).';
comment on column public.recovery_outreach.dialnexa_agent_version is
  'Published DialNexa agent version used for outbound calls to this entity.';
comment on column public.recovery_outreach.phone_number_id is
  'DialNexa phone_number_id used as caller ID for this entity.';
comment on column public.recovery_outreach.voice_call_config is
  'Voice, prompt, greeting, dynamic variables and post-call analysis settings.';

-- 2. Server/service-role-only webhook idempotency & monthly metering ledger.
create table if not exists public.dialnexa_webhook_events (
  event_id text primary key,
  call_id text,
  account_id text,
  entity_id bigint,
  status text,
  duration_sec integer default 0,
  is_test_call boolean not null default false,
  received_at timestamptz not null default now()
);

create index if not exists idx_dialnexa_webhook_events_call_id
  on public.dialnexa_webhook_events (call_id);
create index if not exists idx_dialnexa_webhook_events_account_received
  on public.dialnexa_webhook_events (account_id, received_at desc);

alter table public.dialnexa_webhook_events enable row level security;

-- No policies for anon/authenticated: client sessions can never read or write
-- webhook events. Only the service role (used by /api/voice/webhook) bypasses RLS.
revoke all on public.dialnexa_webhook_events from anon, authenticated;
grant select, insert, update on public.dialnexa_webhook_events to service_role;

-- 3. Protect encrypted API keys from client-side reads.
-- The dashboard only needs key hints (••••1234), which are returned by
-- /api/call-credentials and /api/ai-credentials after server-side decryption.
-- The service role used by server endpoints retains full column access.
do $$
begin
  if has_table_privilege('anon', 'public."Credentials"', 'select') then
    revoke select (call_key, ai_key) on public."Credentials" from anon;
  end if;
  if has_table_privilege('authenticated', 'public."Credentials"', 'select') then
    revoke select (call_key, ai_key) on public."Credentials" from authenticated;
  end if;
end $$;
