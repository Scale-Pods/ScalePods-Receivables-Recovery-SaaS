import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DIALNEXA_VOICES_PATH,
  fetchDialnexaVoices,
  normalizeDialnexaVoice,
  normalizeDialnexaVoiceList,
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

test('fetchDialnexaVoices requests /v1/voices/s2s with the bearer key', async () => {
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
    assert.equal(DIALNEXA_VOICES_PATH, '/v1/voices/s2s');
    assert.equal(captured.url, `https://api.dialnexa.com${DIALNEXA_VOICES_PATH}`);
    assert.equal(captured.init.headers.Authorization, 'Bearer dn_test_key');
    assert.equal(captured.init.method, 'GET');
    assert.equal(result.count, 1);
    assert.equal(result.source, 's2s');
    assert.equal(result.voices[0].name, 'Meera');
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
