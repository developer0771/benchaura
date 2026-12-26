const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node').register({ skipProject: true, compilerOptions: { module: 'CommonJS' } });
const { resume, secondsLeft } = require('../src/lib/timer');
const timer = { action: 'start', phase: 'focus', duration: 1500, remaining: 1500, startedAt: 10000 };

test('countdown preserves the last fractional second and bounds clock skew', () => {
  assert.equal(secondsLeft(timer, 0), 1500);
  assert.equal(secondsLeft(timer, 1509999), 1);
  assert.equal(secondsLeft(timer, 1510000), 0);
  assert.equal(secondsLeft(timer, 1600000), 0);
});

test('a pause preserves the original duration and elapsed progress', () => {
  const paused = { ...timer, action: 'pause', remaining: 900 };
  assert.equal(secondsLeft(paused, 9000000), 900);
  const resumed = resume(paused, 9000000);
  assert.equal(resumed.duration, 1500);
  assert.equal(secondsLeft(resumed, 9000000), 900);
  assert.equal(secondsLeft(resumed, 9020000), 880);
});

test('restarting a completed break repeats the selected preset', () => {
  const expired = { ...timer, phase: 'break', duration: 300, remaining: 80 };
  const restarted = resume(expired, 9000000);
  assert.equal(restarted.phase, 'break');
  assert.equal(secondsLeft(restarted, 9000000), 300);
});
