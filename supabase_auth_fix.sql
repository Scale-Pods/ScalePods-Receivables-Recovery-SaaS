-- ==============================================================================
-- RECOVR — Password reset / Credentials RLS hotfix
-- ==============================================================================
-- Run this in your Supabase Dashboard: SQL Editor -> "New query" -> Run.
-- Safe to re-run.
--
-- WHY THIS IS NEEDED
-- -----------------
-- The browser signs in with the anon key and resolves (or provisions) a row in
-- public."Credentials". If the INSERT/UPDATE policies below are missing, every
-- profile resolution fails with:
--   "new row violates row-level security policy for table \"Credentials\""
-- (HTTP 403), which is what breaks sign-in and password recovery.
--
-- The base schema already contains these statements; re-running them here
-- applies them to a project where the full schema was never executed.
-- ==============================================================================

-- Make sure the column the policies rely on exists (some older projects are
-- missing it entirely).
alter table public."Credentials" add column if not exists uid uuid;
alter table public."Credentials" add column if not exists customer_uid text;
alter table public."Credentials" add column if not exists password_changed_at timestamptz;

-- Copy existing uid values into customer_uid so lookups by either column work.
update public."Credentials" set customer_uid = uid::text where customer_uid is null and uid is not null;

-- Credentials is queried from the browser (anon key) for pre-auth checks.
alter table public."Credentials" enable row level security;

drop policy if exists "Credentials read" on public."Credentials";
create policy "Credentials read"
  on public."Credentials"
  for select
  to anon, authenticated
  using (true);

-- Allow an authenticated user to create their own row.
--(auth.uid() is the verified Supabase Auth user id; Email comes from the JWT.)
drop policy if exists "Credentials insert own row" on public."Credentials";
create policy "Credentials insert own row"
  on public."Credentials"
  for insert
  to authenticated
  with check (
    uid = auth.uid()
    or lower("Email") = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

-- Allow an authenticated user to update only their own row.
drop policy if exists "Credentials update own row" on public."Credentials";
create policy "Credentials update own row"
  on public."Credentials"
  for update
  to authenticated
  using (
    uid = auth.uid()
    or lower("Email") = lower(coalesce(auth.jwt() ->> 'email', ''))
  )
  with check (
    uid = auth.uid()
    or lower("Email") = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

-- ------------------------------------------------------------------------------
-- Supabase Auth configuration (Dashboard, not SQL)
-- ------------------------------------------------------------------------------
-- 1. Authentication -> URL Configuration -> Redirect URLs, allowlist BOTH:
--      http://localhost:5173/reset-password
--      https://receivables.scalepods.tech/reset-password
--    (and the /auth/google/callback equivalents if using Google sign-in).
-- 2. Authentication -> Email -> confirm the "Confirm email" setting. Password
--    reset emails are only sent to users with a confirmed email address.
-- 3. Check the "Logs" tab in Supabase Dashboard while clicking "Send Reset Link"
--    to see the exact reason if mail is still not delivered (e.g. rate limit,
--    SMTP quota, or a bounce from the recipient's spam filter).
-- ------------------------------------------------------------------------------
