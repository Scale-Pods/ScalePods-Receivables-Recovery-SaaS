import test from 'node:test';
import assert from 'node:assert/strict';

import { handleGoogleAuth } from '../server/googleAuth.js';

function createMockRes() {
  const headers = new Map();
  let rawBody = '';
  return {
    statusCode: 200,
    setHeader(k, v) {
      headers.set(String(k).toLowerCase(), v);
    },
    getHeader(k) {
      return headers.get(String(k).toLowerCase());
    },
    end(chunk) {
      if (chunk) rawBody += String(chunk);
    },
    json() {
      return rawBody ? JSON.parse(rawBody) : null;
    },
  };
}

test('handleGoogleAuth exchanges code and returns verified profile without tokens', async () => {
  const env = {
    NODE_ENV: 'production',
    APP_URL: 'https://receivables.scalepods.tech',
    GOOGLE_CLIENT_ID: 'client-123.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'secret-xyz',
  };

  let tokenRequestBody = '';
  const fetchImpl = async (url, options) => {
    if (String(url).includes('oauth2.googleapis.com/token')) {
      tokenRequestBody = String(options?.body || '');
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            access_token: 'secret-access-token',
            refresh_token: 'secret-refresh-token',
          };
        },
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          email: 'Aarav@AcmeCorp.com',
          email_verified: true,
          name: 'Aarav Mehta',
          picture: 'https://lh3.googleusercontent.com/avatar.png',
        };
      },
    };
  };

  const res = createMockRes();
  await handleGoogleAuth(
    {
      method: 'POST',
      headers: { origin: 'https://receivables.scalepods.tech' },
      body: {
        code: 'auth-code-123',
        redirectUri: 'https://receivables.scalepods.tech/auth/google/callback',
      },
    },
    res,
    env,
    { fetchImpl }
  );

  assert.equal(res.statusCode, 200);
  const json = res.json();
  assert.equal(json.success, true);
  assert.equal(json.user.email, 'aarav@acmecorp.com');
  assert.equal(json.user.name, 'Aarav Mehta');
  assert.equal(json.user.emailVerified, true);
  assert.equal('access_token' in json, false);
  assert.equal('refresh_token' in json, false);
  assert.match(tokenRequestBody, /code=auth-code-123/);
  assert.equal(res.getHeader('Cache-Control'), 'no-store');
});

test('handleGoogleAuth rejects unallowlisted redirectUri and unverified Google emails', async () => {
  const env = {
    NODE_ENV: 'production',
    APP_URL: 'https://receivables.scalepods.tech',
    GOOGLE_CLIENT_ID: 'client-123.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'secret-xyz',
  };

  const badRedirectRes = createMockRes();
  await handleGoogleAuth(
    {
      method: 'POST',
      headers: {},
      body: {
        code: 'code-1',
        redirectUri: 'https://evil.example.com/auth/google/callback',
      },
    },
    badRedirectRes,
    env
  );
  assert.equal(badRedirectRes.statusCode, 400);

  const unverifiedRes = createMockRes();
  await handleGoogleAuth(
    {
      method: 'POST',
      headers: {},
      body: {
        code: 'code-2',
        redirectUri: 'https://receivables.scalepods.tech/auth/google/callback',
      },
    },
    unverifiedRes,
    env,
    {
      fetchImpl: async (url) => {
        if (String(url).includes('oauth2.googleapis.com/token')) {
          return { ok: true, status: 200, async json() { return { access_token: 'tok' }; } };
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return { email: 'user@acmecorp.com', email_verified: false };
          },
        };
      },
    }
  );
  assert.equal(unverifiedRes.statusCode, 403);
});
