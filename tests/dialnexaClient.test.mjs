import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AGENT_GUARDRAILS,
  createDialnexaAgent,
  formatE164PhoneNumber,
  isValidE164PhoneNumber,
  placeDialnexaCall,
  resolveAgentPatchTarget,
  sanitizeAgentConfig,
  sanitizeBoostedKeywords,
  syncAndPublishDialnexaAgent,
} from '../server/dialnexaClient.js';

test('formatE164PhoneNumber normalizes international, national and country-scoped numbers', () => {
  assert.equal(formatE164PhoneNumber('+91 98765 43210'), '+919876543210');
  assert.equal(formatE164PhoneNumber('0091-98765-43210'), '+919876543210');
  assert.equal(formatE164PhoneNumber('9876543210', 'IN'), '+919876543210');
  assert.equal(formatE164PhoneNumber('09876543210', 'IN'), '+919876543210');
  assert.equal(formatE164PhoneNumber('919876543210', 'IN'), '+919876543210');
  assert.equal(formatE164PhoneNumber('(415) 555-2671', 'US'), '+14155552671');
  assert.equal(formatE164PhoneNumber('14155552671'), '+14155552671');
  assert.equal(formatE164PhoneNumber('+442070313000'), '+442070313000');

  assert.equal(formatE164PhoneNumber(''), '');
  assert.equal(formatE164PhoneNumber('123'), '');
  assert.equal(formatE164PhoneNumber('9876543210'), '');
  assert.equal(isValidE164PhoneNumber('+919876543210'), true);
  assert.equal(isValidE164PhoneNumber('919876543210'), false);
});

test('sanitizeBoostedKeywords strips punctuation, deduplicates and enforces all limits', () => {
  const terms = sanitizeBoostedKeywords([
    '  payment!!! ',
    'Payment',
    'invoice-2026',
    '<script>alert(1)</script>',
    'a'.repeat(80),
  ]);
  assert.deepEqual(terms, ['payment', 'invoice 2026', 'script alert 1 script', 'a'.repeat(50)]);
  assert.deepEqual(sanitizeBoostedKeywords('payment, invoice; payment\noverdue'), [
    'payment',
    'invoice',
    'overdue',
  ]);

  const many = Array.from({ length: 250 }, (_, index) => `keyword${index}`);
  assert.equal(sanitizeBoostedKeywords(many).length, AGENT_GUARDRAILS.boostedKeywordMaxTerms);

  const long = Array.from({ length: 100 }, (_, index) => `term${String(index).padStart(3, '0')} ${'x'.repeat(38)}`);
  const result = sanitizeBoostedKeywords(long);
  assert.ok(result.reduce((sum, term) => sum + term.length, 0) <= 2000);
});

test('sanitizeAgentConfig clamps the greeting and enforces DialNexa guardrails', () => {
  const body = sanitizeAgentConfig({
    title: 'Receivables Agent',
    welcomeMessage: 'x'.repeat(500),
    boosted_keywords: ['payment!!', 'payment', 'invoice'],
    listening_backchannel: false,
    predictive_preprocessing_enabled: false,
    reminder_message_interval: 10,
    end_call_on_silence_sec: 999,
    ring_duration_sec: 3,
    max_call_duration_sec: 99999,
    outbound_phone_numbers: ['+919876543210', 'invalid'],
  });

  assert.equal(body.conversation_start_type, 'agent_defined');
  assert.equal(body.is_published, true);
  assert.equal(body.welcome_message.length, 240);
  assert.deepEqual(body.boosted_keywords, ['payment', 'invoice']);
  assert.equal('listening_backchannel' in body, false);
  assert.equal('predictive_preprocessing_enabled' in body, false);
  assert.equal(body.reminder_message_interval, 10);
  assert.equal(body.end_call_on_silence_sec, 30); // clamped to 30 and >= 10 + 5
  assert.equal(body.ring_duration_sec, 10);
  assert.equal(body.max_call_duration_sec, 7200);
  assert.deepEqual(body.outbound_phone_numbers, ['+919876543210']);

  const enabled = sanitizeAgentConfig({
    listening_backchannel: true,
    predictive_preprocessing_enabled: true,
    end_call_on_silence_sec: 2,
    ring_duration_sec: 99,
  });
  assert.equal(enabled.listening_backchannel, true);
  assert.equal(enabled.predictive_preprocessing_enabled, true);
  assert.equal(enabled.end_call_on_silence_sec, 15);
  assert.equal(enabled.ring_duration_sec, 30);
});

test('resolveAgentPatchTarget prefers the unpublished draft then current version', () => {
  const draft = resolveAgentPatchTarget({
    current_version_number: '3',
    current_version: { version_number: '2', is_published: true },
    versions: [
      { version_number: '2', is_published: true },
      { version_number: '3', is_published: false, outbound_phone_numbers: ['+14155552671'] },
    ],
  });
  assert.equal(draft.versionNumber, 3);
  assert.equal(draft.isDraft, true);
  assert.deepEqual(draft.outboundPhoneNumbers, ['+14155552671']);

  const published = resolveAgentPatchTarget({
    current_version_number: '4',
    versions: [{ version_number: '4', is_published: true }],
  });
  assert.equal(published.versionNumber, 4);
  assert.equal(published.isDraft, false);
});

test('createDialnexaAgent POSTs sanitized agent_defined config with is_published true', async () => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(
      JSON.stringify({ data: { id: 'agent_new', name: 'Collections', current_version_number: '1' } }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  try {
    const result = await createDialnexaAgent(
      'dn_key',
      { title: 'Collections', welcome_message: 'h'.repeat(300) },
      { env: {} }
    );
    assert.equal(captured.url, 'https://api.dialnexa.com/v1/agents');
    assert.equal(captured.init.method, 'POST');
    assert.equal(captured.init.headers.Authorization, 'Bearer dn_key');
    const body = JSON.parse(captured.init.body);
    assert.equal(body.conversation_start_type, 'agent_defined');
    assert.equal(body.is_published, true);
    assert.equal(body.welcome_message.length, 240);
    assert.equal(result.agent.id, 'agent_new');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('syncAndPublishDialnexaAgent GETs the agent first then PATCHes the draft with is_published true', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    if (init.method === 'GET') {
      return new Response(
        JSON.stringify({
          data: {
            id: 'agent_1',
            current_version_number: '2',
            versions: [
              { version_number: '2', is_published: false, outbound_phone_numbers: ['+919876543210'] },
              { version_number: '1', is_published: true },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ data: { id: 'agent_1', current_version_number: '2' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const result = await syncAndPublishDialnexaAgent(
      'dn_key',
      'agent_1',
      { welcome_message: 'Hello from collections', voice_id: 'voice_1' },
      { env: {} }
    );
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://api.dialnexa.com/v1/agents/agent_1');
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[1].init.method, 'PATCH');
    const body = JSON.parse(calls[1].init.body);
    assert.equal(body.version_number, 2);
    assert.equal(body.is_published, true);
    assert.equal(body.voice_id, 'voice_1');
    assert.deepEqual(body.outbound_phone_numbers, ['+919876543210']);
    assert.equal(result.versionNumber, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('placeDialnexaCall sends E.164 phone_number, phone_number_id, dynamic_variables and metadata', async () => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(JSON.stringify({ data: { call_id: 'call_123' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const result = await placeDialnexaCall(
      'dn_key',
      {
        agent_id: 'agent_1',
        phone_number: '9876543210',
        countryISO: 'IN',
        phone_number_id: '+919900000000',
        dynamic_variables: { contact_name: 'Asha' },
        metadata: { entity_id: '42', customer_uid: 'tenant_1' },
      },
      { env: {} }
    );
    assert.equal(captured.url, 'https://api.dialnexa.com/v1/calls');
    assert.equal(captured.init.method, 'POST');
    assert.deepEqual(JSON.parse(captured.init.body), {
      phone_number: '+919876543210',
      agent_id: 'agent_1',
      phone_number_id: '+919900000000',
      dynamic_variables: { contact_name: 'Asha' },
      metadata: { entity_id: '42', customer_uid: 'tenant_1' },
    });
    assert.equal(result.callId, 'call_123');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
