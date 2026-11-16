const test = require('node:test');
const assert = require('node:assert/strict');
const { encryptInvitationToken, decryptInvitationToken } = require('../src/utils/invitation-token');

test('legacy group invitation can be revealed repeatedly without plaintext storage', () => {
  const token = 'permanent-legacy-group-token';
  const encrypted = encryptInvitationToken(token);
  assert.notEqual(encrypted, token);
  assert.equal(encrypted.includes(token), false);
  assert.equal(decryptInvitationToken(encrypted), token);
});

test('legacy group invitation ciphertext is authenticated', () => {
  const encrypted = encryptInvitationToken('permanent-legacy-group-token');
  assert.throws(() => decryptInvitationToken(`${encrypted.slice(0, -1)}x`));
});
