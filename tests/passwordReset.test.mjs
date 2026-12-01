import test from 'node:test';
import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';

import { hashPassword, hashResetToken } from '../server/passwordReset.js';

test('hashResetToken is deterministic only for the same secret and token', () => {
  const env = { PASSWORD_RESET_SECRET: 'unit-test-secret' };
  const first = hashResetToken('reset-token', env);
  const same = hashResetToken('reset-token', env);
  const otherSecret = hashResetToken('reset-token', { PASSWORD_RESET_SECRET: 'different-secret' });
  const otherToken = hashResetToken('another-token', env);

  assert.equal(first, same);
  assert.notEqual(first, otherSecret);
  assert.notEqual(first, otherToken);
  assert.match(first, /^[a-f0-9]{64}$/);
});

test('hashPassword emits the PBKDF2 format used by the browser verifier', () => {
  const password = 'new-password-123';
  const stored = hashPassword(password);
  const [algorithm, iterations, saltHex, hashHex] = stored.split(':');

  assert.equal(algorithm, 'pbkdf2');
  assert.equal(iterations, '100000');
  assert.equal(Buffer.from(saltHex, 'hex').length, 16);

  const expected = pbkdf2Sync(
    password,
    Buffer.from(saltHex, 'hex'),
    Number(iterations),
    32,
    'sha256'
  ).toString('hex');
  assert.equal(hashHex, expected);
});
