const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node').register({ skipProject: true, compilerOptions: { module: 'CommonJS' } });
const { parseInvite } = require('../src/lib/utils');
const origin = 'https://study.example';

test('room invitations accept raw codes and local invite or room URLs', () => {
  for (const input of [' cs4-ab2x ', 'CS4AB2X', 'CS4 AB2X',
    origin + '/join?room=cs4-ab2x', origin + '/room/CS4-AB2X']) {
    assert.equal(parseInvite(input, origin), 'CS4-AB2X');
  }
});

test('reject ambiguous, foreign, or overlong invitations instead of truncating', () => {
  for (const input of ['CS4-AB2X1', 'https://other.example/join?room=CS4-AB2X',
    origin + '/join?room=CS4-AB2X&room=AB1-ABCD', 'https://', origin + '/room/CS4-AB2X/foo']) {
    assert.equal(parseInvite(input, origin), null);
  }
});
