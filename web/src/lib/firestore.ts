// ─── lib/firestore.ts ────────────────────────────────────────────────────────
// All Firestore operations in one place.
//
// DATABASE SCHEMA:
//
//  rooms/{roomCode}                       ← Room document
//    code:         string                 e.g. "CS4-AB2X"
//    hostUid:      string                 Firebase UID of creator
//    hostName:     string
//    course:       string
//    isActive:     boolean
//    createdAt:    Timestamp
//    participants: Participant[]          Array updated on join/leave
//
//  rooms/{roomCode}/messages/{msgId}      ← Chat message subcollection
//    senderUid:  string
//    senderName: string
//    text:       string
//    createdAt:  Timestamp
//
//  users/{uid}                            ← User profile document
//    uid:        string
//    name:       string
//    email:      string
//    course:     string
//    createdAt:  Timestamp
//    roomHistory: string[]               last 10 room codes

import {
  doc, getDoc, updateDoc, runTransaction,
  collection, addDoc, query, orderBy, limitToLast,
  onSnapshot, serverTimestamp,
  DocumentSnapshot, Timestamp,
} from 'firebase/firestore';
import { db } from './firebase';
import { unreadCounter } from './chatUnread';

// ─── Types ────────────────────────────────────────────────────────────────────
export interface Participant {
  uid: string;
  name: string;
  joinedAt: Timestamp | null;
}

export interface Room {
  code: string;
  hostUid: string;
  hostName: string;
  course: string;
  isActive: boolean;
  createdAt: Timestamp | null;
  participants: Participant[];
}

export interface ChatMessage {
  id: string;
  senderUid: string;
  senderName: string;
  text: string;
  createdAt: Timestamp | null;
}

export interface UserProfile {
  uid: string;
  name: string;
  email: string;
  course: string;
  createdAt: Timestamp | null;
  roomHistory: string[];
}

// ─── Room Operations ──────────────────────────────────────────────────────────

/**
 * Create a new room. Called when the host submits the "Create Room" form.
 * Check and reserve the code in one transaction, including concurrent creates.
 */
export async function createRoom(
  roomCode: string,
  host: { uid: string; name: string; course: string }
): Promise<number> {
  const roomRef = doc(db, 'rooms', roomCode);
  const joinedAt = Timestamp.now();
  await runTransaction(db, async transaction => {
    const existing = await transaction.get(roomRef);
    if (existing.exists()) {
      throw new Error(`Room ${roomCode} already exists. Generate a new code and try again.`);
    }
    transaction.set(roomRef, {
      code: roomCode,
      hostUid: host.uid,
      hostName: host.name,
      course: host.course,
      isActive: true,
      createdAt: serverTimestamp(),
      participants: [{ uid: host.uid, name: host.name, joinedAt }],
    });
  });
  return joinedAt.toMillis();
}

/**
 * Join an existing room. A transaction preserves concurrent joins and
 * replaces a previous entry for the same user on rejoin.
 */
export async function joinRoom(
  roomCode: string,
  participant: { uid: string; name: string }
): Promise<Room & { joinedAtMs: number }> {
  const roomRef = doc(db, 'rooms', roomCode.toUpperCase());
  return runTransaction(db, async transaction => {
    const snap = await transaction.get(roomRef);
    if (!snap.exists()) {
      throw new Error(`Room "${roomCode}" not found. Check the code and try again.`);
    }

    const room = snap.data() as Room;
    if (room.isActive === false) throw new Error('This room has been closed.');
    const participants = (room.participants || []).filter(current => current.uid !== participant.uid);
    const joinedAt = Timestamp.now();
    participants.push({
      uid: participant.uid,
      name: participant.name,
      joinedAt,
    });

    transaction.update(roomRef, { participants });
    return { ...room, participants, joinedAtMs: joinedAt.toMillis() };
  });
}

/**
 * Leave a room. Removes participant from the array.
 * Leaving never ends the room — the unique code stays valid so the host
 * (or anyone with the link) can rejoin. Match the specific join so a delayed
 * transaction cannot remove a later session belonging to the same user.
 */
export async function leaveRoom(
  roomCode: string,
  uid: string,
  joinedAtMs?: number
): Promise<void> {
  const roomRef = doc(db, 'rooms', roomCode);
  await runTransaction(db, async transaction => {
    const snap = await transaction.get(roomRef);
    if (!snap.exists()) return;

    const room = snap.data() as Room;
    if (joinedAtMs === undefined) return;
    const participants = (room.participants || []).filter(participant =>
      participant.uid !== uid || participant.joinedAt?.toMillis() !== joinedAtMs);
    if (participants.length !== room.participants?.length) transaction.update(roomRef, { participants });
  });
}

/**
 * Subscribe to room document changes (participant list, active status).
 * Returns an unsubscribe function — call it in useEffect cleanup.
 */
export function subscribeToRoom(
  roomCode: string,
  callback: (room: Room | null) => void
): () => void {
  return onSnapshot(doc(db, 'rooms', roomCode), (snap: DocumentSnapshot) => {
    if (!snap.exists()) {
      callback(null);
      return;
    }
    callback(snap.data() as Room);
  });
}

// ─── Chat Operations ──────────────────────────────────────────────────────────

/**
 * Send a chat message. Firestore will broadcast to all subscribers instantly.
 */
export async function sendMessage(
  roomCode: string,
  sender: { uid: string; name: string },
  text: string
): Promise<void> {
  if (!text.trim()) return;
  await addDoc(collection(db, 'rooms', roomCode, 'messages'), {
    senderUid: sender.uid,
    senderName: sender.name,
    text: text.trim().slice(0, 500), // server-side length limit
    createdAt: serverTimestamp(),
  });
}

/**
 * Subscribe to chat messages in real-time.
 * Fetches last 100 messages ordered by time.
 */
export function subscribeToMessages(
  roomCode: string,
  uid: string,
  callback: (messages: ChatMessage[], unread: number) => void,
  onError: () => void
): () => void {
  const q = query(
    collection(db, 'rooms', roomCode, 'messages'),
    orderBy('createdAt', 'asc'),
    limitToLast(100)
  );

  const countUnread = unreadCounter(uid);
  return onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
    const messages: ChatMessage[] = snap.docs.flatMap(d => {
      const { senderUid, senderName, text, createdAt } = d.data({ serverTimestamps: 'estimate' });
      if (typeof senderUid !== 'string' || !senderUid || typeof senderName !== 'string' ||
          typeof text !== 'string' || !text.trim()) return [];
      return [{ id: d.id, senderUid, senderName, text,
        createdAt: createdAt instanceof Timestamp ? createdAt : null }];
    });
    callback(messages, countUnread(snap));
  }, onError);
}

// ─── User Profile Operations ──────────────────────────────────────────────────

/**
 * Create or update a user profile document.
 * Called after successful authentication.
 */
export async function upsertUserProfile(
  uid: string,
  profile: { name: string; email: string; course?: string }
): Promise<void> {
  const userRef = doc(db, 'users', uid);
  await runTransaction(db, async transaction => {
    const existing = await transaction.get(userRef);
    if (!existing.exists()) {
      transaction.set(userRef, {
        uid,
        ...profile,
        course: profile.course || 'Not specified',
        createdAt: serverTimestamp(),
        roomHistory: [],
      });
    } else {
      transaction.update(userRef, {
        name: profile.name,
        ...(profile.course && { course: profile.course }),
      });
    }
  });
}

/**
 * Add a room code to user's history (keep last 10).
 */
export async function addToRoomHistory(uid: string, roomCode: string): Promise<void> {
  const userRef = doc(db, 'users', uid);
  await runTransaction(db, async transaction => {
    const snap = await transaction.get(userRef);
    if (!snap.exists()) return;
    const current: string[] = snap.data().roomHistory || [];
    const roomHistory = [...new Set([roomCode, ...current])].slice(0, 10);
    transaction.update(userRef, { roomHistory });
  });
}

export async function clearRoomHistory(uid: string): Promise<void> {
  await updateDoc(doc(db, 'users', uid), { roomHistory: [] });
}

/**
 * Get user profile.
 */
export async function getUserProfile(uid: string): Promise<UserProfile | null> {
  const snap = await getDoc(doc(db, 'users', uid));
  return snap.exists() ? (snap.data() as UserProfile) : null;
}
