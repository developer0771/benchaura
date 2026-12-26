const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node').register({ skipProject: true, compilerOptions: { module: 'CommonJS' } });
const { useRoomStore: store } = require('../src/store/useRoomStore');

beforeEach(() => store.getState().reset());

test('reaction bursts retain only the latest ten overlays', () => {
  const room = store.getState();
  for (let i = 0; i < 50; i++) room.pushReaction({ id: String(i) });
  assert.equal(store.getState().reactions.length, 10);
  assert.equal(store.getState().reactions[0].id, '40');
  room.expireReaction('49');
  assert.equal(store.getState().reactions.length, 9);
});

test('a departing participant leaves no pin, hand, reaction or speaker history', () => {
  const room = store.getState();
  room.addPeer({ identity: 'a', socketId: 'a' });
  room.pinIdentity('a');
  room.pushSpeakers(['a', 'b']);
  room.setPeerHand('a', 'A', true);
  room.pushReaction({ id: '1', socketId: 'a' });
  room.pushReaction({ id: '2', socketId: 'b' });
  room.removePeer('a');
  const state = store.getState();
  assert.equal(state.pinnedIdentity, null);
  assert.deepEqual(state.lastSpeakers, ['b']);
  assert.equal(state.raisedHands.size, 0);
  assert.deepEqual(state.reactions.map(r => r.id), ['2']);
});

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
