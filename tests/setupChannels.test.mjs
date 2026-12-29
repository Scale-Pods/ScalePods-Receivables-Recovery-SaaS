import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveAllowedSetupChannels } from '../src/lib/setupChannels.mjs';

test('fallback tier rules hide channels not included in the plan', () => {
  assert.deepEqual(resolveAllowedSetupChannels(undefined, 'free'), {
    ai: true,
    call: false,
    email: true,
    whatsapp: false,
  });
  assert.deepEqual(resolveAllowedSetupChannels(null, 'basic'), {
    ai: true,
    call: false,
    email: true,
    whatsapp: true,
  });
  assert.deepEqual(resolveAllowedSetupChannels({}, 'growth'), {
    ai: true,
    call: true,
    email: true,
    whatsapp: true,
  });
  assert.deepEqual(resolveAllowedSetupChannels({}, 'enterprise'), {
    ai: true,
    call: true,
    email: true,
    whatsapp: true,
  });
});

test('plan-limits boolean flags override the fallback tier rules', () => {
  assert.deepEqual(
    resolveAllowedSetupChannels(
      { email_enabled: true, whatsapp_enabled: false, ai_calls_enabled: false },
      'growth'
    ),
    { ai: true, call: false, email: true, whatsapp: false }
  );
  assert.deepEqual(
    resolveAllowedSetupChannels(
      { email_enabled: true, whatsapp_enabled: true, ai_calls_enabled: true },
      'basic'
    ),
    { ai: true, call: true, email: true, whatsapp: true }
  );
});

test('allowed_channels is authoritative for outreach channels when configured', () => {
  assert.deepEqual(
    resolveAllowedSetupChannels(
      {
        email_enabled: true,
        whatsapp_enabled: true,
        ai_calls_enabled: true,
        allowed_channels: ['Email', 'WhatsApp'],
      },
      'growth'
    ),
    { ai: true, call: false, email: true, whatsapp: true }
  );

  assert.deepEqual(
    resolveAllowedSetupChannels({ allowed_channels: 'email, voice' }, 'free'),
    { ai: true, call: true, email: true, whatsapp: false }
  );
});

test('AI Assistant stays available for invoice extraction on every tier', () => {
  assert.equal(resolveAllowedSetupChannels({ allowed_channels: ['Email'] }, 'free').ai, true);
  assert.equal(resolveAllowedSetupChannels({ email_enabled: true }, 'enterprise').ai, true);
});

test('unrecognized tiers and channel tokens never leave the setup modal empty', () => {
  assert.deepEqual(resolveAllowedSetupChannels({}, 'unknown-plan'), {
    ai: true,
    call: false,
    email: true,
    whatsapp: false,
  });
  assert.deepEqual(resolveAllowedSetupChannels({ allowed_channels: ['SMS', 'Portal'] }, 'basic'), {
    ai: true,
    call: false,
    email: true,
    whatsapp: true,
  });
});
