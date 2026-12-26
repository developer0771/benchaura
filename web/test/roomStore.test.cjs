const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node').register({ skipProject: true, compilerOptions: { module: 'CommonJS' } });
const { useRoomStore: store } = require('../src/store/useRoomStore');

beforeEach(() => store.getState().reset());

test('speaker updates notify once and retain unaffected participant objects', t => {
  const { addPeer, setActiveSpeakers } = store.getState();
  for (const id of ['a', 'b', 'c']) addPeer({ identity: id, socketId: id, isSpeaking: false });
  const original = store.getState().peers;
  let updates = 0;
  t.after(store.subscribe(() => updates++));
  setActiveSpeakers(new Set(['a', 'b']));
  setActiveSpeakers(new Set(['b', 'a']));
  assert.equal(updates, 1);
  assert.equal(original.get('a').isSpeaking, false);
  assert.equal(store.getState().peers.get('a').isSpeaking, true);
  assert.equal(store.getState().peers.get('c'), original.get('c'));
  setActiveSpeakers(new Set());
  assert.equal(store.getState().peers.get('b').isSpeaking, false);
});
