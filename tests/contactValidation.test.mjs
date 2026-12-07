import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateEmailFormat,
  validatePhoneNumber,
} from '../src/lib/contactValidation.mjs';

test('validateEmailFormat accepts valid Gmail and corporate addresses', () => {
  for (const valid of [
    'user@gmail.com',
    'accounts.payable+india@acme.co.in',
    'billing@company.io',
  ]) {
    const res = validateEmailFormat(valid);
    assert.equal(res.isValid, true, `expected ${valid} to be valid`);
  }
});

test('validateEmailFormat rejects malformed emails', () => {
  for (const invalid of [
    '',
    'not-an-email',
    'user@',
    '@gmail.com',
    'user@gmail',
    'user@gmail.c',
    'user..name@gmail.com',
    'user@gmail..com',
    'user name@gmail.com',
    '.user@gmail.com',
  ]) {
    const res = validateEmailFormat(invalid);
    assert.equal(res.isValid, false, `expected "${invalid}" to be invalid`);
    assert.ok(res.error);
  }
});

test('validatePhoneNumber accepts valid international and local numbers', () => {
  for (const valid of [
    '+1 415 555 0100',
    '+44 20 7946 0958',
    '+971 50 123 4567',
    '+65 9123 4567',
    '+91 98765 43210',
    '+919876543210',
    '9876543210',
    '(415) 555-0100',
  ]) {
    const res = validatePhoneNumber(valid);
    assert.equal(res.isValid, true, `expected "${valid}" to be valid`);
  }
});

test('validatePhoneNumber rejects invalid lengths, characters, zeros, and malformed prefixes', () => {
  for (const invalid of [
    '',
    '12345',
    '987654321',
    '+91 98765',
    '+0 9876543210',
    '98765abc10',
    '0000000000',
    '1234567890123456',
    '+12-345+',
  ]) {
    const res = validatePhoneNumber(invalid);
    assert.equal(res.isValid, false, `expected "${invalid}" to be invalid`);
    assert.ok(res.error);
  }
});
