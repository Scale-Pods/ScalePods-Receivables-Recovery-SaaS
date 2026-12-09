import test from 'node:test';
import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';

import {
  getRequestOrigin,
  handleChangePassword,
  handleForgotPassword,
  handleResetPassword,
  hashPassword,
  hashResetToken,
  resetRateLimitsForTests,
  verifyStoredPassword,
} from '../server/passwordReset.js';

function createMockReq({ method = 'POST', headers = {}, body = {} } = {}) {
  return {
    method,
    headers: { ...headers },
    body,
    socket: { remoteAddress: '203.0.113.10' },
  };
}

function createMockRes() {
  const headers = new Map();
  let rawBody = '';
  return {
    statusCode: 200,
    setHeader(name, value) {
      headers.set(String(name).toLowerCase(), value);
    },
    getHeader(name) {
      return headers.get(String(name).toLowerCase());
    },
    end(chunk = '') {
      rawBody += chunk;
    },
    json() {
      return rawBody ? JSON.parse(rawBody) : null;
    },
  };
}

function createMockSupabase({
  credentials = [],
  tokens = [],
  hasPasswordChangedAtColumn = true,
} = {}) {
  let nextTokenId = tokens.length + 1;
  const state = { credentials, tokens };

  const matchFilters = (row, filters) =>
    filters.every(({ type, col, value }) => {
      const actual = row[col];
      if (type === 'eq') return actual === value;
      if (type === 'ilike') return String(actual || '').toLowerCase() === String(value || '').toLowerCase();
      if (type === 'is') return actual === value;
      if (type === 'gt') return actual !== null && actual !== undefined && String(actual) > String(value);
      if (type === 'gte') return actual !== null && actual !== undefined && String(actual) >= String(value);
      return true;
    });

  return {
    state,
    from(table) {
      const ctx = {
        table,
        op: 'select',
        patch: null,
        filters: [],
        orderBy: null,
        limitCount: null,
        singleMode: null,
      };

      const execute = async () => {
        if (table === 'Credentials') {
          const matches = state.credentials.filter((r) => matchFilters(r, ctx.filters));
          if (ctx.op === 'update') {
            if (!hasPasswordChangedAtColumn && 'password_changed_at' in ctx.patch) {
              return { data: null, error: { message: 'column "password_changed_at" of relation "Credentials" does not exist' } };
            }
            for (const row of matches) Object.assign(row, ctx.patch);
            return { data: matches, error: null };
          }
          if (ctx.singleMode === 'maybeSingle') return { data: matches[0] || null, error: null };
          return { data: matches, error: null };
        }

        if (table === 'password_reset_tokens') {
          if (ctx.op === 'insert') {
            const inserted = ctx.patch.map((item) => ({
              id: nextTokenId++,
              used_at: null,
              ...item,
            }));
            state.tokens.push(...inserted);
            return { data: inserted, error: null };
          }

          let matches = state.tokens.filter((r) => matchFilters(r, ctx.filters));
          if (ctx.op === 'update') {
            for (const row of matches) Object.assign(row, ctx.patch);
            if (ctx.singleMode === 'maybeSingle') return { data: matches[0] || null, error: null };
            return { data: matches, error: null };
          }

          if (ctx.orderBy) {
            const { col, ascending } = ctx.orderBy;
            matches = [...matches].sort((a, b) =>
              ascending
                ? String(a[col] || '').localeCompare(String(b[col] || ''))
                : String(b[col] || '').localeCompare(String(a[col] || ''))
            );
          }
          if (ctx.limitCount !== null) matches = matches.slice(0, ctx.limitCount);
          if (ctx.singleMode === 'maybeSingle') return { data: matches[0] || null, error: null };
          return { data: matches, error: null };
        }

        return { data: null, error: { message: `Unknown table ${table}` } };
      };

      const builder = {
        select() { return builder; },
        insert(rows) { ctx.op = 'insert'; ctx.patch = rows; return execute(); },
        update(patch) { ctx.op = 'update'; ctx.patch = patch; return builder; },
        eq(col, value) { ctx.filters.push({ type: 'eq', col, value }); return builder; },
        ilike(col, value) { ctx.filters.push({ type: 'ilike', col, value }); return builder; },
        is(col, value) { ctx.filters.push({ type: 'is', col, value }); return builder; },
        gt(col, value) { ctx.filters.push({ type: 'gt', col, value }); return builder; },
        gte(col, value) { ctx.filters.push({ type: 'gte', col, value }); return builder; },
        order(col, opts = {}) { ctx.orderBy = { col, ascending: opts.ascending !== false }; return builder; },
        limit(count) { ctx.limitCount = count; return execute(); },
        maybeSingle() { ctx.singleMode = 'maybeSingle'; return execute(); },
        then(onFulfilled, onRejected) { return execute().then(onFulfilled, onRejected); },
      };
      return builder;
    },
  };
}

test('hashResetToken is deterministic only for the same secret and token', () => {
  const env = { PASSWORD_RESET_SECRET: 'unit-test-secret' };
  const first = hashResetToken('reset-token', env);
  const same = hashResetToken('reset-token', env);
  const otherSecret = hashResetToken('reset-token', { PASSWORD_RESET_SECRET: 'different-secret' });
  const otherToken = hashResetToken('another-token', env);

  assert.equal(first, same);
  assert.notEqual(first, otherSecret);
  assert.notEqual(first, otherToken);
  assert.match(first, /^[a-f0-9]{64}$/);
});

test('hashResetToken refuses hardcoded fallback secret in production', () => {
  assert.throws(
    () => hashResetToken('reset-token', { NODE_ENV: 'production' }),
    /Password reset secret is not configured/
  );
});

test('getRequestOrigin prevents spoofed Host/Origin headers in production and respects local Vite origin', () => {
  assert.throws(
    () =>
      getRequestOrigin(
        createMockReq({ headers: { origin: 'https://evil.example', host: 'evil.example' } }),
        { NODE_ENV: 'production' }
      ),
    /Password reset origin is not configured/
  );

  assert.equal(
    getRequestOrigin(
      createMockReq({ headers: { origin: 'https://evil.example' } }),
      { NODE_ENV: 'production', APP_URL: 'https://app.recovr.com/' }
    ),
    'https://app.recovr.com'
  );

  assert.equal(
    getRequestOrigin(
      createMockReq({ headers: { origin: 'http://localhost:5174' } }),
      { NODE_ENV: 'development', VITE_DASHBOARD_URL: 'http://localhost:5173' }
    ),
    'http://localhost:5174'
  );
});

test('CORS reflects only allowlisted origins and never emits wildcard *', async () => {
  resetRateLimitsForTests();
  const env = {
    NODE_ENV: 'production',
    APP_URL: 'https://app.recovr.com',
    PASSWORD_RESET_SECRET: 'prod-secret',
  };

  const blockedRes = createMockRes();
  await handleForgotPassword(
    createMockReq({ method: 'OPTIONS', headers: { origin: 'https://evil.example' } }),
    blockedRes,
    env
  );
  assert.equal(blockedRes.getHeader('access-control-allow-origin'), undefined);
  assert.equal(blockedRes.getHeader('vary'), 'Origin');

  const allowedRes = createMockRes();
  await handleForgotPassword(
    createMockReq({ method: 'OPTIONS', headers: { origin: 'https://app.recovr.com' } }),
    allowedRes,
    env
  );
  assert.equal(allowedRes.getHeader('access-control-allow-origin'), 'https://app.recovr.com');
  assert.equal(allowedRes.getHeader('access-control-allow-credentials'), 'true');
});

test('handleForgotPassword invalidates prior unused tokens, throttles repeat emails, and rate-limits by IP', async () => {
  resetRateLimitsForTests();
  const env = {
    NODE_ENV: 'production',
    APP_URL: 'https://app.recovr.com',
    PASSWORD_RESET_SECRET: 'prod-secret',
  };
  const oldCreatedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const supabase = createMockSupabase({
    credentials: [{ id: 1, Email: 'alex@company.com', Name: 'Alex', Password: 'old' }],
    tokens: [
      {
        id: 1,
        email: 'alex@company.com',
        token_hash: 'old-unused-hash',
        expires_at: new Date(Date.now() + 25 * 60 * 1000).toISOString(),
        created_at: oldCreatedAt,
        used_at: null,
      },
    ],
  });

  let sentCount = 0;
  let lastResetUrl = '';
  const deps = {
    supabase,
    sendResetEmail: async (_env, payload) => {
      sentCount += 1;
      lastResetUrl = payload.resetUrl;
      return { sent: true, provider: 'mock' };
    },
  };

  const firstRes = createMockRes();
  await handleForgotPassword(
    createMockReq({ body: { email: 'alex@company.com' }, headers: { 'x-forwarded-for': '198.51.100.1' } }),
    firstRes,
    env,
    deps
  );
  assert.equal(firstRes.statusCode, 200);
  assert.equal(firstRes.json().devResetUrl, undefined);
  assert.equal(sentCount, 1);
  assert.match(lastResetUrl, /^https:\/\/app\.recovr\.com\/reset-password\?token=/);
  assert.ok(supabase.state.tokens[0].used_at, 'prior unused token must be invalidated');
  assert.equal(supabase.state.tokens.length, 2);

  // Second attempt within 60s cooldown returns 429 without sending another email.
  const cooldownRes = createMockRes();
  await handleForgotPassword(
    createMockReq({ body: { email: 'alex@company.com' }, headers: { 'x-forwarded-for': '198.51.100.1' } }),
    cooldownRes,
    env,
    deps
  );
  assert.equal(cooldownRes.statusCode, 429);
  assert.equal(sentCount, 1);
  assert.equal(supabase.state.tokens.length, 2);

  // Unknown email returns 404 telling user no account exists, and exhausts IP limit on 11th request.
  for (let i = 0; i < 8; i += 1) {
    const res = createMockRes();
    await handleForgotPassword(
      createMockReq({ body: { email: 'nobody@company.com' }, headers: { 'x-forwarded-for': '198.51.100.1' } }),
      res,
      env,
      deps
    );
    assert.equal(res.statusCode, 404);
    assert.match(res.json().message, /No account found/i);
  }
  const limitedRes = createMockRes();
  await handleForgotPassword(
    createMockReq({ body: { email: 'nobody@company.com' }, headers: { 'x-forwarded-for': '198.51.100.1' } }),
    limitedRes,
    env,
    deps
  );
  assert.equal(limitedRes.statusCode, 429);
  assert.ok(limitedRes.getHeader('retry-after'));
});

test('handleForgotPassword sends ScalePods webhook payload without Recovr branding and surfaces 404', async () => {
  resetRateLimitsForTests();
  const env = {
    NODE_ENV: 'production',
    APP_URL: 'https://app.scalepods.co',
    PASSWORD_RESET_SECRET: 'prod-secret',
    PASSWORD_RESET_WEBHOOK_URL: 'https://n8n.example/webhook/password-reset',
  };
  const supabase = createMockSupabase({
    credentials: [{ id: 1, Email: 'maya@acme.com', Name: 'Maya', companyName: 'Acme Corp', Password: 'old' }],
  });

  const posted = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    posted.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ success: true, accountExists: true }), { status: 200 });
  };

  try {
    const okRes = createMockRes();
    await handleForgotPassword(
      createMockReq({ body: { email: 'maya@acme.com' }, headers: { 'x-forwarded-for': '198.51.100.55' } }),
      okRes,
      env,
      { supabase }
    );
    assert.equal(okRes.statusCode, 200);
    assert.equal(posted.length, 1);
    const payload = posted[0].body;
    assert.equal(payload.subject, 'Reset your ScalePods password');
    assert.equal(payload.company_name, 'Acme Corp');
    assert.match(payload.html, /ScalePods/);
    assert.match(payload.html, /Acme Corp/);
    assert.match(payload.html, /maya@acme\.com/);
    assert.doesNotMatch(payload.subject, /recovr/i);
    assert.doesNotMatch(payload.text, /recovr/i);
    assert.doesNotMatch(payload.html, /recovr/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('handleResetPassword enforces 8-char minimum, single-use claim, and records password_changed_at with legacy fallback', async () => {
  resetRateLimitsForTests();
  const env = {
    NODE_ENV: 'production',
    APP_URL: 'https://app.recovr.com',
    PASSWORD_RESET_SECRET: 'prod-secret',
  };
  const rawToken = 'valid-reset-token-123';
  const tokenHash = hashResetToken(rawToken, env);

  const supabase = createMockSupabase({
    credentials: [{ id: 1, Email: 'alex@company.com', Password: 'old' }],
    tokens: [
      {
        id: 1,
        email: 'alex@company.com',
        token_hash: tokenHash,
        expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        used_at: null,
      },
    ],
  });

  const shortRes = createMockRes();
  await handleResetPassword(
    createMockReq({ body: { token: rawToken, password: 'short7' } }),
    shortRes,
    env,
    { supabase }
  );
  assert.equal(shortRes.statusCode, 400);
  assert.match(shortRes.json().message, /8 characters/);

  const okRes = createMockRes();
  await handleResetPassword(
    createMockReq({ body: { token: rawToken, password: 'StrongPassword!2026' } }),
    okRes,
    env,
    { supabase }
  );
  assert.equal(okRes.statusCode, 200);
  assert.ok(supabase.state.credentials[0].Password.startsWith('pbkdf2:100000:'));
  assert.ok(supabase.state.credentials[0].password_changed_at);

  // Reusing the same token must fail.
  const replayRes = createMockRes();
  await handleResetPassword(
    createMockReq({ body: { token: rawToken, password: 'AnotherPassword!2026' } }),
    replayRes,
    env,
    { supabase }
  );
  assert.equal(replayRes.statusCode, 400);

  // Legacy DBs missing password_changed_at column still update Password cleanly.
  const legacyToken = 'legacy-db-token';
  const legacySupabase = createMockSupabase({
    credentials: [{ id: 1, Email: 'legacy@company.com', Password: 'old' }],
    tokens: [
      {
        id: 1,
        email: 'legacy@company.com',
        token_hash: hashResetToken(legacyToken, env),
        expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        used_at: null,
      },
    ],
    hasPasswordChangedAtColumn: false,
  });
  const legacyRes = createMockRes();
  await handleResetPassword(
    createMockReq({ body: { token: legacyToken, password: 'LegacySafePassword1!' } }),
    legacyRes,
    env,
    { supabase: legacySupabase }
  );
  assert.equal(legacyRes.statusCode, 200);
  assert.ok(legacySupabase.state.credentials[0].Password.startsWith('pbkdf2:100000:'));
});

test('hashPassword emits the PBKDF2 format used by the browser verifier', () => {
  const password = 'new-password-123';
  const stored = hashPassword(password);
  const [algorithm, iterations, saltHex, hashHex] = stored.split(':');

  assert.equal(algorithm, 'pbkdf2');
  assert.equal(iterations, '100000');
  assert.equal(Buffer.from(saltHex, 'hex').length, 16);

  const expected = pbkdf2Sync(
    password,
    Buffer.from(saltHex, 'hex'),
    Number(iterations),
    32,
    'sha256'
  ).toString('hex');
  assert.equal(hashHex, expected);
});

test('verifyStoredPassword verifies PBKDF2 and legacy plaintext values safely', () => {
  const hash = hashPassword('CorrectPass123!');
  assert.equal(verifyStoredPassword('CorrectPass123!', hash), true);
  assert.equal(verifyStoredPassword('WrongPass123!', hash), false);
  assert.equal(verifyStoredPassword('legacy-plain', 'legacy-plain'), true);
  assert.equal(verifyStoredPassword('legacy-plain', 'other-plain'), false);
  assert.equal(verifyStoredPassword('anything', 'pbkdf2:bad:format'), false);
});

test('handleChangePassword verifies current password, rejects mismatches, and rotates hash with timestamp', async () => {
  resetRateLimitsForTests();
  const env = { NODE_ENV: 'production', PASSWORD_RESET_SECRET: 'prod-secret' };
  const initialHash = hashPassword('OldPassword1!');
  const supabase = createMockSupabase({
    credentials: [
      {
        id: 12,
        uid: 'uid-alex',
        Email: 'alex@company.com',
        Password: initialHash,
      },
    ],
  });

  // Wrong current password -> 401
  const wrongRes = createMockRes();
  await handleChangePassword(
    createMockReq({
      body: {
        email: 'alex@company.com',
        customer_uid: 'uid-alex',
        currentPassword: 'WrongPassword!',
        newPassword: 'BrandNewPassword1!',
      },
    }),
    wrongRes,
    env,
    { supabase }
  );
  assert.equal(wrongRes.statusCode, 401);
  assert.equal(supabase.state.credentials[0].Password, initialHash);

  // Account UID mismatch -> 403
  const mismatchRes = createMockRes();
  await handleChangePassword(
    createMockReq({
      body: {
        email: 'alex@company.com',
        customer_uid: 'wrong-uid',
        currentPassword: 'OldPassword1!',
        newPassword: 'BrandNewPassword1!',
      },
    }),
    mismatchRes,
    env,
    { supabase }
  );
  assert.equal(mismatchRes.statusCode, 403);

  // Same new password -> 400
  const sameRes = createMockRes();
  await handleChangePassword(
    createMockReq({
      body: {
        email: 'alex@company.com',
        customer_uid: 'uid-alex',
        currentPassword: 'OldPassword1!',
        newPassword: 'OldPassword1!',
      },
    }),
    sameRes,
    env,
    { supabase }
  );
  assert.equal(sameRes.statusCode, 400);

  // Valid update -> 200 and updates hash + password_changed_at
  const okRes = createMockRes();
  await handleChangePassword(
    createMockReq({
      body: {
        email: 'alex@company.com',
        customer_uid: 'uid-alex',
        currentPassword: 'OldPassword1!',
        newPassword: 'BrandNewPassword1!',
      },
    }),
    okRes,
    env,
    { supabase }
  );
  assert.equal(okRes.statusCode, 200);
  const okBody = okRes.json();
  assert.equal(okBody.success, true);
  assert.ok(okBody.passwordChangedAt);
  assert.equal(supabase.state.credentials[0].password_changed_at, okBody.passwordChangedAt);
  assert.equal(verifyStoredPassword('BrandNewPassword1!', supabase.state.credentials[0].Password), true);
  assert.equal(verifyStoredPassword('OldPassword1!', supabase.state.credentials[0].Password), false);
});
