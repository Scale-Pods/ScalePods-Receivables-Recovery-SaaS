import test from 'node:test';
import assert from 'node:assert/strict';

import dialnexaAgentsHandler from '../api/dialnexa-agents.js';
import {
  DIALNEXA_AGENTS_PATH,
  fetchDialnexaAgent,
  fetchDialnexaAgents,
  normalizeDialnexaAgent,
  normalizeDialnexaAgentList,
  updateDialnexaAgent,
} from '../server/dialnexaAgents.js';

test('normalizeDialnexaAgent keeps the list fields and the full record', () => {
  const agent = normalizeDialnexaAgent({
    id: ' agent_1 ',
    name: ' Collections Agent ',
    description: 'Calls overdue customers',
    pipeline: 'cascaded',
    status: 'published',
    voice_name: 'Meera',
    language: 'en-IN',
    updated_at: '2026-01-02T03:04:05Z',
    temperature: 0.4,
  });

  assert.equal(agent.id, 'agent_1');
  assert.equal(agent.name, 'Collections Agent');
  assert.equal(agent.description, 'Calls overdue customers');
  assert.equal(agent.pipeline, 'cascaded');
  assert.equal(agent.status, 'published');
  assert.equal(agent.voice, 'Meera');
  assert.equal(agent.language, 'en-IN');
  assert.equal(agent.updatedAt, '2026-01-02T03:04:05Z');
  assert.equal(agent.raw.temperature, 0.4);

  assert.equal(normalizeDialnexaAgent({ name: 'No id' }), null);
  assert.equal(normalizeDialnexaAgent(null), null);
});

test('normalizeDialnexaAgent lifts the current version fields to the top level', () => {
  const version = {
    version_number: '1',
    title: 'Receivables Payment Collection Agent',
    description: null,
    is_published: false,
    system_prompt_text: 'You are a polite and professional receivables collection agent.',
    welcome_message: '{{opener}}',
    speech_to_speech_english_accent: 'indian',
    language: { name: 'English', code: 'en' },
    voice: {
      id: 'voice_ash',
      name: 'Ash',
      provider: 'openai',
      gender: 'male',
      accent: 'american',
      recording: 'https://example.com/ash.mp3',
    },
    llm: { name: 'GPT-4o Mini', provider: 'openai' },
  };

  const agent = normalizeDialnexaAgent({
    id: 'agent_GHGW0gfjSrKeDz',
    current_version_number: '1',
    agent_type: 'Single_Prompt_Agent',
    pipeline_type: 'Cascaded',
    versions: [
      { version_number: '0', title: 'Old title', is_published: true },
      version,
    ],
    current_version: version,
  });

  assert.equal(agent.name, 'Receivables Payment Collection Agent');
  assert.equal(agent.voice, 'Ash');
  assert.equal(agent.voiceId, 'voice_ash');
  assert.equal(agent.voiceProvider, 'openai');
  assert.equal(agent.voiceGender, 'male');
  assert.equal(agent.voiceAccent, 'american');
  assert.equal(agent.voicePreviewUrl, 'https://example.com/ash.mp3');
  assert.equal(agent.language, 'English');
  assert.equal(agent.languageCode, 'en');
  assert.equal(agent.llm, 'GPT-4o Mini');
  assert.equal(agent.llmProvider, 'openai');
  assert.equal(agent.pipeline, 'Cascaded');
  assert.equal(agent.agentType, 'Single_Prompt_Agent');
  assert.equal(agent.versionNumber, '1');
  assert.equal(agent.published, true);
  assert.equal(agent.status, 'published');
  assert.equal(agent.systemPrompt, 'You are a polite and professional receivables collection agent.');
  assert.equal(agent.welcomeMessage, '{{opener}}');
  assert.equal(agent.raw.id, 'agent_GHGW0gfjSrKeDz');
});

test('normalizeDialnexaAgent falls back to current_version then the newest version', () => {
  const fromCurrent = normalizeDialnexaAgent({
    id: 'agent_current',
    current_version: {
      version_number: '2',
      title: 'Current Agent',
      is_published: true,
      voice: { name: 'Alloy' },
    },
  });
  assert.equal(fromCurrent.name, 'Current Agent');
  assert.equal(fromCurrent.voice, 'Alloy');
  assert.equal(fromCurrent.status, 'published');
  assert.equal(fromCurrent.versionNumber, '2');

  const fromNewest = normalizeDialnexaAgent({
    id: 'agent_newest',
    versions: [
      { version_number: '1', title: 'First' },
      { version_number: '3', title: 'Newest', voice: { name: 'Ballad' } },
    ],
  });
  assert.equal(fromNewest.name, 'Newest');
  assert.equal(fromNewest.voice, 'Ballad');
  assert.equal(fromNewest.versionNumber, '3');
});

test('normalizeDialnexaAgent treats agents with a published version as live', () => {
  const live = normalizeDialnexaAgent({
    id: 'agent_live',
    current_version_number: '2',
    current_version: { version_number: '2', title: 'Edited Agent', is_published: false },
    versions: [
      { version_number: '2', title: 'Edited Agent', is_published: false },
      { version_number: '1', title: 'Live Agent', is_published: true },
    ],
  });
  assert.equal(live.published, true);
  assert.equal(live.status, 'published');

  const draft = normalizeDialnexaAgent({
    id: 'agent_draft',
    current_version_number: '1',
    current_version: { version_number: '1', title: 'Draft Agent', is_published: false },
    versions: [{ version_number: '1', title: 'Draft Agent', is_published: false }],
  });
  assert.equal(draft.published, false);
  assert.equal(draft.status, 'draft');
});

test('normalizeDialnexaAgent unwraps detail envelopes and falls back to the id for the name', () => {
  const agent = normalizeDialnexaAgent({ data: { id: 'agent_2', mode: 's2s' } });
  assert.equal(agent.id, 'agent_2');
  assert.equal(agent.name, 'agent_2');
  assert.equal(agent.pipeline, 's2s');
});

test('normalizeDialnexaAgentList accepts arrays and common envelopes without duplicates', () => {
  const rows = [
    { id: 'agent_1', name: 'Meera' },
    { id: '', name: 'Broken' },
    { id: 'agent_1', name: 'Meera duplicate' },
    { id: 'agent_2', name: 'Ajay' },
  ];

  for (const payload of [
    rows,
    { agents: rows },
    { data: rows },
    { data: { agents: rows } },
    { items: rows },
    { results: rows },
  ]) {
    assert.deepEqual(
      normalizeDialnexaAgentList(payload).map((agent) => agent.id),
      ['agent_1', 'agent_2']
    );
  }

  assert.deepEqual(normalizeDialnexaAgentList(null), []);
  assert.deepEqual(normalizeDialnexaAgentList({ data: 'nope' }), []);
  assert.deepEqual(normalizeDialnexaAgentList({ data: { id: 'agent_1' } }), []);
});

test('fetchDialnexaAgents requests /v1/agents with the bearer key', async () => {
  const originalFetch = globalThis.fetch;
  let captured;

  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(JSON.stringify([{ id: 'agent_1', name: 'Meera' }]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const result = await fetchDialnexaAgents('  dn_test_key  ', { env: {} });
    assert.equal(captured.url, `https://api.dialnexa.com${DIALNEXA_AGENTS_PATH}`);
    assert.equal(captured.init.headers.Authorization, 'Bearer dn_test_key');
    assert.equal(captured.init.method, 'GET');
    assert.equal(result.count, 1);
    assert.equal(result.agents[0].name, 'Meera');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchDialnexaAgent requests /v1/agents/{id} and unwraps the detail envelope', async () => {
  const originalFetch = globalThis.fetch;
  let captured;

  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(
      JSON.stringify({ data: { id: 'agent 1/2', name: 'Meera', prompt: 'Hello' } }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  try {
    const result = await fetchDialnexaAgent('dn_test_key', 'agent 1/2', { env: {} });
    assert.equal(captured.url, `https://api.dialnexa.com${DIALNEXA_AGENTS_PATH}/agent%201%2F2`);
    assert.equal(result.agent.name, 'Meera');
    assert.equal(result.agent.raw.prompt, 'Hello');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchDialnexaAgent requires a key and an id', async () => {
  await assert.rejects(
    fetchDialnexaAgent('', 'agent_1', { env: {} }),
    (error) => error.status === 400 && /Enter the DialNexa API key/i.test(error.message)
  );
  await assert.rejects(
    fetchDialnexaAgent('dn_test_key', '', { env: {} }),
    (error) => error.status === 400 && /Choose an agent/i.test(error.message)
  );
});

test('fetchDialnexaAgents surfaces rejected keys', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ message: 'bad key' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });

  try {
    await assert.rejects(
      fetchDialnexaAgents('bad_key', { env: {} }),
      (error) => error.status === 401 && /rejected that API key/i.test(error.message)
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchDialnexaAgent keeps a 404 when the agent does not exist', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ message: 'Agent not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });

  try {
    await assert.rejects(
      fetchDialnexaAgent('dn_test_key', 'missing', { env: {} }),
      (error) => error.status === 404 && /Agent not found/i.test(error.message)
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('updateDialnexaAgent PATCHes the draft with a numeric version and the chosen voice', async () => {
  const originalFetch = globalThis.fetch;
  let captured;

  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(
      JSON.stringify({
        data: {
          id: 'agent_1',
          current_version_number: '3',
          current_version: {
            version_number: '3',
            title: 'Updated Agent',
            is_published: false,
            voice: { id: 'voice_new', name: 'Nova' },
          },
          versions: [
            {
              version_number: '3',
              title: 'Updated Agent',
              is_published: false,
              voice: { id: 'voice_new', name: 'Nova' },
            },
          ],
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  try {
    const result = await updateDialnexaAgent(
      'dn_live_key',
      'agent_1',
      { version_number: '3', voice_id: 'voice_new' },
      { env: {} }
    );

    assert.equal(captured.url, `https://api.dialnexa.com${DIALNEXA_AGENTS_PATH}/agent_1`);
    assert.equal(captured.init.method, 'PATCH');
    assert.equal(captured.init.headers.Authorization, 'Bearer dn_live_key');
    assert.equal(captured.init.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(captured.init.body), {
      version_number: 3,
      voice_id: 'voice_new',
    });
    assert.equal(result.agent.name, 'Updated Agent');
    assert.equal(result.agent.voiceId, 'voice_new');
    assert.equal(result.raw.data.id, 'agent_1');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('updateDialnexaAgent validates the version number and requires a change', async () => {
  await assert.rejects(
    updateDialnexaAgent('dn_key', 'agent_1', { voice_id: 'voice_new' }, { env: {} }),
    (error) => error.status === 400 && /version number is missing or invalid/i.test(error.message)
  );
  await assert.rejects(
    updateDialnexaAgent(
      'dn_key',
      'agent_1',
      { version_number: '1.5', voice_id: 'voice_new' },
      { env: {} }
    ),
    (error) => error.status === 400 && /version number is missing or invalid/i.test(error.message)
  );
  await assert.rejects(
    updateDialnexaAgent('dn_key', 'agent_1', { version_number: 1 }, { env: {} }),
    (error) => error.status === 400 && /Nothing to update/i.test(error.message)
  );
  await assert.rejects(
    updateDialnexaAgent('dn_key', '', { version_number: 1, voice_id: 'voice_new' }, { env: {} }),
    (error) => error.status === 400 && /Choose an agent/i.test(error.message)
  );
});

test('updateDialnexaAgent surfaces published-version and validation errors', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ message: 'Version is already published' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    });

  try {
    await assert.rejects(
      updateDialnexaAgent(
        'dn_key',
        'agent_1',
        { version_number: 1, voice_id: 'voice_new' },
        { env: {} }
      ),
      (error) => error.status === 400 && /already published/i.test(error.message)
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function createResponseRecorder() {
  const headers = {};
  return {
    statusCode: 0,
    body: '',
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value;
    },
    end(chunk = '') {
      this.body += chunk;
    },
    headers,
  };
}

test('dialnexa-agents PATCH forwards the voice update with the submitted key', async () => {
  const originalFetch = globalThis.fetch;
  let captured;

  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(
      JSON.stringify({
        data: {
          id: 'agent_1',
          current_version_number: '2',
          current_version: {
            version_number: '2',
            title: 'Collections Agent',
            is_published: false,
            voice: { id: 'voice_new', name: 'Nova' },
          },
          versions: [
            {
              version_number: '2',
              title: 'Collections Agent',
              is_published: false,
              voice: { id: 'voice_new', name: 'Nova' },
            },
          ],
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  const req = {
    method: 'PATCH',
    url: '/api/dialnexa-agents',
    headers: {},
    body: JSON.stringify({
      uid: 'user_1',
      email: 'user@example.com',
      apiKey: 'dn_request_key',
      id: 'agent_1',
      version_number: 2,
      voice_id: 'voice_new',
    }),
  };
  const res = createResponseRecorder();

  try {
    await dialnexaAgentsHandler(req, res, {});

    assert.equal(res.statusCode, 200);
    const payload = JSON.parse(res.body);
    assert.equal(payload.success, true);
    assert.equal(payload.agent.voiceId, 'voice_new');
    assert.equal(payload.agent.name, 'Collections Agent');

    assert.equal(captured.url, `https://api.dialnexa.com${DIALNEXA_AGENTS_PATH}/agent_1`);
    assert.equal(captured.init.method, 'PATCH');
    assert.equal(captured.init.headers.Authorization, 'Bearer dn_request_key');
    assert.deepEqual(JSON.parse(captured.init.body), {
      version_number: 2,
      voice_id: 'voice_new',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('dialnexa-agents PATCH rejects an invalid JSON body', async () => {
  const req = {
    method: 'PATCH',
    url: '/api/dialnexa-agents',
    headers: {},
    body: '{not json',
  };
  const res = createResponseRecorder();

  await dialnexaAgentsHandler(req, res, {});

  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).success, false);
  assert.match(JSON.parse(res.body).error, /Invalid JSON/i);
});
