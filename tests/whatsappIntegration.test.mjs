import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import whatsappConfigHandler from '../api/whatsapp-config.js';
import whatsappWebhookHandler from '../api/whatsapp-webhook.js';
import {
  getWhatsAppPublicConfig,
  parseInboundWhatsAppMessage,
  verifyWhatsAppWebhookChallenge,
  verifyWhatsAppWebhookSignature,
} from '../server/whatsappIntegration.js';

const META_APP_SECRET = 'test-meta-app-secret';
const WHATSAPP_VERIFY_TOKEN = 'test-verify-token';

function sign(body, secret = META_APP_SECRET) {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

function createResponseRecorder() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
    end(payload) { this.body = payload || ''; },
  };
}

test('getWhatsAppPublicConfig exposes only public app settings', () => {
  const env = {
    NEXT_PUBLIC_META_APP_ID: '1655671976208814',
    NEXT_PUBLIC_META_CONFIG_ID: '1759209612440041',
    META_APP_SECRET,
    META_GRAPH_VERSION: 'v27.0',
  };
  const config = getWhatsAppPublicConfig(env);
  assert.equal(config.app_id, '1655671976208814');
  assert.equal(config.config_id, '1759209612440041');
  assert.equal(config.graph_version, 'v27.0');
  assert.equal(config.is_configured, true);
  assert.deepEqual(config.missing, []);
  assert.equal(config.access_token, undefined);
  assert.equal(config.app_secret, undefined);

  const incomplete = getWhatsAppPublicConfig({ META_APP_ID: '1655671976208814' });
  assert.equal(incomplete.is_configured, false);
  assert.ok(incomplete.missing.includes('NEXT_PUBLIC_META_CONFIG_ID'));
  assert.ok(incomplete.missing.includes('META_APP_SECRET'));
});

test('GET /api/whatsapp-config returns public config', async () => {
  const res = createResponseRecorder();
  await whatsappConfigHandler(
    { method: 'GET', url: '/api/whatsapp-config' },
    res,
    {
      NEXT_PUBLIC_META_APP_ID: '1655671976208814',
      NEXT_PUBLIC_META_CONFIG_ID: '1759209612440041',
      META_APP_SECRET,
    }
  );
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.success, true);
  assert.equal(body.is_configured, true);
  assert.equal(body.config_id, '1759209612440041');
});

test('verifyWhatsAppWebhookSignature validates X-Hub-Signature-256 with timingSafeEqual', () => {
  const raw = JSON.stringify({ object: 'whatsapp_business_account' });
  const env = { META_APP_SECRET };
  assert.deepEqual(verifyWhatsAppWebhookSignature(raw, { 'x-hub-signature-256': sign(raw) }, env), { ok: true });
  assert.equal(verifyWhatsAppWebhookSignature(raw, { 'x-hub-signature-256': sign(raw, 'wrong') }, env).status, 401);
  assert.equal(verifyWhatsAppWebhookSignature(raw, {}, env).status, 401);
  assert.equal(verifyWhatsAppWebhookSignature(raw, { 'x-hub-signature-256': sign(raw) }, {}).status, 503);
});

test('verifyWhatsAppWebhookChallenge requires mode + verify token', () => {
  const env = { WHATSAPP_VERIFY_TOKEN };
  assert.deepEqual(
    verifyWhatsAppWebhookChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': WHATSAPP_VERIFY_TOKEN, 'hub.challenge': '12345' }, env),
    { ok: true, status: 200, body: '12345' }
  );
  assert.equal(
    verifyWhatsAppWebhookChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'bad', 'hub.challenge': '12345' }, env).status,
    403
  );
});

test('GET /api/whatsapp-webhook returns hub.challenge as text/plain', async () => {
  const res = createResponseRecorder();
  await whatsappWebhookHandler(
    { method: 'GET', url: '/api/whatsapp-webhook?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=challenge-42' },
    res,
    { WHATSAPP_VERIFY_TOKEN, META_APP_SECRET }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, 'challenge-42');
  assert.match(res.headers['content-type'], /text\/plain/);
});

test('POST /api/whatsapp-webhook rejects invalid signatures with 401', async () => {
  const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
  const res = createResponseRecorder();
  await whatsappWebhookHandler(
    { method: 'POST', url: '/api/whatsapp-webhook', headers: { 'x-hub-signature-256': sign(raw, 'bad') }, body: raw },
    res,
    { META_APP_SECRET, WHATSAPP_VERIFY_TOKEN }
  );
  assert.equal(res.statusCode, 401);
});

test('parseInboundWhatsAppMessage extracts text, interactive replies and opt-outs', () => {
  const text = parseInboundWhatsAppMessage({
    id: 'wamid.1',
    from: '919876543210',
    timestamp: '1700000000',
    type: 'text',
    text: { body: 'Payment sent today' },
  });
  assert.equal(text.text, 'Payment sent today');
  assert.equal(text.from, '919876543210');
  assert.equal(text.is_opt_out, false);

  const reply = parseInboundWhatsAppMessage({
    id: 'wamid.2',
    from: '919876543210',
    type: 'interactive',
    context: { id: 'wamid.1' },
    interactive: { button_reply: { id: 'btn-1', title: 'STOP' } },
  });
  assert.equal(reply.text, 'STOP');
  assert.equal(reply.reply_to_wamid, 'wamid.1');
  assert.equal(reply.is_opt_out, true);
});
