import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AGENT_GUARDRAILS,
  createDialnexaAgent,
  formatE164PhoneNumber,
  isValidE164PhoneNumber,
  placeDialnexaCall,
  provisionDialnexaReceivablesAgents,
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

test('provisionDialnexaReceivablesAgents mirrors the n8n two-agent flow', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let createdCount = 0;
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path, method, body });

    if (path === '/v1/agents' && method === 'GET') {
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }
    if (path === '/v1/agents' && method === 'POST') {
      createdCount += 1;
      return new Response(JSON.stringify({ data: { id: `agent_created_${createdCount}` } }), { status: 200 });
    }
    if (path.startsWith('/v1/organization-phone-numbers') && method === 'GET') {
      return new Response(
        JSON.stringify({ data: { items: [{ id: 'ph_1', phone_number: '918031278415', country_iso: '91' }] } }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  };

  try {
    const result = await provisionDialnexaReceivablesAgents(
      'dn_key',
      {
        voiceId: 'voice_1',
        callingNumber: '+91 80312 78415',
        followupPrompt: 'Followup script',
        reminderPrompt: 'Reminder script',
        webhookUrl: 'https://example.com/webhook',
        webhookSecret: 'secret',
      },
      { env: {} }
    );

    assert.equal(result.followupAgentId, 'agent_created_1');
    assert.equal(result.reminderAgentId, 'agent_created_2');
    assert.equal(result.phoneNumberId, 'ph_1');
    assert.equal(result.callerId, '918031278415');
    assert.deepEqual(result.warnings, []);

    const creates = calls.filter((call) => call.path === '/v1/agents' && call.method === 'POST');
    assert.equal(creates.length, 2);
    assert.equal(creates[0].body.title, 'Receivables FollowUp Agent');
    assert.equal(creates[1].body.title, 'Receivables Reminder Agent');
    for (const create of creates) {
      assert.equal(create.body.version_title, 'Version 0');
      assert.equal(create.body.agent_type, 'Single_Prompt_Agent');
      assert.equal(create.body.pipeline_type, 'Cascaded');
      assert.equal(create.body.timezone, 'Asia/Kolkata');
      assert.equal(create.body.voice_id, 'voice_1');
      assert.equal(create.body.llm_id, 'llm_meqtu4wm4xh2c6');
      assert.equal(create.body.transcriber_id, 'trs_tr0soniox001xx');
      assert.ok(create.body.system_prompt_text);
      assert.ok(create.body.welcome_message.includes('{{company}}'));
      assert.ok(create.body.prompt_text);
      assert.equal(create.body.end_call_on_silence_sec, 15);
      assert.equal(create.body.max_call_duration_sec, 900);
      assert.equal(create.body.llm_temperature, 0.4);
      assert.equal(create.body.voicemail_detection, true);
      assert.equal(create.body.hangup_on_voicemail, true);
      assert.equal(create.body.answering_machine_handling_enabled, true);
      assert.equal(create.body.post_call_analysis.length, 3);
      assert.equal('conversation_start_type' in create.body, false);
      assert.equal('is_published' in create.body, false);
    }

    const assignments = calls.filter((call) => call.method === 'POST' && call.path.endsWith('/phone-numbers'));
    assert.equal(assignments.length, 2);
    assert.deepEqual(assignments[0].body, { phone_number_id: 'ph_1', direction: 'outbound', move: true });

    const publishes = calls.filter(
      (call) => call.method === 'PATCH' && /^\/v1\/agents\/agent_created_\d+$/.test(call.path) && call.body?.is_published === true
    );
    assert.equal(publishes.length, 2);

    const sharedOutbound = calls.find((call) => call.path === '/v1/organization-phone-numbers/ph_1/shared-outbound');
    assert.ok(sharedOutbound);
    assert.deepEqual(sharedOutbound.body, { enabled: true });

    const webhooks = calls.filter((call) => call.path === '/v1/user-webhooks' && call.method === 'POST');
    assert.equal(webhooks.length, 2);
    assert.deepEqual(webhooks[0].body.events, ['call.completed']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('provisionDialnexaReceivablesAgents applies a distinct voice per agent across create, update and publish', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let createdCount = 0;
  globalThis.fetch = async (url, init) => {
    const parsedUrl = new URL(url);
    const path = parsedUrl.pathname;
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path, method, body });

    if (path === '/v1/voices' && method === 'GET') {
      return new Response(
        JSON.stringify({
          data: [
            { id: 'voice_fu', name: 'Asha', provider: 'cartesia', gender: 'female' },
            { id: 'voice_rm', name: 'Rohan', provider: 'elevenlabs', gender: 'male' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (path === '/v1/agents' && method === 'GET') {
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }
    if (path === '/v1/agents' && method === 'POST') {
      createdCount += 1;
      return new Response(
        JSON.stringify({ data: { id: createdCount === 1 ? 'agent_fu' : 'agent_rm' } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (path.startsWith('/v1/organization-phone-numbers') && method === 'GET') {
      return new Response(
        JSON.stringify({ data: { items: [{ id: 'ph_1', phone_number: '918031278415' }] } }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  };

  try {
    const result = await provisionDialnexaReceivablesAgents(
      'dn_key',
      {
        followupVoiceId: 'voice_fu',
        reminderVoiceId: 'voice_rm',
        callingNumber: '+918031278415',
        followupPrompt: 'Followup script',
        reminderPrompt: 'Reminder script',
      },
      { env: {} }
    );

    assert.equal(result.followupAgentId, 'agent_fu');
    assert.equal(result.reminderAgentId, 'agent_rm');
    assert.equal(result.followupVoiceId, 'voice_fu');
    assert.equal(result.reminderVoiceId, 'voice_rm');
    assert.equal(result.resolvedFollowupVoice?.id, 'voice_fu');
    assert.equal(result.resolvedReminderVoice?.id, 'voice_rm');
    assert.deepEqual(result.warnings, []);

    const voiceFetches = calls.filter((call) => call.path === '/v1/voices');
    assert.equal(voiceFetches.length, 1);

    const creates = calls.filter((call) => call.path === '/v1/agents' && call.method === 'POST');
    assert.equal(creates.length, 2);
    assert.equal(creates[0].body.voice_id, 'voice_fu');
    assert.equal(creates[1].body.voice_id, 'voice_rm');

    const patchesFor = (agentId) =>
      calls.filter((call) => call.method === 'PATCH' && call.path === `/v1/agents/${agentId}`);

    const followupPatches = patchesFor('agent_fu');
    assert.equal(followupPatches.length, 2);
    assert.ok(followupPatches.every((patch) => patch.body.voice_id === 'voice_fu'));

    const reminderPatches = patchesFor('agent_rm');
    assert.equal(reminderPatches.length, 2);
    assert.ok(reminderPatches.every((patch) => patch.body.voice_id === 'voice_rm'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('provisionDialnexaReceivablesAgents applies per-agent persona names to full prompts and greetings', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let createdCount = 0;
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path, method, body });

    if (path === '/v1/voices' && method === 'GET') {
      return new Response(
        JSON.stringify({
          data: [
            { id: 'voice_fu', name: 'Ananya', provider: 'cartesia', gender: 'female' },
            { id: 'voice_rm', name: 'Arjun', provider: 'elevenlabs', gender: 'male' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (path === '/v1/agents' && method === 'GET') {
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }
    if (path === '/v1/agents' && method === 'POST') {
      createdCount += 1;
      return new Response(
        JSON.stringify({ data: { id: createdCount === 1 ? 'agent_fu' : 'agent_rm' } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (path.startsWith('/v1/organization-phone-numbers') && method === 'GET') {
      return new Response(
        JSON.stringify({ data: { items: [{ id: 'ph_1', phone_number: '918031278415' }] } }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  };

  try {
    const result = await provisionDialnexaReceivablesAgents(
      'dn_key',
      {
        followupVoiceId: 'voice_fu',
        reminderVoiceId: 'voice_rm',
        callingNumber: '+918031278415',
        followupAgentName: 'Meera',
        reminderAgentName: 'arjun',
        followupPrompt: 'You are Sia. Say "this is Sia" about {{ $json.company }} and {{ $json.bill_no }}.',
        reminderPrompt: 'You are Sia. Remind {{ $json.party_name }} politely.',
      },
      { env: {} }
    );

    assert.equal(result.followupAgentName, 'Meera');
    assert.equal(result.reminderAgentName, 'Arjun');
    assert.deepEqual(result.agentNames, { followup: 'Meera', reminder: 'Arjun' });

    // Exact DialNexa titles are preserved so only our two receivables agents are matched.
    const creates = calls.filter((call) => call.path === '/v1/agents' && call.method === 'POST');
    assert.equal(creates.length, 2);
    const [fuCreate, rmCreate] = creates.map((call) => call.body);
    assert.equal(fuCreate.title, 'Receivables FollowUp Agent');
    assert.equal(rmCreate.title, 'Receivables Reminder Agent');
    assert.equal(fuCreate.agent_type, 'Single_Prompt_Agent');
    assert.equal('is_published' in fuCreate, false);
    assert.equal('conversation_start_type' in fuCreate, false);

    for (const body of [fuCreate]) {
      assert.equal(body.prompt_text.includes('You are Meera.'), true);
      assert.equal(body.prompt_text.includes('this is Meera'), true);
      assert.equal(body.system_prompt_text, body.prompt_text);
      assert.equal(/\bSia\b/.test(body.prompt_text), false);
      assert.ok(body.prompt_text.includes('{{ $json.company }}'));
      assert.ok(body.prompt_text.includes('{{ $json.bill_no }}'));
      assert.ok(body.welcome_message.includes('this is Meera,'));
      assert.ok(body.welcome_message.includes('{{company}}'));
    }
    assert.equal(rmCreate.prompt_text.includes('You are Arjun.'), true);
    assert.ok(rmCreate.prompt_text.includes('{{ $json.party_name }}'));
    assert.ok(rmCreate.welcome_message.includes('this is Arjun,'));

    // Version-0 update PATCH and publish PATCH both carry the identity fields.
    for (const [agentId, persona] of [['agent_fu', 'Meera'], ['agent_rm', 'Arjun']]) {
      const patches = calls.filter(
        (call) => call.method === 'PATCH' && call.path === `/v1/agents/${agentId}`
      );
      assert.equal(patches.length, 2);
      for (const patch of patches) {
        assert.equal(patch.body.version_number, 0);
        assert.ok(patch.body.prompt_text.includes(`You are ${persona}.`));
        assert.equal(patch.body.system_prompt_text, patch.body.prompt_text);
        assert.ok(patch.body.welcome_message.includes(`this is ${persona},`));
        assert.equal(/\bSia\b/.test(patch.body.prompt_text), false);
      }
      assert.equal(patches[1].body.is_published, true);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
