import test from 'node:test';
import assert from 'node:assert/strict';

import {
  decryptAiKey,
  decryptAiKeyDetailed,
  encryptAiKey,
  getDecryptionSecrets,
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

test('new keys are encrypted with the AI secret, not unrelated feature secrets', () => {
  const mixedEnv = {
    AI_CREDENTIALS_SECRET: 'ai-secret',
    PASSWORD_RESET_SECRET: 'password-reset-secret',
    DRAFT_SIGNING_SECRET: 'draft-signing-secret',
  };
  const encrypted = encryptAiKey('sk-ai-key', mixedEnv);

  // Even if PASSWORD_RESET_SECRET is rotated away, the AI key must still read.
  assert.equal(decryptAiKey(encrypted, { AI_CREDENTIALS_SECRET: 'ai-secret' }), 'sk-ai-key');
  // The unrelated secrets must not have been used for this value.
  assert.throws(
    () => decryptAiKey(encrypted, { PASSWORD_RESET_SECRET: 'password-reset-secret' }),
    /could not be decrypted/i
  );
});

test('reads keys encrypted with a legacy fallback secret after the secret changes', () => {
  // Older deployments could fall back to PASSWORD_RESET_SECRET when
  // AI_CREDENTIALS_SECRET was not configured yet. The ciphertext is byte-for-byte
  // the same regardless of which env var supplied the secret.
  const encrypted = encryptAiKey('sk-legacy-key', { AI_CREDENTIALS_SECRET: 'old-reset-secret' });
  assert.doesNotThrow(() => decryptAiKey(encrypted, { PASSWORD_RESET_SECRET: 'old-reset-secret' }));

  const currentEnv = {
    AI_CREDENTIALS_SECRET: 'new-ai-secret',
    PASSWORD_RESET_SECRET: 'old-reset-secret',
  };
  const result = decryptAiKeyDetailed(encrypted, currentEnv);
  assert.equal(result.value, 'sk-legacy-key');
  assert.equal(result.rotated, true);
  assert.equal(decryptAiKey(encrypted, currentEnv), 'sk-legacy-key');
});

test('AI_CREDENTIALS_SECRET_PREVIOUS recovers keys after a deliberate rotation', () => {
  const encrypted = encryptAiKey('sk-rotated-key', { AI_CREDENTIALS_SECRET: 'old-ai-secret' });
  const currentEnv = {
    AI_CREDENTIALS_SECRET: 'new-ai-secret',
    AI_CREDENTIALS_SECRET_PREVIOUS: 'an-even-older-secret, old-ai-secret',
  };

  const result = decryptAiKeyDetailed(encrypted, currentEnv);
  assert.equal(result.value, 'sk-rotated-key');
  assert.equal(result.rotated, true);
});

test('the decryption keyring is ordered and deduplicated', () => {
  const secrets = getDecryptionSecrets({
    AI_CREDENTIALS_SECRET: 'primary',
    AI_CREDENTIALS_SECRET_PREVIOUS: 'old-one, old-two',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role',
    PASSWORD_RESET_SECRET: 'primary',
  });

  assert.deepEqual(secrets.slice(0, 4), [
    'primary',
    'old-one',
    'old-two',
    'service-role',
  ]);
  assert.equal(new Set(secrets).size, secrets.length);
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
