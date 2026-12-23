import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DIALNEXA_VOICES_PATH,
  fetchDialnexaVoices,
  normalizeDialnexaVoice,
  normalizeDialnexaVoiceList,
  resolveCompatibleDialnexaVoice,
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
