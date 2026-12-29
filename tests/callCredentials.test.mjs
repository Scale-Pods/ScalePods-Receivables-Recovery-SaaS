import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_CALL_WEBHOOK_URL,
  buildCallWebhookPayload,
  describeCallCredentials,
  normalizeCallVoice,
  parseStoredCallVoice,
  parseStoredCallVoices,
  parseStoredCallAgentNames,
  saveCallCredentials,
  serializeCallVoices,
  shouldNotifyCallWebhook,
} from '../server/callCredentials.js';
import { encryptAiKey, findCredentialRow } from '../server/aiCredentials.js';
import { startFakeSupabase } from './fakeSupabase.mjs';

const FINAL_VOICE = {
  id: 'voice_a81fccdc55954d',
  name: 'Meera',
  gender: 'female',
  provider: 'cartesia',
  accent: 'indian',
  previewUrl: '',
};

const SECOND_VOICE = {
  id: 'voice_c73ddba66116f0',
  name: 'Arjun',
  gender: 'male',
  provider: 'elevenlabs',
  accent: 'indian',
  previewUrl: 'https://example.com/arjun.mp3',
};

test('call webhook payload carries the user details, plaintext key, number, and voice', () => {
  const payload = buildCallWebhookPayload(
    {
      uid: '42',
      Email: 'owner@example.com',
      Name: 'Priya Sharma',
      companyName: 'Acme Finance',
      Phone: '+919876543210',
      tier: 'growth',
      Call_PhNo: '+919876543210,+919812345678',
      Call_AgentId: 'agent_GHGW0gfjSrKeDz',
      call_reminderprompt: 'Reminder script from Credentials',
      call_followupprompt: 'Followup script from Credentials',
    },
    { uid: '42', email: 'owner@example.com' },
    'dn_live_key_1234',
    FINAL_VOICE,
    '+919812345678'
  );

  assert.equal(payload.event, 'call_key_saved');
  assert.equal(payload.stage, 'voice_finalized');
  assert.equal(payload.channel, 'call');
  assert.equal(payload.provider, 'DialNexa');
  assert.equal(payload.uid, '42');
  assert.equal(payload.email, 'owner@example.com');
  assert.equal(payload.name, 'Priya Sharma');
  assert.equal(payload.company, 'Acme Finance');
  assert.equal(payload.phone, '+919876543210');
  assert.equal(payload.planTier, 'growth');
  assert.equal(payload.apiKey, 'dn_live_key_1234');
  assert.equal(payload.phoneNumber, '+919812345678');
  assert.equal(payload.callingNumber, '+919812345678');
  assert.deepEqual(payload.phoneNumbers, ['+919876543210']);
  assert.equal(payload.agentId, 'agent_GHGW0gfjSrKeDz');
  assert.equal(payload.reminderPrompt, 'Reminder script from Credentials');
  assert.equal(payload.followupPrompt, 'Followup script from Credentials');
  assert.equal(payload.voiceId, 'voice_a81fccdc55954d');
  assert.equal(payload.voiceName, 'Meera');
  assert.equal(payload.voiceProvider, 'cartesia');
  assert.equal(payload.voiceGender, 'female');
  assert.equal(payload.voiceAccent, 'indian');
  assert.deepEqual(payload.voice, FINAL_VOICE);
  assert.ok(payload.savedAt);
});

test('call webhook payload reads underscore prompt column names too', () => {
  const payload = buildCallWebhookPayload(
    { id: 9, call_reminder_prompt: 'Legacy reminder', call_followup_prompt: 'Legacy followup' },
    { uid: '9', email: 'a@b.com' },
    'key',
    FINAL_VOICE,
    '+91000'
  );
  assert.equal(payload.reminderPrompt, 'Legacy reminder');
  assert.equal(payload.followupPrompt, 'Legacy followup');
});

test('call webhook payload falls back to the request identity and stays flat', () => {
  const payload = buildCallWebhookPayload(
    { id: 7 },
    { uid: 'customer-7', email: 'fallback@example.com' },
    'key'
  );

  assert.equal(payload.uid, '7');
  assert.equal(payload.email, 'fallback@example.com');
  assert.equal(payload.name, '');
  assert.equal(payload.company, '');
  assert.equal(payload.apiKey, 'key');
  assert.equal(payload.phoneNumber, '');
  assert.equal(payload.callingNumber, '');
  assert.deepEqual(payload.phoneNumbers, []);
  assert.equal(payload.agentId, '');
  assert.equal(payload.voiceId, '');
  assert.equal(payload.voiceName, '');
  assert.equal(payload.voice, null);
  assert.equal(payload.user, undefined);
});

test('normalizeCallVoice keeps the persisted voice fields', () => {
  assert.deepEqual(
    normalizeCallVoice({
      id: ' voice_1 ',
      name: ' Meera ',
      gender: 'female',
      provider: 'cartesia',
      accent: 'indian',
      recording: 'https://example.com/meera.mp3',
      ignored: 'value',
    }),
    {
      id: 'voice_1',
      name: 'Meera',
      gender: 'female',
      provider: 'cartesia',
      accent: 'indian',
      previewUrl: 'https://example.com/meera.mp3',
    }
  );
});

test('normalizeCallVoice rejects incomplete voices', () => {
  assert.throws(() => normalizeCallVoice({ id: 'voice_1' }), /Select a DialNexa voice/);
  assert.throws(() => normalizeCallVoice({ name: 'Meera' }), /Select a DialNexa voice/);
  assert.throws(() => normalizeCallVoice(null), /Select a DialNexa voice/);
});

test('parseStoredCallVoice accepts JSONB objects and JSON strings', () => {
  assert.deepEqual(parseStoredCallVoice(FINAL_VOICE), FINAL_VOICE);
  assert.deepEqual(parseStoredCallVoice(JSON.stringify(FINAL_VOICE)), FINAL_VOICE);
  assert.equal(parseStoredCallVoice('not json'), null);
  assert.equal(parseStoredCallVoice(null), null);
});

test('legacy n8n webhook is opt-in only (agent provisioning is in-code)', () => {
  assert.equal(DEFAULT_CALL_WEBHOOK_URL, '');
  assert.equal(shouldNotifyCallWebhook({}), false);
  assert.equal(shouldNotifyCallWebhook({ N8N_CALL_WEBHOOK_URL: 'https://example.com/webhook' }), true);
});

test('saveCallCredentials pushes customized prompts to the existing DialNexa agents', async () => {
  const fake = await startFakeSupabase();
  const env = { ...fake.env, AI_CREDENTIALS_SECRET: 'prompt-encryption-secret' };
  const { createClient } = await import('@supabase/supabase-js');
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  await supabase.from('Credentials').insert([
    {
      uid: 'tenant_prompt_sync',
      'Email': 'prompt-sync@example.com',
      call_key: encryptAiKey('dn_tenant_key', env),
      call_voice: FINAL_VOICE,
      'Call_PhNo': '+919900000000',
      call_agent_followup: 'agent_followup',
      call_agent_reminder: 'agent_reminder',
      call_reminderprompt: 'Old reminder {{company}}',
      call_followupprompt: 'Old followup {{company}}',
    },
  ]);

  const originalFetch = globalThis.fetch;
  const patches = [];
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.dialnexa.com')) return originalFetch(url, init);
    if (init.method === 'GET') {
      return new Response(
        JSON.stringify({ data: { id: 'agent', current_version_number: '2' } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    patches.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ data: { id: 'agent' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const result = await saveCallCredentials(env, {
      uid: 'tenant_prompt_sync',
      apiKey: 'dn_tenant_key',
      voice: FINAL_VOICE,
      phoneNumber: '+919900000000',
      reminderPrompt: 'Warmer reminder for {{company}}',
      followupPrompt: 'Warmer followup for {{company}}',
    });

    assert.equal(result.agentSyncUpdated, true);
    assert.deepEqual(result.agentSyncWarnings, []);
    assert.equal(patches.length, 2);
    const byAgent = Object.fromEntries(
      patches.map((patch) => [new URL(patch.url).pathname.split('/').pop(), patch.body])
    );
    assert.equal(
      byAgent.agent_followup.system_prompt_text,
      'Warmer followup for {{company}}'
    );
    assert.equal(byAgent.agent_followup.prompt_text, 'Warmer followup for {{company}}');
    assert.equal(
      byAgent.agent_reminder.system_prompt_text,
      'Warmer reminder for {{company}}'
    );
    assert.equal(byAgent.agent_reminder.prompt_text, 'Warmer reminder for {{company}}');
    assert.equal(byAgent.agent_followup.voice_id, FINAL_VOICE.id);
    assert.equal(byAgent.agent_reminder.voice_id, FINAL_VOICE.id);
  } finally {
    globalThis.fetch = originalFetch;
    await fake.close();
  }
});

test('serializeCallVoices and parseStoredCallVoices round-trip per-agent voices in call_voice JSONB', () => {
  const serialized = serializeCallVoices({ followup: SECOND_VOICE, reminder: FINAL_VOICE });
  assert.equal(serialized.id, SECOND_VOICE.id);
  assert.equal(serialized.name, SECOND_VOICE.name);

  assert.deepEqual(parseStoredCallVoices(serialized), {
    followup: SECOND_VOICE,
    reminder: FINAL_VOICE,
  });
  assert.deepEqual(parseStoredCallVoices(JSON.stringify(serialized)), {
    followup: SECOND_VOICE,
    reminder: FINAL_VOICE,
  });

  // Legacy rows that stored only a single voice hydrate both agents.
  assert.deepEqual(parseStoredCallVoices(FINAL_VOICE), {
    followup: FINAL_VOICE,
    reminder: FINAL_VOICE,
  });

  // An explicit null for one agent is not masked by the top-level fallback fields.
  assert.deepEqual(parseStoredCallVoices({ ...FINAL_VOICE, followup: FINAL_VOICE, reminder: null }), {
    followup: FINAL_VOICE,
    reminder: null,
  });

  assert.deepEqual(parseStoredCallVoices('not json'), { followup: null, reminder: null });
  assert.deepEqual(parseStoredCallVoices(null), { followup: null, reminder: null });
  assert.equal(serializeCallVoices({}), null);
});

test('saveCallCredentials persists and syncs distinct per-agent voices, and describeCallCredentials returns them', async () => {
  const fake = await startFakeSupabase();
  const env = { ...fake.env, AI_CREDENTIALS_SECRET: 'per-agent-voice-secret' };
  const { createClient } = await import('@supabase/supabase-js');
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  await supabase.from('Credentials').insert([
    {
      id: 901,
      uid: 'tenant_agent_voices',
      Email: 'agent-voices@example.com',
      call_key: encryptAiKey('dn_tenant_key', env),
      call_voice: FINAL_VOICE,
      'Call_PhNo': '+919900000000',
      call_agent_followup: 'agent_followup',
      call_agent_reminder: 'agent_reminder',
    },
  ]);

  const originalFetch = globalThis.fetch;
  const patches = [];
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.dialnexa.com')) return originalFetch(url, init);
    if (init.method === 'GET') {
      return new Response(
        JSON.stringify({ data: { id: 'agent', current_version_number: '3' } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    patches.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ data: { id: 'agent' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const result = await saveCallCredentials(env, {
      uid: 'tenant_agent_voices',
      phoneNumber: '+919900000000',
      followupVoice: SECOND_VOICE,
      reminderVoice: FINAL_VOICE,
    });

    assert.equal(result.followupVoice.id, SECOND_VOICE.id);
    assert.equal(result.reminderVoice.id, FINAL_VOICE.id);
    assert.deepEqual(result.agentSyncWarnings, []);

    const byAgent = Object.fromEntries(
      patches.map((patch) => [new URL(patch.url).pathname.split('/').pop(), patch.body])
    );
    assert.equal(byAgent.agent_followup.voice_id, SECOND_VOICE.id);
    assert.equal(byAgent.agent_reminder.voice_id, FINAL_VOICE.id);

    const savedRow = await findCredentialRow(supabase, { uid: 'tenant_agent_voices' });
    assert.deepEqual(parseStoredCallVoices(savedRow.call_voice), {
      followup: SECOND_VOICE,
      reminder: FINAL_VOICE,
    });
    // Plaintext keys are never persisted.
    assert.notEqual(savedRow.call_key, 'dn_tenant_key');

    const described = await describeCallCredentials(env, { uid: 'tenant_agent_voices' });
    assert.equal(described.configured, true);
    assert.equal(described.followupVoice.id, SECOND_VOICE.id);
    assert.equal(described.reminderVoice.id, FINAL_VOICE.id);

    // Saving with legacy single `voice` updates both agents together.
    patches.length = 0;
    await saveCallCredentials(env, {
      uid: 'tenant_agent_voices',
      phoneNumber: '+919900000000',
      voice: SECOND_VOICE,
    });
    assert.equal(patches.length, 2);
    for (const patch of patches) {
      assert.equal(patch.body.voice_id, SECOND_VOICE.id);
    }
  } finally {
    globalThis.fetch = originalFetch;
    await fake.close();
  }
});

test('parseStoredCallAgentNames and serializeCallVoices store agentNames inside call_voice JSONB', () => {
  assert.deepEqual(parseStoredCallAgentNames(null), { followup: '', reminder: '' });
  assert.deepEqual(parseStoredCallAgentNames('bad json'), { followup: '', reminder: '' });

  const serialized = serializeCallVoices({
    followup: SECOND_VOICE,
    reminder: FINAL_VOICE,
    agentNames: { followup: 'arjun', reminder: 'meera' },
  });
  assert.deepEqual(serialized.agentNames, { followup: 'Arjun', reminder: 'Meera' });
  assert.deepEqual(parseStoredCallAgentNames(serialized), {
    followup: 'Arjun',
    reminder: 'Meera',
  });
  assert.deepEqual(parseStoredCallAgentNames(JSON.stringify(serialized)), {
    followup: 'Arjun',
    reminder: 'Meera',
  });
  // Omitting names keeps the payload backward compatible (no agentNames key).
  assert.equal('agentNames' in serializeCallVoices({ followup: SECOND_VOICE }), false);
});

test('saveCallCredentials rewrites prompts and greetings with per-agent names and syncs existing agents', async () => {
  const fake = await startFakeSupabase();
  const env = { ...fake.env, AI_CREDENTIALS_SECRET: 'agent-name-secret' };
  const { createClient } = await import('@supabase/supabase-js');
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  await supabase.from('Credentials').insert([
    {
      id: 902,
      uid: 'tenant_agent_names',
      Email: 'agent-names@example.com',
      call_key: encryptAiKey('dn_tenant_key', env),
      call_voice: serializeCallVoices({
        followup: SECOND_VOICE,
        reminder: FINAL_VOICE,
        agentNames: { followup: 'Sia', reminder: 'Sia' },
      }),
      'Call_PhNo': '+919900000000',
      call_agent_followup: 'agent_followup',
      call_agent_reminder: 'agent_reminder',
      call_followupprompt:
        'You are Sia. Start with "Hello, this is Sia from {{ $json.company }}."',
      call_reminderprompt:
        'You are Sia. Say "I\'m Sia" to {{ $json.party_name }}.',
    },
  ]);

  const originalFetch = globalThis.fetch;
  const patches = [];
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.dialnexa.com')) return originalFetch(url, init);
    if (init.method === 'GET') {
      return new Response(
        JSON.stringify({ data: { id: 'agent', current_version_number: '2' } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    patches.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ data: { id: 'agent' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const result = await saveCallCredentials(env, {
      uid: 'tenant_agent_names',
      phoneNumber: '+919900000000',
      followupAgentName: 'rohan',
      reminderAgentName: 'priya',
    });

    assert.equal(result.followupAgentName, 'Rohan');
    assert.equal(result.reminderAgentName, 'Priya');
    assert.deepEqual(result.agentNames, { followup: 'Rohan', reminder: 'Priya' });
    assert.equal(result.agentSyncUpdated, true);
    assert.deepEqual(result.agentSyncWarnings, []);

    // Prompts are persisted with the new identity and variables untouched.
    assert.ok(result.followupPrompt.includes('You are Rohan.'));
    assert.ok(result.followupPrompt.includes('this is Rohan from {{ $json.company }}'));
    assert.equal(/\bSia\b/.test(result.followupPrompt), false);
    assert.ok(result.reminderPrompt.includes("I'm Priya"));
    assert.ok(result.reminderPrompt.includes('{{ $json.party_name }}'));

    assert.equal(patches.length, 2);
    const byAgent = Object.fromEntries(
      patches.map((patch) => [new URL(patch.url).pathname.split('/').pop(), patch.body])
    );
    assert.equal(byAgent.agent_followup.prompt_text, result.followupPrompt);
    assert.equal(byAgent.agent_followup.system_prompt_text, result.followupPrompt);
    assert.ok(byAgent.agent_followup.welcome_message.includes('this is Rohan,'));
    assert.ok(byAgent.agent_followup.welcome_message.includes('{{company}}'));
    assert.equal(byAgent.agent_reminder.prompt_text, result.reminderPrompt);
    assert.ok(byAgent.agent_reminder.welcome_message.includes('this is Priya,'));

    const savedRow = await findCredentialRow(supabase, { uid: 'tenant_agent_names' });
    assert.deepEqual(parseStoredCallAgentNames(savedRow.call_voice), {
      followup: 'Rohan',
      reminder: 'Priya',
    });
    assert.deepEqual(parseStoredCallVoices(savedRow.call_voice), {
      followup: SECOND_VOICE,
      reminder: FINAL_VOICE,
    });

    const described = await describeCallCredentials(env, { uid: 'tenant_agent_names' });
    assert.equal(described.followupAgentName, 'Rohan');
    assert.equal(described.reminderAgentName, 'Priya');
    assert.deepEqual(described.agentNames, { followup: 'Rohan', reminder: 'Priya' });

    // Legacy callers that omit names keep the stored persona names unchanged.
    const repeat = await saveCallCredentials(env, {
      uid: 'tenant_agent_names',
      phoneNumber: '+919900000000',
      followupPrompt: 'Hi, this is Rohan calling about {{ $json.bill_no }}.',
    });
    assert.equal(repeat.followupAgentName, 'Rohan');
    assert.equal(repeat.reminderAgentName, 'Priya');
  } finally {
    globalThis.fetch = originalFetch;
    await fake.close();
  }
});
