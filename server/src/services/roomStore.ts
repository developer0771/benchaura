// server/src/services/roomStore.ts
// Two-layer room storage:
//   Layer 1 — In-memory Map (fast, per-instance, for active socket routing)
//   Layer 2 — Firestore (persistent, survives restarts, shared across instances)
//
// WHY BOTH:
//   Socket routing (who is in which room) must be fast — O(1) in memory.
//   Room metadata (hostUid, createdAt, participant list) must survive crashes.
//   Firestore writes are async and non-blocking for the critical path.

import { getFirestore } from './firebase';
import { logger, roomLogger } from '../utils/logger';

export interface Peer {
  socketId: string;
  uid: string;
  name: string;
  joinedAt: number;
  handRaised?: boolean;
}

export interface RoomState {
  code: string;
  hostUid: string;
  peers: Map<string, Peer>;  // socketId → Peer
  eviction?: NodeJS.Timeout;
  createdAt: number;
  isActive: boolean;
}

type RoomValidation =
  | { valid: true; hostUid?: string }
  | { valid: false; code: 'ROOM_NOT_FOUND' | 'ROOM_UNAVAILABLE'; reason: string };

class RoomStore {
  // In-memory: active room state for socket routing
  private rooms = new Map<string, RoomState>();
  // Reverse index: socketId → roomCode (for fast disconnect lookup)
  private socketToRoom = new Map<string, string>();

  // ── Write room to Firestore (non-blocking) ───────────────────────────────
  private pending = new Map<string, Promise<void>>();
  private dirty = new Set<string>();

  private persistRoom(roomCode: string) {
    if (this.pending.has(roomCode)) {
      this.dirty.add(roomCode);
      return;
    }
    const writing = this.writePresence(roomCode).finally(() => {
      this.pending.delete(roomCode);
      if (this.dirty.delete(roomCode)) this.persistRoom(roomCode);
    });
    this.pending.set(roomCode, writing);
  }

  async flushPresence() {
    while (this.pending.size) await Promise.all(this.pending.values());
  }

  private async writePresence(roomCode: string) {
    const room = this.rooms.get(roomCode);
    if (!room) return;

    try {
      const db = getFirestore();
      if (!db) return;
      await db.collection('rooms').doc(roomCode).update({
        peerCount: room.peers.size,
        updatedAt: Date.now(),
      });
    } catch (err) {
      logger.error({ err, roomCode }, 'Failed to persist room to Firestore');
    }
  }

  // ── Validate room exists in Firestore before joining ────────────────────
  // Returns hostUid so the server can authoritatively identify the room host
  // even after a server restart (in-memory state is lost).
  async validateRoom(roomCode: string): Promise<RoomValidation> {
    const unavailable = { valid: false, code: 'ROOM_UNAVAILABLE', reason: 'Cannot verify room. Please retry.' } as const;
    try {
      const db = getFirestore();
      if (!db) return process.env.NODE_ENV === 'production' ? unavailable : { valid: true };
      const snap = await db.collection('rooms').doc(roomCode).get();
      if (!snap.exists) return { valid: false, code: 'ROOM_NOT_FOUND', reason: 'Room not found' };
      const data = snap.data();
      if (data?.isActive === false) return { valid: false, code: 'ROOM_NOT_FOUND', reason: 'Room closed' };
      const hostUid = data?.hostUid;
      if (typeof hostUid !== 'string' || !hostUid.trim()) return unavailable;
      return { valid: true, hostUid };
    } catch (err) {
      logger.error({ err, roomCode }, 'Firestore room validation failed');
      return unavailable;
    }
  }

  // ── Create or get room ───────────────────────────────────────────────────
  ensureRoom(roomCode: string, hostUid: string): RoomState {
    if (!this.rooms.has(roomCode)) {
      const room: RoomState = {
        code: roomCode,
        hostUid,
        peers: new Map(),
        createdAt: Date.now(),
        isActive: true,
      };
      this.rooms.set(roomCode, room);
      roomLogger(roomCode).info({ hostUid }, 'Room created');
    }
    return this.rooms.get(roomCode)!;
  }

  // ── Add peer ─────────────────────────────────────────────────────────────
  addPeer(roomCode: string, peer: Peer): Peer[] {
    const room = this.rooms.get(roomCode);
    if (!room) throw new Error(`Room ${roomCode} not found`);

    clearTimeout(room.eviction);
    room.eviction = undefined;
    room.peers.set(peer.socketId, peer);
    this.socketToRoom.set(peer.socketId, roomCode);

    roomLogger(roomCode).info(
      { socketId: peer.socketId, name: peer.name, peerCount: room.peers.size },
      'Peer joined'
    );

    this.persistRoom(roomCode); // async, non-blocking
    return [...room.peers.values()];
  }

  // ── Remove peer ──────────────────────────────────────────────────────────
  removePeer(socketId: string): { roomCode: string; peer: Peer; remaining: number } | null {
    const roomCode = this.socketToRoom.get(socketId);
    if (!roomCode) return null;

    const room = this.rooms.get(roomCode);
    if (!room) return null;

    const peer = room.peers.get(socketId);
    if (!peer) return null;

    room.peers.delete(socketId);
    this.socketToRoom.delete(socketId);

    const remaining = room.peers.size;
    roomLogger(roomCode).info({ socketId, name: peer.name, remaining }, 'Peer left');

    this.persistRoom(roomCode);
    if (remaining === 0) {
      // Empty room — drop in-memory state after a long grace to free RAM.
      // Do NOT mark the Firestore room isActive:false: a window-switch or
      // network blip can drop the only socket, and ending the room here
      // would leave the user with a dead code when they come back.
      room.eviction = setTimeout(() => {
        if (this.rooms.get(roomCode)?.peers.size === 0) {
          this.rooms.delete(roomCode);
          roomLogger(roomCode).info('Empty room evicted from memory');
        }
      }, 5 * 60_000).unref();
    }

    return { roomCode, peer, remaining };
  }

  getPeersExcept(roomCode: string, excludeSocketId: string): Peer[] {
    return [...(this.rooms.get(roomCode)?.peers.values() ?? [])]
      .filter(p => p.socketId !== excludeSocketId);
  }

  getRoomForSocket(socketId: string): string | undefined {
    return this.socketToRoom.get(socketId);
  }

  getPeerCount(roomCode: string): number {
    return this.rooms.get(roomCode)?.peers.size ?? 0;
  }

  // ── Max peers guard ──────────────────────────────────────────────────────
  // With LiveKit SFU, each client only uploads one stream (to the server) so
  // bandwidth scales linearly with server uplink, not quadratically.
  // The 500 cap is set high to support webinar-style sessions; for usable
  // UX past ~30 participants the client should adopt active-speaker focus
  // and/or pagination instead of rendering every tile at once.
  isRoomFull(roomCode: string, maxPeers = 500): boolean {
    return (this.rooms.get(roomCode)?.peers.size ?? 0) >= maxPeers;
  }

  // ── Host lookup ──────────────────────────────────────────────────────────
  getHostUid(roomCode: string): string | undefined {
    return this.rooms.get(roomCode)?.hostUid;
  }

  // ── Get a single peer by socketId ─────────────────────────────────────────
  getPeer(socketId: string): Peer | undefined {
    const roomCode = this.socketToRoom.get(socketId);
    if (!roomCode) return undefined;
    return this.rooms.get(roomCode)?.peers.get(socketId);
  }

  getPeerByUid(roomCode: string, uid: string): Peer | undefined {
    return [...(this.rooms.get(roomCode)?.peers.values() ?? [])]
      .find(peer => peer.uid === uid);
  }
}

export const roomStore = new RoomStore();
