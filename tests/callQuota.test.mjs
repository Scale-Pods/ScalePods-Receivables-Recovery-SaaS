import test from 'node:test';
import assert from 'node:assert/strict';

import {
  calculateQuotaUsage,
  PRE_DUE_VOICE_MAX_RATIO,
  TIER_QUOTAS,
} from '../src/dashboard/utils/quota.ts';

test('TIER_QUOTAS enforces call count limits instead of minutes', () => {
  assert.equal(TIER_QUOTAS.free.invoiceLimit, 10);
  assert.equal(TIER_QUOTAS.free.voiceCallsLimit, 0);

  assert.equal(TIER_QUOTAS.basic.invoiceLimit, 50);
  assert.equal(TIER_QUOTAS.basic.voiceCallsLimit, 0);

  assert.equal(TIER_QUOTAS.growth.invoiceLimit, 300);
  assert.equal(TIER_QUOTAS.growth.voiceCallsLimit, 500);

  assert.equal(TIER_QUOTAS.enterprise.voiceCallsLimit, 2500);
  assert.equal(TIER_QUOTAS.enterprise.isCustom, true);
  assert.equal(PRE_DUE_VOICE_MAX_RATIO, 0.25);
});

test('calculateQuotaUsage tracks total call count and 25% pre-due cap on Growth', () => {
  const midUsage = calculateQuotaUsage('growth', 42, 120, 125);
  assert.equal(midUsage.invoicesUsed, 42);
  assert.equal(midUsage.invoiceLimit, 300);
  assert.equal(midUsage.voiceCallsUsed, 120);
  assert.equal(midUsage.voiceCallsLimit, 500);
  assert.equal(midUsage.voiceCallsRemaining, 380);
  assert.equal(midUsage.isVoiceLimitReached, false);
  assert.equal(midUsage.preDueVoiceCallsLimit, 125);
  assert.equal(midUsage.preDueVoiceCallsRemaining, 0);
  assert.equal(midUsage.isPreDueVoiceLimitReached, true);

  const maxedOut = calculateQuotaUsage('growth', 42, 500, 100);
  assert.equal(maxedOut.isVoiceLimitReached, true);
  assert.equal(maxedOut.voiceCallsRemaining, 0);
  assert.equal(maxedOut.voicePercent, 100);
});

test('calculateQuotaUsage treats Enterprise custom limits as contract-based without hard UI block', () => {
  const enterpriseUsage = calculateQuotaUsage('enterprise', 1200, 2600, 700, {
    invoiceLimit: undefined,
    voiceCallsLimit: 2500,
    isCustom: true,
  });

  assert.equal(enterpriseUsage.isCustom, true);
  assert.equal(enterpriseUsage.voiceCallsLimit, 2500);
  assert.equal(enterpriseUsage.preDueVoiceCallsLimit, 625);
  assert.equal(enterpriseUsage.isVoiceLimitReached, false);
  assert.equal(enterpriseUsage.isPreDueVoiceLimitReached, false);
  assert.equal(enterpriseUsage.isInvoiceLimitReached, false);
});
