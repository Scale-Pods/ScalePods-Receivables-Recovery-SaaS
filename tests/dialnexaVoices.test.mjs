import test from 'node:test';
import assert from 'node:assert/strict';

import dialnexaVoicesHandler from '../api/dialnexa-voices.js';
import {
  DIALNEXA_VOICES_PATH,
  clearDialnexaVoicePreviewCache,
  fetchDialnexaVoicePreviewAudio,
  fetchDialnexaVoices,
  normalizeDialnexaVoice,
  normalizeDialnexaVoiceList,
  resolveCompatibleDialnexaVoice,
  resolveDialnexaVoicePreview,
} from '../server/dialnexaVoices.js';

test('normalizeDialnexaVoice keeps the public voice fields and optional sample', () => {
  assert.deepEqual(
    normalizeDialnexaVoice({
      id: ' voice_1 ',
      name: ' Meera ',
      gender: 'female',
      provider: 'cartesia',
      accent: 'indian',
      recording: ' https://example.com/meera.mp3 ',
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

  assert.equal(normalizeDialnexaVoice({ id: 'voice_1' }), null);
  assert.equal(normalizeDialnexaVoice(null), null);
});

test('normalizeDialnexaVoiceList accepts arrays and paginated envelopes', () => {
  const rows = [
    { id: 'voice_1', name: 'Meera', provider: 'cartesia' },
    { id: '', name: 'Broken' },
    { id: 'voice_2', name: 'Ajay', provider: 'elevenlabs' },
  ];

  for (const payload of [rows, { data: rows }, { voices: rows }, { items: rows }, { results: rows }]) {
    const voices = normalizeDialnexaVoiceList(payload);
    assert.equal(voices.length, 2);
    assert.deepEqual(
      voices.map((voice) => voice.id),
      ['voice_1', 'voice_2']
    );
  }

  assert.deepEqual(normalizeDialnexaVoiceList(null), []);
  assert.deepEqual(normalizeDialnexaVoiceList({ data: 'nope' }), []);
});

test('normalizeDialnexaVoice resolves nested and alternate sample URL fields', () => {
  assert.equal(
    normalizeDialnexaVoice({
      id: 'voice_2',
      name: 'Ajay',
      sample: { url: 'https://example.com/ajay.mp3' },
    }).previewUrl,
    'https://example.com/ajay.mp3'
  );
  assert.equal(
    normalizeDialnexaVoice({
      id: 'voice_3',
      name: 'Priya',
      preview_audio: 'https://example.com/priya.wav',
    }).previewUrl,
    'https://example.com/priya.wav'
  );
});

test('fetchDialnexaVoices requests standard /v1/voices (Cascaded-compatible) with the bearer key', async () => {
  const originalFetch = globalThis.fetch;
  let captured;

  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(
      JSON.stringify([{ id: 'voice_1', name: 'Meera', provider: 'cartesia' }]),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  try {
    const result = await fetchDialnexaVoices('  dn_test_key  ', { env: {} });
    assert.equal(DIALNEXA_VOICES_PATH, '/v1/voices');
    assert.equal(captured.url, `https://api.dialnexa.com${DIALNEXA_VOICES_PATH}?page=1&limit=50`);
    assert.equal(captured.init.headers.Authorization, 'Bearer dn_test_key');
    assert.equal(captured.init.method, 'GET');
    assert.equal(result.count, 1);
    assert.equal(result.source, 'standard');
    assert.equal(result.voices[0].name, 'Meera');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchDialnexaVoices paginates the standard catalogue and deduplicates', async () => {
  const originalFetch = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(url);
    const page = new URL(url).searchParams.get('page');
    const rows =
      page === '1'
        ? Array.from({ length: 50 }, (_, i) => ({ id: `v_${i}`, name: `Voice ${i}` }))
        : page === '2'
          ? [{ id: 'v_49', name: 'Voice 49' }, { id: 'v_50', name: 'Voice 50' }]
          : [];
    return new Response(JSON.stringify(rows), { status: 200 });
  };

  try {
    const result = await fetchDialnexaVoices('dn_key', { env: {} });
    assert.deepEqual(urls.map((u) => new URL(u).searchParams.get('page')), ['1', '2']);
    assert.equal(result.count, 51);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchDialnexaVoices surfaces rejected keys without persisting anything', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ message: 'bad key' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });

  try {
    await assert.rejects(
      fetchDialnexaVoices('bad_key', { env: {} }),
      (error) => error.status === 401 && /rejected that API key/i.test(error.message)
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchDialnexaVoices requires a key before making a request', async () => {
  await assert.rejects(
    fetchDialnexaVoices('   ', { env: {} }),
    (error) => error.status === 400 && /Enter the DialNexa API key/i.test(error.message)
  );
});

test('resolveCompatibleDialnexaVoice keeps standard voices and replaces s2s voice ids', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify([
        { id: 'voice_fish', name: 'Kavya', provider: 'fish' },
        { id: 'voice_cart', name: 'Meera', provider: 'cartesia' },
      ]),
      { status: 200 }
    );

  try {
    const exact = await resolveCompatibleDialnexaVoice('dn_key', 'voice_fish', { env: {} });
    assert.equal(exact.replaced, false);
    assert.equal(exact.voice.id, 'voice_fish');

    const replaced = await resolveCompatibleDialnexaVoice('dn_key', 'voice_fab6a55bc22246', {
      env: {},
    });
    assert.equal(replaced.replaced, true);
    assert.equal(replaced.voice.id, 'voice_cart');
    assert.equal(replaced.voice.provider, 'cartesia');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createResponseRecorder() {
  const headers = {};
  const chunks = [];
  return {
    statusCode: 200,
    body: '',
    headers,
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== '') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const all = Buffer.concat(chunks);
      this.rawBody = all;
      this.body = all.toString('utf8');
    },
  };
}

const EXISTING_AGENTS_PAYLOAD = {
  data: {
    agents: [
      {
        id: 'agent_real_1',
        current_version: {
          voice_id: 'voice_onagent',
          language_id: 'lang_custom_1',
          llm_id: 'llm_custom_1',
          transcriber_id: 'trs_custom_1',
          voice: {
            id: 'onagent',
            name: 'On Agent',
            provider: 'elevenlabs',
            recording: 'https://cdn.example.com/onagent.mp3',
          },
        },
      },
    ],
  },
};

test('resolveDialnexaVoicePreview matches recordings embedded in existing agents and caches them', async () => {
  clearDialnexaVoicePreviewCache();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), method: init?.method || 'GET' });
    assert.match(String(init?.headers?.Authorization || ''), /^Bearer dn_key$/);
    return jsonResponse(EXISTING_AGENTS_PAYLOAD);
  };

  const first = await resolveDialnexaVoicePreview('dn_key', 'voice_onagent', { env: {}, fetchImpl });
  assert.equal(first.previewUrl, 'https://cdn.example.com/onagent.mp3');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith('/v1/agents?limit=50'));
  assert.equal(calls[0].method, 'GET');

  const second = await resolveDialnexaVoicePreview('dn_key', 'voice_onagent', { env: {}, fetchImpl });
  assert.equal(second.previewUrl, 'https://cdn.example.com/onagent.mp3');
  assert.equal(calls.length, 1, 'cached preview should not call DialNexa again');
});

test('resolveDialnexaVoicePreview creates a temp unpublished draft on cache miss, extracts recording from create, and deletes it', async () => {
  clearDialnexaVoicePreviewCache();
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), method, body });
    if (method === 'GET' && String(url).includes('/v1/agents?')) {
      return jsonResponse(EXISTING_AGENTS_PAYLOAD);
    }
    if (method === 'POST' && String(url).endsWith('/v1/agents')) {
      return jsonResponse(
        {
          data: {
            id: 'agent_tmp_preview_1',
            current_version: {
              voice_id: body.voice_id,
              voice: {
                id: 'sarah123',
                name: 'Sarah',
                recording: 'https://cdn.example.com/sarah.mp3',
              },
            },
          },
        },
        201
      );
    }
    if (method === 'DELETE' && String(url).endsWith('/v1/agents/agent_tmp_preview_1')) {
      return jsonResponse({ success: true });
    }
    throw new Error(`Unexpected request ${method} ${url}`);
  };

  const result = await resolveDialnexaVoicePreview('dn_key', 'voice_sarah123', {
    env: {},
    fetchImpl,
  });
  assert.equal(result.previewUrl, 'https://cdn.example.com/sarah.mp3');

  const post = calls.find((c) => c.method === 'POST');
  assert.ok(post, 'expected a temporary agent POST');
  assert.equal(post.body.voice_id, 'voice_sarah123');
  assert.equal(post.body.is_published, false);
  assert.equal(post.body.agent_type, 'Single_Prompt_Agent');
  assert.equal(post.body.pipeline_type, 'Cascaded');
  assert.equal(post.body.language_id, 'lang_custom_1');
  assert.equal(post.body.llm_id, 'llm_custom_1');
  assert.equal(post.body.transcriber_id, 'trs_custom_1');

  const methods = calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);
  assert.deepEqual(methods, [
    'GET /v1/agents',
    'POST /v1/agents',
    'DELETE /v1/agents/agent_tmp_preview_1',
  ]);
  assert.ok(!calls.some((c) => c.url.includes('agent_real_1') && c.method !== 'GET'));

  // Cached: second preview makes zero network requests.
  const before = calls.length;
  const again = await resolveDialnexaVoicePreview('dn_key', 'voice_sarah123', {
    env: {},
    fetchImpl,
  });
  assert.equal(again.previewUrl, 'https://cdn.example.com/sarah.mp3');
  assert.equal(calls.length, before);
});

test('resolveDialnexaVoicePreview falls back to GET temp agent details and always deletes only the temp id in finally', async () => {
  clearDialnexaVoicePreviewCache();
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push(`${method} ${new URL(String(url)).pathname}`);
    if (method === 'GET' && String(url).includes('/v1/agents?')) {
      // No agents yet on this workspace -> defaults must still be supplied.
      return jsonResponse({ data: { agents: [] } });
    }
    if (method === 'POST') {
      const body = JSON.parse(init.body);
      assert.equal(body.language_id, 'lang_mfgsys4f62f0vb');
      assert.ok(body.llm_id);
      assert.ok(body.transcriber_id);
      return jsonResponse({ data: { id: 'agent_tmp_detail_1' } }, 201);
    }
    if (method === 'GET' && String(url).endsWith('/v1/agents/agent_tmp_detail_1')) {
      return jsonResponse({
        data: {
          id: 'agent_tmp_detail_1',
          current_version: {
            voice_id: 'voice_needsdetail',
            voice: { id: 'needsdetail', recording: 'https://cdn.example.com/detail.mp3' },
          },
        },
      });
    }
    if (method === 'DELETE') return jsonResponse({ success: true });
    throw new Error(`Unexpected request ${method} ${url}`);
  };

  const result = await resolveDialnexaVoicePreview('dn_key', 'needsdetail', { env: {}, fetchImpl });
  assert.equal(result.previewUrl, 'https://cdn.example.com/detail.mp3');
  assert.deepEqual(calls, [
    'GET /v1/agents',
    'POST /v1/agents',
    'GET /v1/agents/agent_tmp_detail_1',
    'DELETE /v1/agents/agent_tmp_detail_1',
  ]);
});

test('resolveDialnexaVoicePreview still deletes the temp agent when no sample recording exists', async () => {
  clearDialnexaVoicePreviewCache();
  const deleted = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'GET') return jsonResponse({ data: { agents: [] } });
    if (method === 'POST') {
      return jsonResponse({ data: { id: 'agent_tmp_fail_9', current_version: {} } }, 201);
    }
    if (method === 'DELETE') {
      deleted.push(String(url));
      return jsonResponse({ success: true });
    }
    throw new Error('unexpected');
  };

  await assert.rejects(
    resolveDialnexaVoicePreview('dn_key', 'voice_missing_sample', { env: {}, fetchImpl }),
    /did not return a sample recording/i
  );
  assert.deepEqual(deleted, ['https://api.dialnexa.com/v1/agents/agent_tmp_fail_9']);
});

test('resolveDialnexaVoicePreview deduplicates concurrent requests and rejects bad input without network calls', async () => {
  clearDialnexaVoicePreviewCache();
  let postCount = 0;
  let deleteCount = 0;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'GET') return jsonResponse({ data: { agents: [] } });
    if (method === 'POST') {
      postCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return jsonResponse(
        {
          data: {
            id: 'agent_tmp_conc_1',
            current_version: {
              voice_id: 'voice_conc',
              voice: { id: 'conc', recording: 'https://cdn.example.com/conc.mp3' },
            },
          },
        },
        201
      );
    }
    if (method === 'DELETE') {
      deleteCount += 1;
      return jsonResponse({ success: true });
    }
    throw new Error('unexpected');
  };

  const [a, b] = await Promise.all([
    resolveDialnexaVoicePreview('dn_key', 'voice_conc', { env: {}, fetchImpl }),
    resolveDialnexaVoicePreview('dn_key', 'voice_conc', { env: {}, fetchImpl }),
  ]);
  assert.equal(a.previewUrl, 'https://cdn.example.com/conc.mp3');
  assert.equal(b.previewUrl, 'https://cdn.example.com/conc.mp3');
  assert.equal(postCount, 1);
  assert.equal(deleteCount, 1);

  let networkCalled = false;
  const noNetwork = async () => {
    networkCalled = true;
    throw new Error('should not be called');
  };
  await assert.rejects(
    resolveDialnexaVoicePreview('', 'voice_conc', { env: {}, fetchImpl: noNetwork }),
    (error) => error.status === 400
  );
  await assert.rejects(
    resolveDialnexaVoicePreview('dn_key', '   ', { env: {}, fetchImpl: noNetwork }),
    (error) => error.status === 400
  );
  assert.equal(networkCalled, false);
});

test('resolveDialnexaVoicePreview stops immediately on a rejected API key without creating agents', async () => {
  clearDialnexaVoicePreviewCache();
  let postCount = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method || 'GET') === 'POST') postCount += 1;
    return jsonResponse({ message: 'invalid key' }, 401);
  };
  await assert.rejects(
    resolveDialnexaVoicePreview('bad_key', 'voice_x', { env: {}, fetchImpl }),
    (error) => error.status === 401
  );
  assert.equal(postCount, 0);
});

test('fetchDialnexaVoicePreviewAudio returns MP3 bytes and never forwards the DialNexa key to the MP3 host', async () => {
  clearDialnexaVoicePreviewCache();
  const mp3Bytes = Buffer.from('ID3\x03\x00\x00\x00\x00\x00', 'binary');
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/v1/agents?')) {
      return jsonResponse(EXISTING_AGENTS_PAYLOAD);
    }
    assert.equal(String(url), 'https://cdn.example.com/onagent.mp3');
    assert.equal(init.headers?.Authorization, undefined);
    return new Response(mp3Bytes, {
      status: 200,
      headers: { 'content-type': 'text/plain', 'x-content-type-options': 'nosniff' },
    });
  };

  const result = await fetchDialnexaVoicePreviewAudio('dn_key', 'voice_onagent', {
    env: {},
    fetchImpl,
  });
  assert.ok(Buffer.isBuffer(result.audio));
  assert.deepEqual(result.audio, mp3Bytes);
  assert.equal(result.previewUrl, 'https://cdn.example.com/onagent.mp3');
  assert.equal(calls.length, 2);
});

test('POST /api/dialnexa-voices action=preview streams audio/mpeg bytes and leaves list POST intact', async () => {
  clearDialnexaVoicePreviewCache();
  const originalFetch = globalThis.fetch;
  const seen = [];
  const mp3Bytes = Buffer.from('ID3-test-mp3-payload');
  globalThis.fetch = async (url, init = {}) => {
    seen.push(`${init.method || 'GET'} ${new URL(String(url)).pathname}`);
    if (String(url).includes('/v1/agents?')) {
      return jsonResponse(EXISTING_AGENTS_PAYLOAD);
    }
    if (String(url) === 'https://cdn.example.com/onagent.mp3') {
      return new Response(mp3Bytes, { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    return jsonResponse([{ id: 'voice_1', name: 'Meera', provider: 'cartesia' }]);
  };

  try {
    const previewReq = {
      method: 'POST',
      url: '/api/dialnexa-voices',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'preview', voiceId: 'voice_onagent', apiKey: 'dn_key' }),
    };
    const previewRes = createResponseRecorder();
    await dialnexaVoicesHandler(previewReq, previewRes, {});
    assert.equal(previewRes.statusCode, 200);
    assert.equal(previewRes.headers['content-type'], 'audio/mpeg');
    assert.ok(previewRes.rawBody.equals(mp3Bytes));

    const missingVoiceRes = createResponseRecorder();
    await dialnexaVoicesHandler(
      {
        method: 'POST',
        url: '/api/dialnexa-voices',
        headers: {},
        body: JSON.stringify({ action: 'preview', apiKey: 'dn_key' }),
      },
      missingVoiceRes,
      {}
    );
    assert.equal(missingVoiceRes.statusCode, 400);
    assert.equal(JSON.parse(missingVoiceRes.body).success, false);

    const listRes = createResponseRecorder();
    await dialnexaVoicesHandler(
      {
        method: 'POST',
        url: '/api/dialnexa-voices',
        headers: {},
        body: JSON.stringify({ apiKey: 'dn_key' }),
      },
      listRes,
      {}
    );
    assert.equal(listRes.statusCode, 200);
    assert.equal(JSON.parse(listRes.body).count, 1);
    assert.ok(seen.includes('GET /v1/voices'));
  } finally {
    globalThis.fetch = originalFetch;
    clearDialnexaVoicePreviewCache();
  }
});
