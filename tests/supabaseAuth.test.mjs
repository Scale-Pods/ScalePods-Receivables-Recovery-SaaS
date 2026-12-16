import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  completeAuthCallbackFlow,
  ensureCredentialProfileForAuthUser,
} from '../src/lib/supabaseAuthFlow.mjs';
import authProfileHandler from '../api/auth-profile.js';
import authLoginHandler from '../api/auth-login.js';

const BLOCKED = new Set(['gmail.com', 'yahoo.com', 'outlook.com']);

const testDeps = {
  validateWorkEmail(email) {
    const clean = String(email || '').trim().toLowerCase();
    const domain = clean.split('@')[1] || '';
    if (!domain || BLOCKED.has(domain)) {
      return {
        isValid: false,
        domain,
        error: 'Sign-up requires a corporate work email address.',
      };
    }
    return { isValid: true, domain, rootDomain: domain };
  },
  resolveDomainSeatPlan(tiers, fallbackCount = 0) {
    const seats = tiers.some((t) => String(t).toLowerCase() === 'growth') ? 5 : 3;
    return { tier: seats === 5 ? 'growth' : 'free', seats, count: fallbackCount };
  },
  hasUnlimitedDomainSeats(domain) {
    return domain === 'scalepods.co';
  },
  async hashPassword(pw) {
    return `pbkdf2:mock:${pw.slice(0, 8)}`;
  },
  getCurrencyCode(val, fallback = 'INR') {
    return String(val || fallback).trim().toUpperCase();
  },
};

function createMockSupabase({ credentials = [], authUser = null } = {}) {
  const state = {
    credentials: credentials.map((r) => ({ ...r })),
    exchangedCodes: [],
    verifiedOtps: [],
    signOutCalls: 0,
  };

  function makeCredQuery() {
    const filters = [];
    let orExpr = null;
    let pendingInsert = null;

    const runSelect = () =>
      state.credentials.filter((row) => {
        const andPass = filters.every(({ op, col, val }) => {
          const left = String(row[col] ?? '');
          const right = String(val ?? '');
          return op === 'ilike' ? left.toLowerCase() === right.toLowerCase() : left === right;
        });
        if (!andPass) return false;
        if (!orExpr) return true;
        return orExpr.split(',').some((clause) => {
          const m = clause.match(/^([^.]+)\.ilike\.(.+)$/);
          if (!m) return false;
          const [, col, pattern] = m;
          const needle = pattern.replace(/%/g, '').toLowerCase();
          return String(row[col] ?? '').toLowerCase().includes(needle);
        });
      });

    const builder = {
      select() {
        return builder;
      },
      eq(col, val) {
        filters.push({ op: 'eq', col, val });
        return builder;
      },
      ilike(col, val) {
        filters.push({ op: 'ilike', col, val });
        return builder;
      },
      or(expr) {
        orExpr = expr;
        return builder;
      },
      insert(rows) {
        pendingInsert = rows.map((r, idx) => ({ id: state.credentials.length + idx + 10, ...r }));
        state.credentials.push(...pendingInsert);
        return builder;
      },
      single() {
        const row = pendingInsert?.[0] || runSelect()[0] || null;
        return Promise.resolve({ data: row ? { ...row } : null, error: null });
      },
      maybeSingle() {
        const row = runSelect()[0] || null;
        return Promise.resolve({ data: row ? { ...row } : null, error: null });
      },
      then(resolve, reject) {
        return Promise.resolve({ data: runSelect().map((r) => ({ ...r })), error: null }).then(
          resolve,
          reject
        );
      },
    };
    return builder;
  }

  return {
    state,
    from(table) {
      assert.equal(table, 'Credentials');
      return makeCredQuery();
    },
    auth: {
      async exchangeCodeForSession(code) {
        state.exchangedCodes.push(code);
        return { data: { session: { user: authUser } }, error: null };
      },
      async verifyOtp({ token_hash, type }) {
        state.verifiedOtps.push({ token_hash, type });
        return { data: { session: { user: authUser } }, error: null };
      },
      async getSession() {
        return { data: { session: authUser ? { user: authUser } : null }, error: null };
      },
      async getUser() {
        return { data: { user: authUser }, error: null };
      },
      async signOut() {
        state.signOutCalls += 1;
        return { error: null };
      },
    },
  };
}

test('completeAuthCallbackFlow exchanges PKCE code and resolves existing Credentials account', async () => {
  const supabase = createMockSupabase({
    credentials: [
      {
        id: 7,
        uid: 'sb-uuid-7',
        Email: 'founder@acmecorp.com',
        Name: 'Founder Acme',
        Tier: 'growth',
        Role: 'owner',
        companyName: 'Acme Corp',
      },
    ],
    authUser: {
      id: 'sb-uuid-7',
      email: 'founder@acmecorp.com',
      user_metadata: { full_name: 'Founder Acme' },
    },
  });

  const res = await completeAuthCallbackFlow(
    supabase,
    'https://receivables.scalepods.tech/auth/google/callback?code=pkce-code-123',
    testDeps
  );

  assert.equal(res.error, null);
  assert.deepEqual(supabase.state.exchangedCodes, ['pkce-code-123']);
  assert.equal(res.account.email, 'founder@acmecorp.com');
  assert.equal(res.account.planTier, 'growth');
  assert.equal(res.account.customer_uid, 'sb-uuid-7');
});

test('completeAuthCallbackFlow rejects new personal Gmail Google sign-ups and signs out', async () => {
  const supabase = createMockSupabase({
    credentials: [],
    authUser: {
      id: 'sb-gmail-1',
      email: 'someone@gmail.com',
      user_metadata: { full_name: 'Personal User' },
    },
  });

  const res = await completeAuthCallbackFlow(
    supabase,
    'https://receivables.scalepods.tech/auth/google/callback?code=pkce-gmail',
    testDeps
  );

  assert.equal(res.account, null);
  assert.match(String(res.error), /corporate work email/i);
  assert.equal(supabase.state.signOutCalls, 1);
  assert.equal(supabase.state.credentials.length, 0);
});

test('completeAuthCallbackFlow supports email verification OTP and enforces domain seat limits', async () => {
  const supabase = createMockSupabase({
    credentials: [
      { id: 1, Email: 'a@beta.io', Tier: 'free', Role: 'owner' },
      { id: 2, Email: 'b@beta.io', Tier: 'free', Role: 'client' },
      { id: 3, Email: 'c@beta.io', Tier: 'free', Role: 'client' },
    ],
    authUser: {
      id: 'sb-uuid-4',
      email: 'd@beta.io',
      user_metadata: { full_name: 'Fourth Member', company_name: 'Beta' },
    },
  });

  const blocked = await completeAuthCallbackFlow(
    supabase,
    'https://receivables.scalepods.tech/auth/google/callback?token_hash=tok-9&type=signup',
    testDeps
  );
  assert.deepEqual(supabase.state.verifiedOtps, [{ token_hash: 'tok-9', type: 'signup' }]);
  assert.equal(blocked.account, null);
  assert.match(String(blocked.error), /limit of 3/i);
  assert.equal(supabase.state.signOutCalls, 1);

  const openCompanySb = createMockSupabase({ credentials: [] });
  const created = await ensureCredentialProfileForAuthUser(
    openCompanySb,
    { id: 'sb-new-1', email: 'alex@northstar.io', user_metadata: { full_name: 'Alex N' } },
    testDeps
  );
  assert.equal(created.error, null);
  assert.equal(created.account.role, 'owner');
  assert.equal(created.account.customer_uid, 'sb-new-1');
});

test('frontend bundle configuration never exposes server-side secrets', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const viteCfg = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
  const sbClient = fs.readFileSync(path.join(root, 'src/lib/supabase.ts'), 'utf8');
  const emailClient = fs.readFileSync(path.join(root, 'src/lib/emailIntegration.ts'), 'utf8');

  assert.equal(/envPrefix:\s*\[[^\]]*'SUPABASE_'/.test(viteCfg), false);
  assert.equal(/import\.meta\.env\.SUPABASE_SERVICE_ROLE_KEY/.test(sbClient), false);
  assert.equal(/import\.meta\.env\.VITE_GOOGLE_CLIENT_SECRET/.test(emailClient), false);
});

function createServerMockRes() {
  let raw = '';
  const headers = new Map();
  return {
    statusCode: 200,
    setHeader(k, v) { headers.set(String(k).toLowerCase(), v); },
    end(chunk) { if (chunk) raw += String(chunk); },
    json() { return raw ? JSON.parse(raw) : null; },
  };
}

test('auth-profile deletes rejected personal-email user from Supabase auth.users', async () => {
  const deletedUsers = [];
  const sb = createMockSupabase({
    credentials: [],
    authUser: { id: 'personal-uuid-1', email: 'someone@gmail.com' },
  });
  const adminClient = {
    ...sb,
    auth: {
      admin: {
        async deleteUser(id) {
          deletedUsers.push(id);
          return { data: {}, error: null };
        },
      },
    },
  };
  const anonClient = {
    auth: {
      async getUser() {
        return { data: { user: { id: 'personal-uuid-1', email: 'someone@gmail.com', user_metadata: {} } }, error: null };
      },
    },
  };

  const res = createServerMockRes();
  await authProfileHandler(
    { method: 'POST', body: { access_token: 'tok' } },
    res,
    {},
    { adminClient, anonClient }
  );

  assert.equal(res.statusCode, 400);
  assert.match(String(res.json().error), /work email/i);
  assert.deepEqual(deletedUsers, ['personal-uuid-1']);
});

test('auth-login prepare_password_reset returns 404 when email has no account and 200 when present', async () => {
  const sb = createMockSupabase({
    credentials: [{ id: 1, Email: 'owner@acmecorp.com', Tier: 'free' }],
  });
  const adminClient = {
    ...sb,
    auth: {
      admin: {
        async listUsers() { return { data: { users: [{ id: 'u1', email: 'owner@acmecorp.com' }] }, error: null }; },
      },
    },
  };

  const missingRes = createServerMockRes();
  await authLoginHandler(
    { method: 'POST', body: { action: 'prepare_password_reset', email: 'stranger@gmail.com' } },
    missingRes,
    {},
    { adminClient, anonClient: {} }
  );
  assert.equal(missingRes.statusCode, 404);
  assert.match(String(missingRes.json().error), /no account exists/i);

  const okRes = createServerMockRes();
  await authLoginHandler(
    { method: 'POST', body: { action: 'prepare_password_reset', email: 'owner@acmecorp.com' } },
    okRes,
    {},
    { adminClient, anonClient: {} }
  );
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.json().exists, true);
});
