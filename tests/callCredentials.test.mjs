import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_CALL_WEBHOOK_URL,
  buildCallWebhookPayload,
  normalizeCallVoice,
  parseStoredCallVoice,
  saveCallCredentials,
  shouldNotifyCallWebhook,
} from '../server/callCredentials.js';
import { encryptAiKey } from '../server/aiCredentials.js';
import { startFakeSupabase } from './fakeSupabase.mjs';

const FINAL_VOICE = {
  id: 'voice_a81fccdc55954d',
  name: 'Meera',
  gender: 'female',
  provider: 'cartesia',
  accent: 'indian',
  previewUrl: '',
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
  } finally {
    globalThis.fetch = originalFetch;
    await fake.close();
  }
});
