import test from 'node:test';
import assert from 'node:assert/strict';

import dialnexaTestCallHandler from '../api/dialnexa-test-call.js';
import dialnexaCallHandler from '../api/dialnexa-call.js';
import { placeDialnexaTestCall } from '../server/dialnexaCalls.js';
import { encryptAiKey } from '../server/aiCredentials.js';
import { startFakeSupabase } from './fakeSupabase.mjs';

function createResponseRecorder() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(key, value) {
      this.headers[key.toLowerCase()] = value;
    },
    end(payload) {
      this.body = payload || '';
    },
  };
}

function makeRequest(body, method = 'POST') {
  return {
    method,
    url: '/api/dialnexa-call',
    headers: {},
    body: JSON.stringify(body),
  };
}

test('placeDialnexaTestCall normalizes E.164 and marks metadata.is_test_call', async () => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(JSON.stringify({ data: { call_id: 'call_test_1' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const result = await placeDialnexaTestCall(
      {},
      {
        apiKey: 'dn_test_key',
        agentId: 'agent_1',
        phoneNumber: '9876543210',
        countryISO: 'IN',
        phoneNumberId: '+919900000000',
        dynamicVariables: { contact_name: 'Asha' },
        metadata: { customer_uid: 'tenant_1' },
      }
    );
    assert.equal(captured.url, 'https://api.dialnexa.com/v1/calls');
    assert.equal(captured.init.method, 'POST');
    const body = JSON.parse(captured.init.body);
    assert.equal(body.phone_number, '+919876543210');
    assert.equal(body.agent_id, 'agent_1');
    assert.equal(body.agent_version_number, 1);
    assert.equal(body.phone_number_id, '+919900000000');
    assert.deepEqual(body.dynamic_variables, { contact_name: 'Asha' });
    assert.deepEqual(body.metadata, { customer_uid: 'tenant_1', is_test_call: true });
    assert.equal(result.callId, 'call_test_1');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('/api/dialnexa-test-call proxies phone_number_id, dynamic_variables and is_test_call', async () => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(JSON.stringify({ data: { call_id: 'call_test_2' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const res = createResponseRecorder();
    await dialnexaTestCallHandler(
      makeRequest({
        apiKey: 'dn_test_key',
        agentId: 'agent_1',
        phoneNumber: '4155552671',
        countryISO: 'US',
        phoneNumberId: '+14155550000',
        dynamicVariables: { invoice_no: 'INV-100' },
        metadata: { customer_email: 'asha@example.com' },
      }),
      res,
      {}
    );

    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).success, true);
    assert.equal(captured.url, 'https://api.dialnexa.com/v1/calls');
    const body = JSON.parse(captured.init.body);
    assert.equal(body.phone_number, '+14155552671');
    assert.equal(body.phone_number_id, '+14155550000');
    assert.deepEqual(body.dynamic_variables, { invoice_no: 'INV-100' });
    assert.equal(body.metadata.is_test_call, true);
    assert.equal(body.metadata.customer_email, 'asha@example.com');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('/api/dialnexa-call decrypts the saved call_key, publishes the agent and dispatches', async () => {
  const fake = await startFakeSupabase({
    rows: [{ id: 42, customer_uid: 'tenant_1', call_1_status: 'pending' }],
  });
  const env = {
    ...fake.env,
    AI_CREDENTIALS_SECRET: 'tenant-encryption-secret',
  };
  // Seed the existing encrypted credential column through the real schema.
  const { createClient } = await import('@supabase/supabase-js');
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  await supabase.from('Credentials').insert([
    {
      uid: 'tenant_1',
      'Email': 'tenant@example.com',
      call_key: encryptAiKey('dn_tenant_secret_key', env),
      'Call_PhNo': '+919900000000',
    },
  ]);

  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.dialnexa.com')) return originalFetch(url, init);
    calls.push({ url, init });
    if (init.method === 'GET') {
      return new Response(
        JSON.stringify({
          data: {
            id: 'agent_tenant',
            current_version_number: '3',
            versions: [{ version_number: '3', is_published: false }],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.endsWith('/v1/agents/agent_tenant')) {
      return new Response(JSON.stringify({ data: { id: 'agent_tenant' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ data: { call_id: 'call_tenant_1' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const res = createResponseRecorder();
    await dialnexaCallHandler(
      makeRequest({
        uid: 'tenant_1',
        email: 'tenant@example.com',
        entityId: 42,
        agentId: 'agent_tenant',
        phoneNumber: '9876543210',
        countryISO: 'IN',
        dynamicVariables: { contact_name: 'Asha', amount: '₹5,000' },
        agentConfig: { welcome_message: 'Hello from RECOVR' },
      }),
      res,
      env
    );

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.success, true);
    assert.equal(body.callId, 'call_tenant_1');
    assert.equal(body.agentId, 'agent_tenant');
    assert.equal(body.phoneNumberId, '+919900000000');
    assert.equal(body.keyHint.endsWith('key'), true);
    assert.ok(!JSON.stringify(body).includes('dn_tenant_secret_key'));

    assert.equal(calls.length, 3);
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer dn_tenant_secret_key');
    assert.equal(calls[1].init.method, 'PATCH');
    const patch = JSON.parse(calls[1].init.body);
    assert.equal(patch.is_published, true);
    assert.equal(patch.version_number, 3);
    assert.equal(calls[2].url, 'https://api.dialnexa.com/v1/calls');
    const call = JSON.parse(calls[2].init.body);
    assert.equal(call.phone_number, '+919876543210');
    assert.equal(call.phone_number_id, '+919900000000');
    assert.equal(call.agent_id, 'agent_tenant');
    assert.deepEqual(call.dynamic_variables, { contact_name: 'Asha', amount: '₹5,000' });
    assert.equal(call.metadata.entity_id, '42');
    assert.equal(call.metadata.customer_uid, 'tenant_1');
    assert.equal('is_test_call' in call.metadata, false);
  } finally {
    globalThis.fetch = originalFetch;
    await fake.close();
  }
});

test('/api/dialnexa-call rejects invalid recipient numbers before calling DialNexa', async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
  };

  try {
    const res = createResponseRecorder();
    await dialnexaCallHandler(
      makeRequest({ apiKey: 'dn_key', agentId: 'agent_1', phoneNumber: '123' }),
      res,
      {}
    );
    assert.equal(res.statusCode, 400);
    assert.match(JSON.parse(res.body).error, /E\.164/);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
