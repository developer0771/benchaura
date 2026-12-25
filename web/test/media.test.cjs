const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node').register({ skipProject: true, compilerOptions: { module: 'CommonJS' } });
const { acquireMedia } = require('../src/lib/acquireMedia');

const track = () => ({ stop: mock.fn() });
const denied = async () => { throw new Error('denied'); };

test('microphone denial never starts a camera request', async () => {
  const camera = mock.fn(async () => track());
  await assert.rejects(acquireMedia(denied, camera, () => true, mock.fn()), /denied/);
  assert.equal(camera.mock.callCount(), 0);
});

test('camera denial keeps the original audio track without requesting another', async () => {
  const audio = track();
  const mic = mock.fn(async () => audio);
  const result = await acquireMedia(mic, denied, () => true, mock.fn());
  assert.deepEqual(result, { audio, video: null });
  assert.equal(mic.mock.callCount(), 1);
  assert.equal(audio.stop.mock.callCount(), 0);
});

test('leaving during microphone permission stops the track and skips the camera', async () => {
  const audio = track();
  const camera = mock.fn();
  assert.equal(await acquireMedia(async () => audio, camera, () => false, mock.fn()), null);
  assert.equal(audio.stop.mock.callCount(), 1);
  assert.equal(camera.mock.callCount(), 0);
});

test('leaving during camera permission releases both tracks', async () => {
  const audio = track();
  const video = track();
  let active = true;
  const result = await acquireMedia(async () => audio, async () => {
    active = false;
    return video;
  }, () => active, mic => assert.equal(mic, audio));
  assert.equal(result, null);
  assert.equal(audio.stop.mock.callCount(), 1);
  assert.equal(video.stop.mock.callCount(), 1);
});
