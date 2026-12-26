// ─── hooks/useRoomSocial.ts ──────────────────────────────────────────────────
// Wires the "social" socket events (reactions, raise-hand, pomodoro timer)
// into the room Zustand store and exposes simple emit helpers.
//
// Called once from the room page.

'use client';
import { useEffect, useCallback } from 'react';
import type { Socket } from 'socket.io-client';
import { MAX_REACTIONS, useRoomStore, type Reaction, type TimerState } from '@/store/useRoomStore';

interface UseRoomSocialProps {
  ready: boolean;
  socket: Socket | null;
  uid: string;
  /** How long each reaction stays on screen, in ms. */
  reactionTtl?: number;
}

interface UseRoomSocialReturn {
  sendReaction:   (emoji: string) => void;
  toggleHand:     () => void;
  setTimerState:  (payload: TimerState) => void;   // host only — server enforces
  requestTimerSync: () => void;
}

export function useRoomSocial({ socket, uid, ready, reactionTtl = 4000 }: UseRoomSocialProps): UseRoomSocialReturn {
  const {
    pushReaction, expireReaction, setPeerHand, setTimer,
    localHandRaised, setLocalHandRaised,
  } = useRoomStore();

  // ── Incoming: reactions ────────────────────────────────────────────────────
  useEffect(() => {
    if (!socket) return;

    const timers = new Map<string, number>();
    const onReaction = (reaction: Reaction & { uid?: string }) => {
      const normalizedReaction = {
        ...reaction,
        socketId: reaction.socketId === socket.id ? uid : reaction.uid || reaction.socketId,
        at: Date.now(),
      };
      pushReaction(normalizedReaction);
      const id = reaction.id;
      if (timers.size >= MAX_REACTIONS) {
        const oldest = timers.keys().next().value!;
        window.clearTimeout(timers.get(oldest));
        timers.delete(oldest);
      }
      timers.set(id, window.setTimeout(() => {
        timers.delete(id);
        expireReaction(id);
      }, reactionTtl));
    };

    socket.on('room:reaction', onReaction);
    return () => {
      socket.off('room:reaction', onReaction);
      timers.forEach(timer => window.clearTimeout(timer));
      useRoomStore.setState({ reactions: [] });
    };
  }, [socket, uid, pushReaction, expireReaction, reactionTtl]);

  // ── Incoming: raise-hand ──────────────────────────────────────────────────
  useEffect(() => {
    if (!socket) return;

    const onHand = ({ socketId, uid: participantUid, name, raised }: {
      socketId: string;
      uid?: string;
      name: string;
      raised: boolean;
    }) => {
      const identity = participantUid || socketId;
      // Self-state is tracked via localHandRaised; the server still broadcasts
      // to us, which we use to keep the two in lockstep in case of a retry.
      if (identity === uid) {
        setLocalHandRaised(raised);
      }
      setPeerHand(identity, name, raised);
    };

    const syncHands = (hands: { uid: string; name: string }[]) => {
      const at = Date.now();
      useRoomStore.setState({
        raisedHands: new Map(hands.map(hand => [hand.uid, { name: hand.name, at }])),
        localHandRaised: hands.some(hand => hand.uid === uid),
      });
    };
    socket.on('room:hands', syncHands);
    socket.on('room:raise-hand', onHand);
    return () => {
      socket.off('room:hands', syncHands);
      socket.off('room:raise-hand', onHand);
    };
  }, [socket, uid, setPeerHand, setLocalHandRaised]);

  // ── Incoming: pomodoro timer ──────────────────────────────────────────────
  useEffect(() => {
    if (!socket) return;

    const onTimer = (t: TimerState) => setTimer(t);
    socket.on('room:timer', onTimer);

    return () => { socket.off('room:timer', onTimer); };
  }, [socket, setTimer]);

  // ── Outgoing helpers ───────────────────────────────────────────────────────
  const sendReaction = useCallback((emoji: string) => {
    if (!ready || !socket?.connected) return;
    socket.volatile.emit('room:reaction', { emoji });
  }, [socket, ready]);

  const toggleHand = useCallback(() => {
    if (!ready || !socket?.connected) return;
    const next = !localHandRaised;
    setLocalHandRaised(next);
    socket.emit('room:raise-hand', { raised: next });
  }, [socket, ready, localHandRaised, setLocalHandRaised]);

  const setTimerState = useCallback((payload: TimerState) => {
    if (!ready || !socket?.connected) return;
    socket.emit('room:timer', payload);
  }, [socket, ready]);

  const requestTimerSync = useCallback(() => {
    if (!ready || !socket?.connected) return;
    socket.emit('room:timer-sync');
  }, [socket, ready]);

  return { sendReaction, toggleHand, setTimerState, requestTimerSync };
}
