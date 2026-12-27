const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node').register({ skipProject: true, compilerOptions: { module: 'CommonJS', lib: ['esnext', 'dom'] } });
const { parseInvite } = require('../src/lib/utils');
const origin = 'https://study.example';

test('chat times support Firestore timestamps and ignore uncommitted or corrupt dates', () => {
  const { formatChatTime } = require('../src/lib/utils');
  const date = new Date(2026, 2, 2, 9, 7);
  assert.equal(formatChatTime({ seconds: date.getTime() / 1000 }), '09:07');
  for (const value of [null, new Date(NaN), { seconds: Infinity }, { seconds: '1' }]) {
    assert.equal(formatChatTime(value), '');
  }
});

test('avatar initials trim names and preserve combining characters', () => {
  const { getInitials } = require('../src/lib/utils');
  assert.equal(getInitials('  priya '), 'PR');
  assert.equal(getInitials('e\u0301mile Durand'), 'ÉD');
  assert.equal(getInitials('𐐀 Lee'), '𐐀L');
  assert.equal(getInitials('  '), '?');
});

test('elapsed call time crosses an hour and never renders invalid seconds', () => {
  const { formatTime } = require('../src/lib/utils');
  assert.equal(formatTime(3599.9), '59:59');
  assert.equal(formatTime(3600), '01:00:00');
  assert.equal(formatTime(90061), '25:01:01');
  assert.equal(formatTime(-2), '00:00');
  assert.equal(formatTime(NaN), '00:00');
});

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
