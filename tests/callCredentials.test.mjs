import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_CALL_WEBHOOK_URL,
  buildCallWebhookPayload,
  normalizeCallVoice,
  parseStoredCallVoice,
  shouldNotifyCallWebhook,
} from '../server/callCredentials.js';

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

test('the default webhook is the configured n8n endpoint', () => {
  assert.equal(
    DEFAULT_CALL_WEBHOOK_URL,
    'https://n8n.srv1711190.hstgr.cloud/webhook/3a576a52-34b9-424a-b768-42dac0b14b2a'
  );
});

test('the n8n webhook runs on finalize so configs are always passed through', () => {
  assert.equal(
    shouldNotifyCallWebhook({ hasStoredKey: false, hasStoredVoice: false }),
    true
  );
  assert.equal(
    shouldNotifyCallWebhook({ hasStoredKey: true, hasStoredVoice: false }),
    true
  );
  assert.equal(
    shouldNotifyCallWebhook({ hasStoredKey: false, hasStoredVoice: true }),
    true
  );
  assert.equal(
    shouldNotifyCallWebhook({ hasStoredKey: true, hasStoredVoice: true, keyChanged: true }),
    true
  );
  assert.equal(
    shouldNotifyCallWebhook({ hasStoredKey: true, hasStoredVoice: true }),
    true
  );
});
