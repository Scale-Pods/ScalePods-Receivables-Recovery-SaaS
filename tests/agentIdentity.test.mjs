import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AGENT_NAME_MAX_LENGTH,
  DEFAULT_AGENT_NAME,
  WELCOME_MESSAGE_MAX_LENGTH,
  applyAgentIdentityToPrompt,
  buildAgentSystemPrompt,
  buildAgentWelcomeMessage,
  cleanAgentNameInput,
  filterVoicesByGender,
  inferAgentNameGender,
  normalizeVoiceGender,
  pickVoiceForGender,
  resolveAgentName,
  sanitizeAgentName,
} from '../src/lib/agentIdentity.mjs';

test('cleanAgentNameInput keeps trailing spaces for typing and sanitizeAgentName normalizes names', () => {
  assert.equal(cleanAgentNameInput('  Ananya '), '  Ananya ');
  assert.equal(cleanAgentNameInput('A{n}a{{nya}}'), 'Ananya');
  assert.equal(sanitizeAgentName('  ananya   kapoor  '), 'Ananya Kapoor');
  assert.equal(sanitizeAgentName('123!! {{}}'), '');
  assert.equal(sanitizeAgentName('x'.repeat(80)).length, AGENT_NAME_MAX_LENGTH);
  assert.equal(resolveAgentName(''), DEFAULT_AGENT_NAME);
  assert.equal(resolveAgentName('', 'Rohan'), 'Rohan');
});

test('inferAgentNameGender and normalizeVoiceGender map names and tags to female/male', () => {
  assert.equal(inferAgentNameGender('Sia'), 'female');
  assert.equal(inferAgentNameGender('Ananya'), 'female');
  assert.equal(inferAgentNameGender('priya'), 'female');
  assert.equal(inferAgentNameGender('Rohan'), 'male');
  assert.equal(inferAgentNameGender('Arjun'), 'male');
  assert.equal(inferAgentNameGender('Noor'), '');
  assert.equal(inferAgentNameGender(''), '');

  assert.equal(normalizeVoiceGender('Female'), 'female');
  assert.equal(normalizeVoiceGender('F'), 'female');
  assert.equal(normalizeVoiceGender('male'), 'male');
  assert.equal(normalizeVoiceGender('M'), 'male');
  assert.equal(normalizeVoiceGender('unknown'), '');
});

test('applyAgentIdentityToPrompt replaces Sia and previous names everywhere except {{...}} variables', () => {
  const script = [
    'You are Sia, calling for {{ $json.company }}.',
    'Say: "Hello, this is Sia calling."',
    'If asked who is speaking: "I\'m Sia."',
    'Voicemail: "this is Sia calling from {{company}}."',
    'SIALKOT SIA sia {{sia}}',
  ].join('\n');

  const renamed = applyAgentIdentityToPrompt(script, { name: 'Rohan' });
  assert.equal(renamed.includes('You are Rohan,'), true);
  assert.equal(renamed.includes('this is Rohan calling'), true);
  assert.equal(renamed.includes("I'm Rohan"), true);
  assert.equal(renamed.includes('{{ $json.company }}'), true);
  assert.equal(renamed.includes('{{company}}'), true);
  assert.equal(renamed.includes('SIALKOT'), true); // not replaced inside a larger word
  assert.equal(renamed.includes('ROHAN'), true); // standalone all-caps keeps case style
  assert.equal(renamed.includes(' rohan '), true); // standalone lowercase keeps lowercase
  assert.equal(renamed.includes('{{sia}}'), true); // variables never touched
  assert.equal(/\bSia\b/.test(renamed), false);

  const renamedAgain = applyAgentIdentityToPrompt(renamed, {
    name: 'Meera',
    previousNames: ['Rohan'],
  });
  assert.equal(/\bRohan\b/.test(renamedAgain), false);
  assert.equal(/\bSia\b/.test(renamedAgain), false);
  assert.equal(renamedAgain.includes('You are Meera,'), true);

  // Multi-word previous names win over their first word.
  const multi = applyAgentIdentityToPrompt('Ananya Kapoor and Ananya both speak', {
    name: 'Arjun',
    previousNames: ['Ananya', 'Ananya Kapoor'],
  });
  assert.equal(multi, 'Arjun and Arjun both speak');

  // Choosing the same name is a no-op outside variables.
  assert.equal(
    applyAgentIdentityToPrompt('You are Ananya. Hi {{company}}.', { name: 'ananya' }),
    'You are Ananya. Hi {{company}}.'
  );
});

test('buildAgentSystemPrompt and buildAgentWelcomeMessage use the chosen identity within limits', () => {
  const systemPrompt = buildAgentSystemPrompt('Arjun');
  assert.equal(systemPrompt.startsWith('You are Arjun,'), true);
  assert.equal(/\bSia\b/.test(systemPrompt), false);

  const welcome = buildAgentWelcomeMessage('Priya');
  assert.ok(welcome.includes('this is Priya,'));
  assert.ok(welcome.includes('{{company}}'));
  assert.ok(welcome.includes('{{party_name}}'));
  assert.ok(welcome.length <= WELCOME_MESSAGE_MAX_LENGTH);

  const maxWelcome = buildAgentWelcomeMessage('Alexandria Catherine Montgomery');
  assert.ok(maxWelcome.length <= WELCOME_MESSAGE_MAX_LENGTH);
});

test('pickVoiceForGender picks a matching-gender standard voice and respects fallbacks', () => {
  const voices = [
    { id: 'v_openai_f', name: 'OA F', gender: 'female', provider: 'openai' },
    {
      id: 'v_11_f',
      name: '11 F',
      gender: 'female',
      provider: 'elevenlabs',
      previewUrl: 'https://example.com/f.mp3',
    },
    { id: 'v_11_m', name: '11 M', gender: 'male', provider: 'elevenlabs' },
  ];

  assert.equal(pickVoiceForGender(voices, 'female')?.id, 'v_11_f');
  assert.equal(pickVoiceForGender(voices, 'male')?.id, 'v_11_m');
  // Falls back to the catalogue rather than returning null when gender is untagged.
  assert.equal(pickVoiceForGender([{ id: 'x', name: 'X' }], 'male')?.id, 'x');
  assert.equal(pickVoiceForGender([], 'male'), null);
});

test('filterVoicesByGender returns only voices matching the selected Female/Male pill', () => {
  const voices = [
    { id: 'f1', name: 'Ananya', gender: 'Female' },
    { id: 'm1', name: 'Nick', gender: 'male' },
    { id: 'f2', name: 'Meera', gender: 'F' },
    { id: 'm2', name: 'Arjun', gender: 'M' },
    { id: 'u1', name: 'Untagged', gender: '' },
    { id: 'u2', name: 'Unknown gender', gender: 'neutral' },
    null,
  ];

  assert.deepEqual(
    filterVoicesByGender(voices, 'female').map((voice) => voice.id),
    ['f1', 'f2']
  );
  assert.deepEqual(
    filterVoicesByGender(voices, 'male').map((voice) => voice.id),
    ['m1', 'm2']
  );

  // Switching the pill immediately swaps which voices are listed.
  assert.deepEqual(filterVoicesByGender(voices, 'female'), filterVoicesByGender(voices, 'Female'));
  assert.deepEqual(filterVoicesByGender([], 'male'), []);
  assert.deepEqual(filterVoicesByGender(voices, 'male').length, 2);
  assert.equal(filterVoicesByGender([{ id: 'f1', gender: 'female' }], 'male').length, 0);
  assert.deepEqual(filterVoicesByGender(null, 'male'), []);
  assert.deepEqual(filterVoicesByGender(undefined, 'female'), []);
  // Blank gender falls back to all non-null voices (never used while a pill is selected).
  assert.equal(filterVoicesByGender(voices, '').length, 6);
});
