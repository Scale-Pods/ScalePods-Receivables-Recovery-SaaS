import test from 'node:test';
import assert from 'node:assert/strict';

import {
  decryptAiKey,
  encryptAiKey,
  isEncryptedAiKey,
  maskAiKey,
} from '../server/aiCredentials.js';
import {
  DEFAULT_MODELS,
  inferProviderFromModel,
  normalizeProvider,
  toNeutralBlocks,
} from '../server/aiProvider.js';

const env = { AI_CREDENTIALS_SECRET: 'test-secret-for-unit-tests' };

test('encrypts keys with AES-GCM and decrypts them back', () => {
  const plain = 'sk-ant-api03-example-key-1234';
  const encrypted = encryptAiKey(plain, env);

  assert.ok(isEncryptedAiKey(encrypted));
  assert.match(encrypted, /^enc:v1:/);
  assert.ok(!encrypted.includes(plain));
  assert.equal(decryptAiKey(encrypted, env), plain);
});

test('empty values stay empty and legacy plaintext still reads', () => {
  assert.equal(encryptAiKey('', env), '');
  assert.equal(decryptAiKey('', env), '');
  assert.equal(decryptAiKey('sk-legacy-plain-key', env), 'sk-legacy-plain-key');
});

test('a different encryption secret cannot read stored keys', () => {
  const encrypted = encryptAiKey('sk-live-key', env);
  assert.throws(
    () => decryptAiKey(encrypted, { AI_CREDENTIALS_SECRET: 'another-secret' }),
    /could not be decrypted/i
  );
});

test('masks all but the last four characters', () => {
  assert.equal(maskAiKey('sk-1234567890abcd'), '••••abcd');
  assert.equal(maskAiKey(''), '');
});

test('provider inference handles OpenAI, Anthropic and Gemini models', () => {
  assert.equal(inferProviderFromModel('gpt-4o-mini'), 'openai');
  assert.equal(inferProviderFromModel('o4-mini'), 'openai');
  assert.equal(inferProviderFromModel('claude-sonnet-4'), 'anthropic');
  assert.equal(inferProviderFromModel('gemini-2.5-pro'), 'google');
  assert.equal(normalizeProvider('Google Gemini'), 'google');
  assert.equal(normalizeProvider('OpenAI'), 'openai');
  assert.equal(normalizeProvider('', 'claude-3-5-haiku-latest'), 'anthropic');
  assert.equal(DEFAULT_MODELS.openai, 'gpt-4o-mini');
});

test('normalizes prepared blocks into provider-neutral blocks', () => {
  const blocks = toNeutralBlocks([
    { type: 'text', text: 'Invoice 1' },
    { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'AAAA' } },
    { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'BBBB' } },
  ]);

  assert.deepEqual(blocks, [
    { type: 'text', text: 'Invoice 1' },
    { type: 'image', mediaType: 'image/webp', data: 'AAAA' },
    { type: 'document', mediaType: 'application/pdf', data: 'BBBB' },
  ]);
});
