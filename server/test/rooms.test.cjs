const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { io: connect } = require('socket.io-client');

// Exercise real sockets on loopback without accessing any configured project.
process.env.DOTENV_CONFIG_PATH = 'nonexistent-test-env';
process.env.LOG_LEVEL = 'silent';
process.env.NODE_ENV = 'test';
delete process.env.FIREBASE_SERVICE_ACCOUNT;
delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
delete process.env.SENTRY_DSN;
const { io } = require('../src/index');
const { roomStore } = require('../src/services/roomStore');
const livekit = require('../src/services/livekit');

before(async () => {
  io.httpServer.listen(0, '127.0.0.1');
  await once(io.httpServer, 'listening');
});
after(() => io.close());

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function client(t) {
  const socket = connect('http://127.0.0.1:' + io.httpServer.address().port, {
    transports: ['websocket'], reconnection: false,
  });
  t.after(() => socket.disconnect());
  await once(socket, 'connect');
  return socket;
}

async function join(t, roomCode, name) {
  const socket = await client(t);
  const ready = once(socket, 'room-peers');
  socket.emit('join-room', { roomCode, name });
  await ready;
  return socket;
}

test('hosts can request media but cannot activate it remotely', { timeout: 5000 }, async t => {
  const host = await join(t, 'OP8-TEST', 'Host');
  const guest = await join(t, 'OP8-TEST', 'Guest');
  const received = [];
  guest.on('host-control', ({ action }) => received.push(action));
  const done = once(guest, 'room:reaction');
  for (const action of ['unmute', 'camera-on', 'request-unmute', 'request-camera-on']) {
    host.emit('host-control', { targetSocketId: guest.id, action });
    host.emit('host-control-all', { action });
  }
  host.emit('host-control-all', { action: 'mute' });
  host.emit('room:reaction', { emoji: 'ok' });
  await done;
  assert.deepEqual(received, ['request-unmute', 'request-camera-on', 'mute']);
});

test('disconnect during validation cannot leave an offline peer', { timeout: 5000 }, async t => {
  const socket = await client(t);
  const serverSocket = io.sockets.sockets.get(socket.id);
  const started = deferred();
  const validation = deferred();
  t.mock.method(roomStore, 'validateRoom', () => {
    started.resolve();
    return validation.promise;
  });
  socket.emit('join-room', { roomCode: 'AB1-TEST', name: 'Host' });
  await started.promise;
  const disconnected = once(serverSocket, 'disconnect');
  socket.disconnect();
  await disconnected;
  validation.resolve({ valid: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(roomStore.getPeerCount('AB1-TEST'), 0);
});

test('overlapping joins reserve only the first room', { timeout: 5000 }, async t => {
  const socket = await client(t);
  const validation = deferred();
  const check = t.mock.method(roomStore, 'validateRoom', () => validation.promise);
  const rejected = once(socket, 'error');
  const first = { roomCode: 'CD2-TEST', name: 'Host' };
  socket.emit('join-room', first);
  socket.emit('join-room', first);
  socket.emit('join-room', { ...first, roomCode: 'EF3-TEST' });
  assert.equal((await rejected)[0].code, 'ALREADY_IN_ROOM');
  assert.equal(check.mock.callCount(), 1);
  const joined = once(socket, 'room-peers');
  validation.resolve({ valid: true });
  await joined;
  assert.equal(roomStore.getRoomForSocket(socket.id), first.roomCode);
});

test('late joiners receive the current timer after membership is confirmed', { timeout: 5000 }, async t => {
  const host = await client(t);
  const roomCode = 'GH4-TEST';
  const joined = once(host, 'room-peers');
  host.emit('join-room', { roomCode, name: 'Host' });
  await joined;
  const timer = { phase: 'focus', action: 'start', startedAt: Date.now(), duration: 900, remaining: 900 };
  const broadcast = once(host, 'room:timer');
  host.emit('room:timer', timer);
  await broadcast;

  const guest = await client(t);
  const replay = once(guest, 'room:timer');
  guest.emit('join-room', { roomCode, name: 'Guest' });
  assert.deepEqual((await replay)[0], timer);
});

async function requestToken(body) {
  return fetch('http://127.0.0.1:' + io.httpServer.address().port + '/livekit/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('LiveKit ignores a client-supplied host flag', async t => {
  t.mock.method(livekit, 'isLiveKitConfigured', () => true);
  t.mock.method(roomStore, 'validateRoom', async () => ({ valid: true, hostUid: 'owner' }));
  const mint = t.mock.method(livekit, 'createLiveKitToken', async () => 'test-token');
  const response = await requestToken({ roomCode: 'IJ5-TEST', name: 'Guest', isHost: true });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(mint.mock.calls[0].arguments[0].metadata), { isHost: false });
});

test('a database outage blocks both token issuance and presence', { timeout: 5000 }, async t => {
  t.mock.method(require('../src/services/firebase'), 'getFirestore', () => { throw new Error('offline'); });
  t.mock.method(livekit, 'isLiveKitConfigured', () => true);
  const mint = t.mock.method(livekit, 'createLiveKitToken', async () => 'unused');
  const join = { roomCode: 'KL6-TEST', name: 'Guest' };
  const response = await requestToken(join);
  assert.equal(response.status, 503);
  assert.equal(mint.mock.callCount(), 0);
  const socket = await client(t);
  const denied = once(socket, 'error');
  socket.emit('join-room', join);
  assert.equal((await denied)[0].code, 'ROOM_UNAVAILABLE');
  assert.equal(roomStore.getPeerCount(join.roomCode), 0);
});

test('empty rooms persist zero peers and receive a fresh grace period after reuse', async t => {
  const writes = [];
  const doc = { update: async data => writes.push(data) };
  t.mock.method(require('../src/services/firebase'), 'getFirestore', () => ({
    collection: () => ({ doc: () => doc }),
  }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const code = 'QR9-TEST';
  const peer = { uid: 'host', socketId: 'local', name: 'Host', joinedAt: Date.now() };
  roomStore.ensureRoom(code, peer.uid);
  roomStore.addPeer(code, peer);
  await roomStore.flushPresence();
  roomStore.removePeer(peer.socketId);
  await roomStore.flushPresence();
  t.mock.timers.tick(240000);
  roomStore.addPeer(code, peer);
  roomStore.removePeer(peer.socketId);
  await roomStore.flushPresence();
  assert.deepEqual(writes.map(data => data.peerCount), [1, 0, 1, 0]);
  assert.deepEqual(Object.keys(writes.at(-1)).sort(), ['peerCount', 'updatedAt']);
  t.mock.timers.tick(60000);
  assert.equal(roomStore.getHostUid(code), peer.uid);
  t.mock.timers.tick(240000);
  assert.equal(roomStore.getHostUid(code), undefined);
});

test('invalid social events are ignored and only timer fields are relayed', { timeout: 5000 }, async t => {
  const host = await join(t, 'ST0-TEST', 'Host');
  const received = [];
  for (const event of ['room:raise-hand', 'room:reaction', 'room:timer']) {
    host.on(event, data => received.push(data));
    host.emit(event, null);
  }
  host.emit('room:raise-hand', { raised: 'false' });
  host.emit('room:reaction', { emoji: '  ' });
  const timer = { phase: 'idle', action: 'reset', startedAt: 0, duration: 900, remaining: 900 };
  const done = once(host, 'room:timer');
  host.emit('room:timer', { ...timer, extra: 'ignored' });
  await done;
  assert.deepEqual(received, [timer]);
});

test('late arrivals see raised hands until the sender disconnects', { timeout: 5000 }, async t => {
  const roomCode = 'UV1-TEST';
  const host = await join(t, roomCode, 'Host');
  const uid = host.id;
  const raised = once(host, 'room:raise-hand');
  host.emit('room:raise-hand', { raised: true });
  await raised;
  const guest = await client(t);
  const snapshot = once(guest, 'room:hands');
  guest.emit('join-room', { roomCode, name: 'Guest' });
  assert.deepEqual((await snapshot)[0], [{ uid, name: 'Host' }]);
  const lowered = once(guest, 'room:raise-hand');
  host.disconnect();
  assert.deepEqual((await lowered)[0], { socketId: uid, uid, name: 'Host', raised: false });
});

test('timer rejects inconsistent phases and durations before broadcasting', { timeout: 5000 }, async t => {
  const host = await join(t, 'WX2-TEST', 'Host');
  const timer = { phase: 'focus', action: 'start', startedAt: Date.now(), duration: 60, remaining: 60 };
  const received = [];
  host.on('room:timer', state => received.push(state));
  const done = once(host, 'room:reaction');
  for (const invalid of [{ remaining: 61 }, { duration: 61.5 }, { phase: 'idle' },
    { action: 'reset' }, { startedAt: 1.5 }, { duration: 0, remaining: 0 }]) {
    host.emit('room:timer', { ...timer, ...invalid });
  }
  host.emit('room:timer', timer);
  host.emit('room:reaction', { emoji: 'ok' });
  await done;
  assert.deepEqual(received, [timer]);
});

test('timer sync has a separate per-socket budget and resets at the window boundary', { timeout: 5000 }, async t => {
  const host = await join(t, 'YZ3-TEST', 'Host');
  const guest = await join(t, 'YZ3-TEST', 'Guest');
  const now = Date.now();
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const timer = { phase: 'focus', action: 'start', startedAt: now, duration: 60, remaining: 60 };
  const started = once(guest, 'room:timer');
  host.emit('room:timer', timer);
  await started;
  let replies = 0;
  guest.on('room:timer', () => replies++);
  const done = once(guest, 'room:reaction');
  for (let i = 0; i < 12; i++) guest.emit('room:timer-sync');
  guest.emit('room:reaction', { emoji: 'ok' });
  await done;
  assert.equal(replies, 10);
  const separate = once(host, 'room:timer');
  host.emit('room:timer-sync');
  await separate;
  clock += 60000;
  const reset = once(guest, 'room:timer');
  guest.emit('room:timer-sync');
  await reset;
  assert.equal(replies, 11);
});

test('production without Firebase refuses development identities on both transports', { timeout: 5000 }, async t => {
  process.env.NODE_ENV = 'production';
  t.after(() => { process.env.NODE_ENV = 'test'; });
  const response = await requestToken({ roomCode: 'AA1-TEST', name: 'Guest' });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'AUTH_UNAVAILABLE');
  const socket = connect('http://127.0.0.1:' + io.httpServer.address().port, { reconnection: false });
  t.after(() => socket.disconnect());
  const [error] = await once(socket, 'connect_error');
  assert.match(error.message, /Authentication unavailable/);
});

test('relay requests do not reach the credential provider when production auth is unavailable', async t => {
  process.env.NODE_ENV = 'production';
  t.after(() => { process.env.NODE_ENV = 'test'; });
  const relay = t.mock.method(require('../src/services/turn'), 'getIceServers', async () => []);
  const response = await fetch('http://127.0.0.1:' + io.httpServer.address().port + '/ice-servers');
  assert.equal(response.status, 503);
  assert.equal(relay.mock.callCount(), 0);
});

test('credential responses prohibit caching even on error', async t => {
  t.mock.method(require('../src/services/turn'), 'getIceServers', async () => []);
  const ice = await fetch('http://127.0.0.1:' + io.httpServer.address().port + '/ice-servers');
  const token = await requestToken({});
  for (const response of [ice, token]) {
    assert.match(response.headers.get('cache-control'), /no-store/);
  }
});

test('JSON parsing failures return only the public error code', async () => {
  for (const [body, status, error] of [['{"private":', 400, 'INVALID_JSON'],
    [JSON.stringify({ name: 'x'.repeat(11000) }), 413, 'BODY_TOO_LARGE']]) {
    const response = await fetch('http://127.0.0.1:' + io.httpServer.address().port + '/livekit/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    });
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
  }
});

test('full rooms deny new video tokens but allow a signal-connected peer to refresh', async t => {
  t.mock.method(livekit, 'isLiveKitConfigured', () => true);
  const mint = t.mock.method(livekit, 'createLiveKitToken', async () => 'test');
  t.mock.method(roomStore, 'isRoomFull', () => true);
  const body = { roomCode: 'AB7-FULL', name: 'Visitor' };
  const denied = await requestToken(body);
  assert.equal(denied.status, 409);
  assert.equal(mint.mock.callCount(), 0);
  t.mock.method(roomStore, 'getPeerByUid', () => ({}));
  assert.equal((await requestToken(body)).status, 200);
  assert.equal(mint.mock.callCount(), 1);
});

test('an inactive room cannot be reopened by ordinary join validation', async t => {
  const snapshot = { exists: true, data: () => ({ hostUid: 'owner', isActive: false }) };
  const doc = { get: async () => snapshot };
  t.mock.method(require('../src/services/firebase'), 'getFirestore', () => ({
    collection: () => ({ doc: () => doc }),
  }));
  const result = await roomStore.validateRoom('CC1-TEST');
  assert.equal(result.valid, false);
  assert.equal(result.code, 'ROOM_NOT_FOUND');
});

test('presence drain waits for the final write after a burst of disconnects', async t => {
  const gate = deferred();
  const counts = [];
  const doc = { update: data => { counts.push(data.peerCount); return gate.promise; } };
  t.mock.method(require('../src/services/firebase'), 'getFirestore', () => ({
    collection: () => ({ doc: () => doc }),
  }));
  const code = 'DD2-TEST';
  roomStore.ensureRoom(code, 'owner');
  for (const id of ['one', 'two']) roomStore.addPeer(code, { socketId: id, uid: id, name: id });
  roomStore.removePeer('one');
  roomStore.removePeer('two');
  assert.deepEqual(counts, [1]);
  gate.resolve();
  await roomStore.flushPresence();
  assert.deepEqual(counts, [1, 0]);
});

test('missing configuration fails readiness but not liveness', async t => {
  const base = 'http://127.0.0.1:' + io.httpServer.address().port;
  assert.equal((await fetch(base + '/health')).status, 200);
  assert.equal((await fetch(base + '/ready')).status, 503);
  t.mock.method(livekit, 'isLiveKitConfigured', () => true);
  t.mock.method(require('../src/services/firebase'), 'getFirestore', () => ({}));
  assert.equal((await fetch(base + '/ready')).status, 200);
});

test('invalid Firebase configuration is rejected without passing secrets to the logger', t => {
  const { initFirebase, getFirestore } = require('../src/services/firebase');
  const log = t.mock.method(require('../src/utils/logger').logger, 'error', () => {});
  t.after(() => { delete process.env.FIREBASE_SERVICE_ACCOUNT; });
  for (const input of ['null', '[]', 'secret-fragment', '{"secret-fragment":"bad"}']) {
    process.env.FIREBASE_SERVICE_ACCOUNT = input;
    initFirebase();
    assert.equal(getFirestore(), null);
  }
  assert.equal(log.mock.callCount(), 4);
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map(call => call.arguments)), /secret-fragment/);
});

test('production requires Firestore even when credentials are missing', async () => {
  process.env.NODE_ENV = 'production';
  try {
    assert.equal((await roomStore.validateRoom('MN7-TEST')).code, 'ROOM_UNAVAILABLE');
  } finally {
    process.env.NODE_ENV = 'test';
  }
});
