import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import voiceWebhookHandler from '../api/voice-webhook.js';
import {
  formatCallReport,
  parseVoiceWebhookPayload,
  processVoiceWebhook,
  verifyWebhookSignature,
} from '../server/voiceWebhook.js';
import { startFakeSupabase } from './fakeSupabase.mjs';

const WEBHOOK_SECRET = 'dialnexa-webhook-test-secret';

function sign(body, secret = WEBHOOK_SECRET) {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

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

function makeRequest(body, headers = {}) {
  return {
    method: 'POST',
    url: '/api/voice/webhook',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  };
}

test('verifyWebhookSignature accepts HMAC, shared secret and bearer fallbacks', () => {
  const body = JSON.stringify({ event_type: 'call.completed' });
  const env = { DIALNEXA_WEBHOOK_SECRET: WEBHOOK_SECRET };

  assert.deepEqual(verifyWebhookSignature(body, { 'x-nexa-signature': sign(body) }, env), {
    ok: true,
    method: 'hmac-sha256',
  });
  assert.deepEqual(
    verifyWebhookSignature(body, { 'x-dialnexa-signature': sign(body).slice(7) }, env),
    { ok: true, method: 'hmac-sha256' }
  );
  assert.deepEqual(verifyWebhookSignature(body, { 'x-webhook-secret': WEBHOOK_SECRET }, env), {
    ok: true,
    method: 'shared-secret',
  });
  assert.deepEqual(verifyWebhookSignature(body, { authorization: `Bearer ${WEBHOOK_SECRET}` }, env), {
    ok: true,
    method: 'bearer-secret',
  });

  assert.equal(verifyWebhookSignature(body, { 'x-nexa-signature': sign(body, 'wrong') }, env).status, 401);
  assert.equal(verifyWebhookSignature(body, {}, env).status, 401);
  assert.equal(verifyWebhookSignature(body, {}, {}).status, 503);
});

test('parseVoiceWebhookPayload handles nested call envelopes and flat payloads', () => {
  const nested = parseVoiceWebhookPayload({
    event_type: 'call.completed',
    call_id: 'call_1',
    payload: {
      call: {
        id: 'call_1',
        status: 'completed',
        duration: '2:15',
        recording_url: 'https://cdn.dialnexa.com/rec.mp3',
        transcript: [
          { speaker: 'agent', text: 'Hello, this is RECOVR.' },
          { speaker: 'customer', text: 'I will pay tomorrow.' },
        ],
        post_call_analysis: JSON.stringify({ sentiment: 'Positive', promised_date: '2026-12-30' }),
      },
      metadata: { entity_id: '42', customer_uid: 'tenant_1' },
    },
  });

  assert.equal(nested.callId, 'call_1');
  assert.equal(nested.status, 'completed');
  assert.equal(nested.durationSec, 135);
  assert.equal(nested.recordingUrl, 'https://cdn.dialnexa.com/rec.mp3');
  assert.equal(nested.sentiment, 'Positive');
  assert.equal(nested.promisedDate, '2026-12-30');
  assert.equal(nested.metadata.entity_id, '42');
  assert.equal(nested.transcript.length, 2);
  assert.equal(nested.transcript[1].speaker, 'Customer');
  assert.match(nested.transcriptText, /Customer: I will pay tomorrow/);
  assert.match(formatCallReport(nested), /Promised date: 2026-12-30/);
  assert.match(formatCallReport(nested), /Recording: https:\/\/cdn\.dialnexa\.com\/rec\.mp3/);

  const flat = parseVoiceWebhookPayload({
    type: 'call.ended',
    call_id: 'call_2',
    status: 'completed',
    duration_sec: 48,
    recordingUrl: 'https://cdn.dialnexa.com/flat.mp3',
    notes: 'Customer requested callback',
    metadata: { is_test_call: 'true' },
  });
  assert.equal(flat.durationSec, 48);
  assert.equal(flat.notes, 'Customer requested callback');
  assert.equal(flat.isTestCall, true);
});

test('processVoiceWebhook accepts verification challenges and ignores test calls', async () => {
  const fake = await startFakeSupabase();
  const env = { ...fake.env, DIALNEXA_WEBHOOK_SECRET: WEBHOOK_SECRET };

  try {
    const challengeBody = JSON.stringify({ event_type: 'verification', challenge: 'abc' });
    const challenge = await processVoiceWebhook(
      challengeBody,
      { 'x-nexa-signature': sign(challengeBody) },
      env
    );
    assert.equal(challenge.status, 200);
    assert.equal(challenge.body.success, true);

    const testBody = JSON.stringify({
      event_type: 'call.completed',
      call_id: 'call_test',
      status: 'completed',
      duration: 30,
      metadata: { is_test_call: true, entity_id: '42' },
    });
    const testResult = await processVoiceWebhook(
      testBody,
      { 'x-nexa-signature': sign(testBody) },
      env
    );
    assert.equal(testResult.status, 200);
    assert.equal(testResult.body.testCall, true);
    assert.equal(fake.state.insertedEvents.length, 0);
    assert.equal(fake.state.updates.length, 0);
  } finally {
    await fake.close();
  }
});

test('webhook verifies signature, deduplicates events and saves to existing call_N_* columns', async () => {
  const fake = await startFakeSupabase({
    rows: [
      {
        id: 42,
        customer_uid: 'tenant_1',
        customer_email: ' finance@example.com ',
        call_1_date: '2026-12-01',
        call_1_sent_at: '2026-12-01T10:00:00.000Z',
        call_1_status: 'no-answer',
      },
    ],
  });
  const env = { ...fake.env, DIALNEXA_WEBHOOK_SECRET: WEBHOOK_SECRET };

  try {
    const body = JSON.stringify({
      event_id: 'evt_123',
      event_type: 'call.completed',
      call_id: 'call_live_1',
      status: 'completed',
      duration: 95,
      recording_url: 'https://cdn.dialnexa.com/live.mp3',
      notes: 'Promise to pay',
      sentiment: 'Positive',
      transcript: 'Agent: Hello\nCustomer: I will pay on Friday',
      metadata: {
        entity_id: '42',
        customer_uid: 'tenant_1',
        agent_id: 'agent_1',
        phone_number_id: '+919900000000',
      },
    });
    const headers = { 'x-nexa-signature': sign(body) };

    const res = createResponseRecorder();
    await voiceWebhookHandler(makeRequest(body, headers), res, env);
    assert.equal(res.statusCode, 200);
    const payload = JSON.parse(res.body);
    assert.equal(payload.success, true);
    assert.equal(payload.metered, true);
    assert.equal(payload.entityUpdated, true);
    assert.equal(payload.slot, 2);

    assert.equal(fake.state.insertedEvents.length, 1);
    assert.equal(fake.state.insertedEvents[0].call_id, 'call_live_1');
    assert.equal(fake.state.insertedEvents[0].is_test_call, false);

    const saved = fake.state.rows.get(42);
    assert.equal(saved.call_2_date, new Date().toISOString().slice(0, 10));
    assert.equal(saved.call_2_status, 'completed');
    assert.match(saved.call_2_content, /Promise to pay/);
    assert.match(saved.call_2_content, /Customer: I will pay on Friday/);
    assert.equal(saved.call_2_recording_url, 'https://cdn.dialnexa.com/live.mp3');
    assert.equal(saved.call_2_note, 'Promise to pay');
    assert.equal(saved.call_2_sentiment, 'Positive');
    assert.ok(fake.state.updates.some((entry) => entry.patch.dialnexa_agent_id === 'agent_1'));

    const duplicateRes = createResponseRecorder();
    await voiceWebhookHandler(makeRequest(body, headers), duplicateRes, env);
    assert.equal(duplicateRes.statusCode, 200);
    assert.equal(JSON.parse(duplicateRes.body).duplicate, true);
    assert.equal(fake.state.insertedEvents.length, 1);
    assert.equal(fake.state.updates.length, 2); // 1 telemetry + 1 additive mapping
  } finally {
    await fake.close();
  }
});
