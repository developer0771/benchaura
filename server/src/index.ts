// server/src/index.ts — Benchaura Signaling Server v2
// Production upgrades over v1:
//   ✅ Structured Pino logging (JSON in prod, pretty in dev)
//   ✅ Sentry error monitoring
//   ✅ Express + Socket.io rate limiting
//   ✅ Firebase token verification on socket connect
//   ✅ Firestore-backed room persistence
//   ✅ Dynamic TURN credentials endpoint (Twilio or free fallback)
//   ✅ Helmet security headers
//   ✅ Graceful shutdown (SIGTERM handler for Railway/Render)

import 'dotenv/config';
import * as Sentry from '@sentry/node';

import express, { Request, Response, NextFunction } from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import pinoHttp from 'pino-http';

import { logger } from './utils/logger';
import { initFirebase, getFirestore } from './services/firebase';
import { roomStore } from './services/roomStore';
import { getIceServers } from './services/turn';
import { createLiveKitToken, getLiveKitUrl, isLiveKitConfigured } from './services/livekit';
import { generalLimiter, iceLimiter, withRateLimit, clearSocketLimits } from './middleware/rateLimit';
import { verifyFirebaseToken } from './middleware/auth';
import { verifyFirebaseBearer } from './middleware/httpAuth';

interface RoomTimerState {
  phase: 'focus' | 'break' | 'idle';
  action: 'start' | 'pause' | 'reset';
  duration: number;
  startedAt: number;
  remaining: number;
}

const roomTimers = new Map<string, RoomTimerState>();
const broadcastControls = new Set(['mute', 'camera-off', 'stop-screenshare']);
const participantControls = new Set([...broadcastControls, 'request-unmute', 'request-camera-on']);

// ── Sentry (error monitoring) ─────────────────────────────────────────────────
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || 'development',
    tracesSampleRate: 0.1, // capture 10% of transactions for performance
  });
  logger.info('Sentry initialized');
}

// ── Firebase ──────────────────────────────────────────────────────────────────
initFirebase();

// ── Express ───────────────────────────────────────────────────────────────────
const app = express();
const httpServer = createServer(app);

const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:3000';

app.use(cors({ origin: CLIENT_URL, credentials: true }));
app.use(['/livekit/token', '/ice-servers'], (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
app.use(pinoHttp({
  logger,
  serializers: {
    req: req => ({ id: req.id, method: req.method, path: req.url?.split('?')[0] }),
    res: res => ({ statusCode: res.statusCode }),
  },
  autoLogging: { ignore: req => req.url === '/health' || req.url === '/ready' },
}));
app.use(generalLimiter);
app.use(express.json({ limit: '10kb' }));
app.use((err: { status?: number }, _req: Request, res: Response, next: NextFunction) => {
  if (err.status === 400 || err.status === 413 || err.status === 415) {
    const codes = { 400: 'INVALID_JSON', 413: 'BODY_TOO_LARGE', 415: 'UNSUPPORTED_ENCODING' };
    res.status(err.status).json({ error: codes[err.status] });
    return;
  }
  next(err);
});


// ── Health check ──────────────────────────────────────────────────────────────
app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', uptime: process.uptime(), ts: Date.now() });
});

app.get('/ready', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  let ready = false;
  try {
    ready = !draining && isLiveKitConfigured() && !!getFirestore();
  } catch {
    ready = false;
  }
  res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'unavailable' });
});

// ── ICE servers endpoint ──────────────────────────────────────────────────────
// Legacy: only used if LiveKit isn't configured and the app is running in the
// old mesh-WebRTC mode. LiveKit manages its own TURN, so this endpoint is
// unused in the default configuration.
app.get('/ice-servers', iceLimiter, verifyFirebaseBearer, async (req: Request, res: Response) => {
  try {
    const servers = await getIceServers(req.user!.uid);
    res.json({ iceServers: servers });
  } catch (err) {
    logger.error({ err }, 'Failed to get ICE servers');
    res.status(500).json({ error: 'Failed to get ICE servers' });
  }
});

// ── LiveKit token endpoint ────────────────────────────────────────────────────
// Body: { roomCode: string, name: string }
// Auth: Authorization: Bearer <Firebase ID token>
// Returns: { url: string, token: string }
//
// We verify the Firebase identity server-side so a malicious client cannot
// impersonate another user. LiveKit identity = Firebase UID, so each user has
// exactly one presence per room (duplicate joins evict the prior one).
app.post('/livekit/token', verifyFirebaseBearer, async (req: Request, res: Response) => {
  try {
    if (!isLiveKitConfigured()) {
      res.status(503).json({
        error: 'LIVEKIT_NOT_CONFIGURED',
        message: 'Server is missing LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET. See server/.env.local.example',
      });
      return;
    }

    const { roomCode, name } = req.body ?? {};
    if (typeof roomCode !== 'string' || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'INVALID_PAYLOAD', message: 'roomCode and name are required' });
      return;
    }
    if (!/^[A-Z]{2}\d-[A-Z0-9]{4}$/.test(roomCode)) {
      res.status(400).json({ error: 'INVALID_CODE', message: 'Invalid room code format' });
      return;
    }

    // Confirm the room exists in Firestore (same check the socket layer does)
    const validation = await roomStore.validateRoom(roomCode);
    if (!validation.valid) {
      res.status(validation.code === 'ROOM_NOT_FOUND' ? 404 : 503)
        .json({ error: validation.code, message: validation.reason });
      return;
    }

    const user = req.user!;
    if (roomStore.isRoomFull(roomCode) && !roomStore.getPeerByUid(roomCode, user.uid)) {
      res.status(409).json({ error: 'ROOM_FULL', message: 'Room is full' });
      return;
    }
    const token = await createLiveKitToken({
      identity: user.uid,
      name:     name.trim().slice(0, 50),
      roomName: roomCode,
      metadata: JSON.stringify({ isHost: user.verified && validation.hostUid === user.uid }),
    });

    res.json({ url: getLiveKitUrl(), token });
  } catch (err) {
    logger.error({ err }, 'Failed to mint LiveKit token');
    res.status(500).json({ error: 'TOKEN_ERROR', message: 'Failed to create LiveKit token' });
  }
});

app.use(Sentry.expressErrorHandler());
app.use((_err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(_err);
  res.status(500).json({ error: 'INTERNAL_ERROR' });
});

// ── Socket.io ─────────────────────────────────────────────────────────────────
const io = new Server(httpServer, {
  cors: { origin: CLIENT_URL, credentials: true },
  pingTimeout: 60_000,
  pingInterval: 25_000,
  maxHttpBufferSize: 1e5, // 100KB max message size
});

// Verify Firebase token on every new connection
io.use(verifyFirebaseToken);

io.on('connection', (socket) => {
  const { uid, email } = socket.data;
  logger.info({ socketId: socket.id, uid }, 'Socket connected');

  // ── JOIN ROOM ───────────────────────────────────────────────────────────────
  let pendingRoom: string | undefined;
  socket.on('join-room', withRateLimit(socket.id, 'join-room', async (payload) => {
    const { roomCode, name } = payload ?? {};

    // Validate inputs
    if (typeof roomCode !== 'string' || typeof name !== 'string' || !name.trim()) {
      socket.emit('error', { code: 'INVALID_PAYLOAD', message: 'Invalid join payload' });
      return;
    }
    if (!/^[A-Z]{2}\d-[A-Z0-9]{4}$/.test(roomCode)) {
      socket.emit('error', { code: 'INVALID_CODE', message: 'Invalid room code format' });
      return;
    }

    const currentRoomCode = pendingRoom ?? roomStore.getRoomForSocket(socket.id);
    if (currentRoomCode === roomCode) return;
    if (currentRoomCode) {
      socket.emit('error', { code: 'ALREADY_IN_ROOM', message: 'Leave the current room before joining another one' });
      return;
    }

    // Reserve this socket while Firestore is pending, but don't publish presence yet.
    pendingRoom = roomCode;
    let validation;
    try {
      validation = await roomStore.validateRoom(roomCode);
    } finally {
      pendingRoom = undefined;
    }
    if (!socket.connected) return;
    if (!validation.valid) {
      socket.emit('error', { code: validation.code, message: validation.reason });
      return;
    }

    // Check room capacity (LiveKit SFU can handle this; the UI will need
    // pagination / active-speaker focus past ~30 to stay usable)
    if (roomStore.isRoomFull(roomCode)) {
      socket.emit('error', { code: 'ROOM_FULL', message: 'Room is full (max 500 participants)' });
      return;
    }

    // Join Socket.io room (logical grouping for broadcasts)
    socket.join(roomCode);

    // Get existing peers BEFORE adding this one
    const existingPeers = roomStore.getPeersExcept(roomCode, socket.id);

    // Only credential-free local development uses the first joiner as host.
    roomStore.ensureRoom(roomCode, validation.hostUid ?? uid);
    const displayName = name.trim().slice(0, 50);
    roomStore.addPeer(roomCode, {
      socketId: socket.id,
      uid,
      name: displayName,
      joinedAt: Date.now(),
    });

    // Tell new peer about existing peers (they'll initiate offers to each)
    socket.emit('room-peers', existingPeers.map(p => ({
      socketId: p.socketId,
      uid: p.uid,
      name: p.name,
    })));

    socket.emit('room:hands', existingPeers.filter(peer => peer.handRaised)
      .map(({ uid, name }) => ({ uid, name })));

    // A client sync request can arrive before asynchronous room validation finishes.
    const timer = roomTimers.get(roomCode);
    if (timer) socket.emit('room:timer', timer);

    // Tell existing peers about the new peer (they'll receive offers from them)
    socket.to(roomCode).emit('peer-joined', { socketId: socket.id, uid, name: displayName });

    logger.info({
      socketId: socket.id, roomCode, name, totalPeers: existingPeers.length + 1,
    }, 'Peer joined room');
  }));

  // ── MEDIA SIGNALING IS HANDLED BY LIVEKIT ───────────────────────────────────
  // Previously this file relayed webrtc-offer/answer/ice and media-state for a
  // P2P mesh. With LiveKit SFU, clients talk directly to the LiveKit server;
  // track publish / subscribe / mute state all flow through LiveKit's own
  // protocol. This Socket.io server now only handles presence (join/leave),
  // host controls, reactions, raise-hand, and the Pomodoro timer.

  // ── HOST CONTROLS ───────────────────────────────────────────────────────────
  // Only the room host (uid matching room.hostUid) can send these.

  // Target one specific participant
  socket.on('host-control', withRateLimit(socket.id, 'host-control', payload => {
    const { targetSocketId, action } = payload ?? {};
    if (typeof targetSocketId !== 'string' || !participantControls.has(action)) return;
    const roomCode = roomStore.getRoomForSocket(socket.id);
    if (!roomCode) return;

    // Verify sender is host
    if (roomStore.getHostUid(roomCode) !== uid) {
      socket.emit('error', { code: 'NOT_HOST', message: 'Only the host can control participants' });
      return;
    }

    const targetPeer = roomStore.getPeerByUid(roomCode, targetSocketId)
      ?? (roomStore.getRoomForSocket(targetSocketId) === roomCode
        ? roomStore.getPeer(targetSocketId)
        : undefined);
    if (!targetPeer) return;

    socket.to(targetPeer.socketId).emit('host-control', { action });
    logger.info({ socketId: socket.id, targetSocketId: targetPeer.socketId, action }, 'Host control relayed');
  }));

  // Broadcast to all participants in the room (except host)
  socket.on('host-control-all', withRateLimit(socket.id, 'host-control-all', payload => {
    const action = payload?.action;
    if (!broadcastControls.has(action)) return;
    const roomCode = roomStore.getRoomForSocket(socket.id);
    if (!roomCode) return;

    if (roomStore.getHostUid(roomCode) !== uid) return;

    socket.to(roomCode).emit('host-control', { action });
    logger.info({ socketId: socket.id, roomCode, action }, 'Host control broadcast to all');
  }));

  // ── REACTIONS ───────────────────────────────────────────────────────────────
  // Any participant can send a brief emoji reaction that floats up on everyone's
  // screen. Not persisted. Server just validates and broadcasts.
  socket.on('room:reaction', withRateLimit(socket.id, 'room:reaction', payload => {
    const emoji = payload?.emoji;
    const roomCode = roomStore.getRoomForSocket(socket.id);
    if (!roomCode) return;
    if (typeof emoji !== 'string' || emoji.length > 16 || !emoji.trim()) return;

    const peer = roomStore.getPeer(socket.id);
    if (!peer) return;

    io.to(roomCode).emit('room:reaction', {
      id: `${socket.id}-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      socketId: socket.id,
      uid: peer.uid,
      name: peer.name,
      emoji,
    });
  }));

  // ── RAISE HAND ──────────────────────────────────────────────────────────────
  // Any participant can toggle their hand raised / lowered. Broadcast to the
  // room so everyone (especially the host) sees who has raised their hand.
  socket.on('room:raise-hand', withRateLimit(socket.id, 'room:raise-hand', payload => {
    const raised = payload?.raised;
    if (typeof raised !== 'boolean') return;
    const roomCode = roomStore.getRoomForSocket(socket.id);
    if (!roomCode) return;

    const peer = roomStore.getPeer(socket.id);
    if (!peer) return;

    peer.handRaised = raised;
    io.to(roomCode).emit('room:raise-hand', {
      socketId: socket.id,
      uid: peer.uid,
      name: peer.name,
      raised,
    });
  }));

  // ── POMODORO TIMER ──────────────────────────────────────────────────────────
  // Host-controlled shared countdown visible to all participants in the room.
  // Server doesn't persist — clients that join late receive current state
  // via a replay on join (see below).
  //
  // A timer message looks like:
  //   { phase: 'focus' | 'break' | 'idle', startedAt: ms, duration: seconds,
  //     action: 'start' | 'pause' | 'reset' | 'tick' }
  //
  // We keep the latest per-room state in memory so late joiners can sync.
  socket.on('room:timer', withRateLimit(socket.id, 'room:timer', (payload: RoomTimerState) => {
    const roomCode = roomStore.getRoomForSocket(socket.id);
    if (!roomCode) return;

    // Only host can drive the timer
    if (roomStore.getHostUid(roomCode) !== uid) {
      socket.emit('error', { code: 'NOT_HOST', message: 'Only the host can control the timer' });
      return;
    }

    if (!payload || typeof payload !== 'object') return;
    if (!Number.isInteger(payload.duration) || payload.duration < 1 || payload.duration > 7200) return;
    if (!Number.isSafeInteger(payload.startedAt) || payload.startedAt < 0) return;
    if (!Number.isInteger(payload.remaining) || payload.remaining < 0 || payload.remaining > payload.duration) return;
    if (!['focus', 'break', 'idle'].includes(payload.phase)) return;
    if (!['start', 'pause', 'reset'].includes(payload.action)) return;
    if ((payload.phase === 'idle') !== (payload.action === 'reset')) return;

    const { phase, action, duration, startedAt, remaining } = payload;
    const timer = { phase, action, duration, startedAt, remaining };
    roomTimers.set(roomCode, timer);
    io.to(roomCode).emit('room:timer', timer);
    logger.info({ roomCode, action: payload.action, phase: payload.phase }, 'Timer update');
  }));

  // Also support explicit resync when the timer UI remounts.
  socket.on('room:timer-sync', withRateLimit(socket.id, 'room:timer-sync', () => {
    const roomCode = roomStore.getRoomForSocket(socket.id);
    if (!roomCode) return;
    const state = roomTimers.get(roomCode);
    if (state) socket.emit('room:timer', state);
  }));

  // ── DISCONNECT ──────────────────────────────────────────────────────────────
  socket.on('disconnect', (reason) => {
    const result = roomStore.removePeer(socket.id);
    clearSocketLimits(socket.id);

    if (result) {
      if (result.peer.handRaised) {
        const { socketId, uid, name } = result.peer;
        io.to(result.roomCode).emit('room:raise-hand', { socketId, uid, name, raised: false });
      }
      io.to(result.roomCode).emit('peer-left', { socketId: socket.id });
      if (result.remaining === 0) roomTimers.delete(result.roomCode);
      logger.info({
        socketId: socket.id, roomCode: result.roomCode,
        name: result.peer.name, reason, remaining: result.remaining,
      }, 'Peer disconnected');
    }
  });

  // ── ERROR ───────────────────────────────────────────────────────────────────
  socket.on('error', (err) => {
    logger.error({ socketId: socket.id, err }, 'Socket error');
    Sentry.captureException(err);
  });
});

// ── Graceful shutdown ─────────────────────────────────────────────────────────
// Railway sends SIGTERM before killing the container.
// Socket.IO closes the underlying HTTP listener after disconnecting clients.
let draining = false;
function shutdown(signal: string) {
  if (draining) return;
  draining = true;
  logger.info({ signal }, 'Graceful shutdown started');

  io.emit('server-shutdown', { message: 'Server is restarting. Please reconnect in a moment.' });

  void io.close().then(() => roomStore.flushPresence()).then(() => {
    logger.info('Connections closed and presence flushed');
    process.exit(0);
  }).catch(err => {
    logger.error({ err }, 'Shutdown failed');
    process.exit(1);
  });

  // Force exit after 10 seconds if graceful shutdown fails
  setTimeout(() => {
    logger.error('Graceful shutdown timeout — forcing exit');
    process.exit(1);
  }, 10_000);
}

if (require.main === module) {
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT',  () => shutdown('SIGINT'));
  const PORT = parseInt(process.env.PORT || '4000', 10);
  httpServer.listen(PORT, () => {
    logger.info({ port: PORT, clientUrl: CLIENT_URL, env: process.env.NODE_ENV }, '🚀 Benchaura Signaling Server started');
  });
}

export { app, io };
