import test from 'node:test';
import assert from 'node:assert/strict';

import { encryptAiKey } from '../server/aiCredentials.js';
import { customizeCallPrompt } from '../server/callPrompts.js';
import { startFakeSupabase } from './fakeSupabase.mjs';

const BASE_SCRIPT =
  'Hello {{company}} regarding invoice {{invoice_number}} for {{amount}} due on {{due_date}}. Please contact {{party_name}}.';

async function setupAiCredentials() {
  const fake = await startFakeSupabase();
  const env = { ...fake.env, AI_CREDENTIALS_SECRET: 'prompt-encryption-secret' };
  const { createClient } = await import('@supabase/supabase-js');
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  await supabase.from('Credentials').insert([
    {
      uid: 'tenant_prompt',
      'Email': 'prompt@example.com',
      ai_model: 'gpt-4o-mini',
      ai_key: encryptAiKey('sk-openai-test-key', env),
    },
  ]);
  return { fake, env };
}

function stubOpenAi(replies) {
  const originalFetch = globalThis.fetch;
  const prompts = [];
  let index = 0;
  globalThis.fetch = async (url, init) => {
    if (url !== 'https://api.openai.com/v1/chat/completions') return originalFetch(url, init);
    const body = JSON.parse(init.body);
    prompts.push(JSON.stringify(body.messages[0].content));
    const content = replies[index] ?? replies[replies.length - 1];
    index += 1;
    return new Response(
      JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };
  return {
    prompts,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

test('customizeCallPrompt instructs the AI to keep every variable unchanged', async () => {
  const { fake, env } = await setupAiCredentials();
  const revised =
    'Warm, friendly notice from {{company}} about invoice {{invoice_number}} for {{amount}} due on {{due_date}}. May we speak with {{party_name}}?';
  const stub = stubOpenAi([revised]);

  try {
    const result = await customizeCallPrompt(env, {
      uid: 'tenant_prompt',
      which: 'reminder',
      currentPrompt: BASE_SCRIPT,
      instruction: 'Make the tone warmer and more polite',
    });
    assert.equal(result, revised);
    assert.equal(stub.prompts.length, 1);
    assert.match(
      stub.prompts[0],
      /Do not remove, rename, translate, reformat, or change any \{\{\.\.\.\}\} variable/i
    );
    for (const token of [
      '{{company}}',
      '{{invoice_number}}',
      '{{amount}}',
      '{{due_date}}',
      '{{party_name}}',
    ]) {
      assert.ok(stub.prompts[0].includes(token));
    }
  } finally {
    stub.restore();
    await fake.close();
  }
});

test('customizeCallPrompt repairs a draft that removed or changed variables', async () => {
  const { fake, env } = await setupAiCredentials();
  const broken = 'Warm, friendly notice about invoice #123. May we speak with Accounts Payable?';
  const repaired =
    'Warm, friendly notice from {{company}} about invoice {{invoice_number}} for {{amount}} due on {{due_date}}. May we speak with {{party_name}}?';
  const stub = stubOpenAi([broken, repaired]);

  try {
    const result = await customizeCallPrompt(env, {
      uid: 'tenant_prompt',
      which: 'followup',
      currentPrompt: BASE_SCRIPT,
      instruction: 'Sound friendlier',
    });
    assert.equal(result, repaired);
    assert.equal(stub.prompts.length, 2);
    assert.match(stub.prompts[1], /Restore every original \{\{\.\.\.\}\} variable exactly/i);
  } finally {
    stub.restore();
    await fake.close();
  }
});

test('customizeCallPrompt rejects output that still changes variables after repair', async () => {
  const { fake, env } = await setupAiCredentials();
  const broken = 'Hello from {{company}} about invoice {{invoice_number}}.';
  const stub = stubOpenAi([broken]);

  try {
    await assert.rejects(
      customizeCallPrompt(env, {
        uid: 'tenant_prompt',
        which: 'reminder',
        currentPrompt: BASE_SCRIPT,
        instruction: 'Shorten it',
      }),
      /changed template variables/i
    );
    assert.equal(stub.prompts.length, 2);
  } finally {
    stub.restore();
    await fake.close();
  }
});

test('customizeCallPrompt enforces agentName identity on AI output without touching {{...}} variables', async () => {
  const { fake, env } = await setupAiCredentials();
  const baseWithSia =
    'You are Sia. Say "Hello, this is Sia from {{company}} about {{invoice_number}} for {{amount}} due on {{due_date}}. Can I speak with {{party_name}}?"';
  const aiDraft =
    'You are Sia. Warmly say "Hi, this is Sia from {{company}} regarding invoice {{invoice_number}} of {{amount}} due {{due_date}} — may I speak with {{party_name}}?"';
  const stub = stubOpenAi([aiDraft]);

  try {
    const result = await customizeCallPrompt(env, {
      uid: 'tenant_prompt',
      which: 'followup',
      currentPrompt: baseWithSia,
      instruction: 'Make the greeting warmer',
      agentName: 'Ananya',
    });

    assert.equal(result.includes('You are Ananya.'), true);
    assert.equal(result.includes('this is Ananya from {{company}}'), true);
    assert.equal(/\bSia\b/.test(result), false);
    for (const token of [
      '{{company}}',
      '{{invoice_number}}',
      '{{amount}}',
      '{{due_date}}',
      '{{party_name}}',
    ]) {
      assert.ok(result.includes(token), `missing ${token}`);
    }
    assert.equal(stub.prompts.length, 1);
    assert.match(stub.prompts[0], /persona name is .*Ananya/);
  } finally {
    stub.restore();
    await fake.close();
  }
});
