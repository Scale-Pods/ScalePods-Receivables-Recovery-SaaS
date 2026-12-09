import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TIER_SEAT_LIMITS,
  UNLIMITED_SEAT_DOMAINS,
  getHighestTier,
  getTierSeatLimit,
  hasUnlimitedDomainSeats,
  resolveDomainSeatPlan,
} from '../src/lib/workEmailValidator.ts';

test('domain seat limits are Free/Basic 3, Growth 5, Enterprise 10', () => {
  assert.deepEqual(TIER_SEAT_LIMITS, {
    free: 3,
    basic: 3,
    growth: 5,
    enterprise: 10,
  });
  assert.equal(getTierSeatLimit('free'), 3);
  assert.equal(getTierSeatLimit('BASIC'), 3);
  assert.equal(getTierSeatLimit('growth'), 5);
  assert.equal(getTierSeatLimit('Enterprise'), 10);
  assert.equal(getTierSeatLimit('unknown-plan'), 3);
});

test('the highest plan on a domain sets the shared seat limit', () => {
  assert.deepEqual(resolveDomainSeatPlan(['free', 'growth', 'basic'], 3), {
    tier: 'growth',
    seats: 5,
    accounts: 3,
    remaining: 2,
  });

  // Enterprise anywhere on the domain wins over every lower plan.
  assert.deepEqual(resolveDomainSeatPlan(['basic', 'enterprise', 'growth'], 7), {
    tier: 'enterprise',
    seats: 10,
    accounts: 7,
    remaining: 3,
  });

  // Only Free/Basic members keep the 3-seat limit.
  assert.deepEqual(resolveDomainSeatPlan(['free', 'basic'], 2), {
    tier: 'basic',
    seats: 3,
    accounts: 2,
    remaining: 1,
  });

  assert.equal(resolveDomainSeatPlan([]).tier, 'free');
  assert.equal(resolveDomainSeatPlan([]).seats, 3);
  assert.equal(resolveDomainSeatPlan(['free', 'growth'], 5).remaining, 0);
});

test('getHighestTier is case-insensitive and keeps the stronger plan', () => {
  assert.equal(getHighestTier('free', 'growth'), 'growth');
  assert.equal(getHighestTier('ENTERPRISE', 'growth'), 'enterprise');
  assert.equal(getHighestTier('basic', 'basic'), 'basic');
  assert.equal(getHighestTier('growth', 'free'), 'growth');
});

test('scalepods.co is exempt from the shared seat limit', () => {
  assert.deepEqual([...UNLIMITED_SEAT_DOMAINS], ['scalepods.co']);

  assert.equal(hasUnlimitedDomainSeats('scalepods.co'), true);
  assert.equal(hasUnlimitedDomainSeats('name@scalepods.co'), true);
  assert.equal(hasUnlimitedDomainSeats('name@sales.scalepods.co'), true);
  assert.equal(hasUnlimitedDomainSeats('SCALEPODS.CO'), true);

  assert.equal(hasUnlimitedDomainSeats('acme.com'), false);
  assert.equal(hasUnlimitedDomainSeats('name@acme.com'), false);
  assert.equal(hasUnlimitedDomainSeats('scalepods.co.uk'), false);
  assert.equal(hasUnlimitedDomainSeats('notscalepods.co'), false);
});
