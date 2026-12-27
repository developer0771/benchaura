// ─── hooks/useLiveKit.ts ─────────────────────────────────────────────────────
// Single integration point with LiveKit SFU. Replaces useMedia + useWebRTC
// + useIceServers from the mesh-WebRTC era.
//
// RESPONSIBILITIES:
//   • Fetch a short-lived LiveKit access token from our signaling server
//   • Connect to the LiveKit room and publish camera + microphone
//   • Subscribe to remote participant tracks and hydrate the zustand store
//   • Expose local media controls (mute/unmute, camera on/off, screen share)
//   • Surface connection state + errors for the UI to render
//
// WHY KEEP OUR OWN SOCKET.IO SERVER:
//   LiveKit handles media only. We still need presence, host controls,
//   reactions, raise-hand, and Pomodoro — all of which continue to flow
//   over Socket.io exactly as before.

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Room, RoomEvent, Track,
  LocalVideoTrack, LocalAudioTrack,
  RemoteParticipant, RemoteTrack, RemoteTrackPublication,
  RemoteVideoTrack, RemoteAudioTrack,
  LocalParticipant, Participant,
  ConnectionState, ConnectionQuality,
  DisconnectReason,
  createLocalVideoTrack, createLocalAudioTrack, createLocalScreenTracks,
} from 'livekit-client';
import { auth } from '@/lib/firebase';
import type { SocketError } from './useSocket';

class TokenError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
import { acquireMedia } from '@/lib/acquireMedia';
import { useRoomStore, type RemotePeer } from '@/store/useRoomStore';

export type MediaPermission = 'pending' | 'granted' | 'denied' | 'skipped';

interface UseLiveKitProps {
  roomCode: string;
  displayName: string;
  /** When true the hook will attempt to connect. Defaults to true once
   *  Firebase auth is ready; the caller can gate on permissions etc. */
  enabled: boolean;
}

interface UseLiveKitReturn {
  room: Room | null;
  connectionState: ConnectionState;
  connectionQuality: ConnectionQuality | 'unknown';
  isConnected: boolean;
  error: SocketError | null;

  // Local media
  localVideoTrack: LocalVideoTrack | null;
  localAudioTrack: LocalAudioTrack | null;
  localScreenTrack: LocalVideoTrack | null;
  permission: MediaPermission;
  audioBlocked: boolean;
  enableAudio: () => Promise<void>;
  isMuted: boolean;
  isCameraOff: boolean;
  isSharingScreen: boolean;

  // Actions
  requestCamera: () => Promise<void>;
  requestAudioOnly: () => Promise<void>;
  toggleMute: () => Promise<void>;
  toggleCamera: () => Promise<void>;
  startScreenShare: () => Promise<boolean>;
  stopScreenShare: () => Promise<void>;
  disconnect: () => Promise<void>;
}

const SIGNALING_URL =
  process.env.NEXT_PUBLIC_SOCKET_URL || 'http://localhost:4000';

// Peer shape helper — we key by LiveKit identity (Firebase UID).
function makePeer(p: Participant): RemotePeer {
  return {
    identity:   p.identity,
    socketId:   p.identity,          // alias for host-control event API
    uid:        p.identity,
    name:       p.name || p.identity,
    videoTrack: null,
    audioTrack: null,
    screenTrack: null,
    isMuted:    !p.isMicrophoneEnabled,
    isCameraOff: !p.isCameraEnabled,
    isSpeaking: p.isSpeaking,
    connectionQuality: 'unknown',
  };
}

export function useLiveKit({
  roomCode, displayName, enabled,
}: UseLiveKitProps): UseLiveKitReturn {
  const roomRef = useRef<Room | null>(null);

  const [connectionState, setConnectionState] = useState<ConnectionState>(ConnectionState.Disconnected);
  const [connectionQuality, setConnectionQuality] = useState<ConnectionQuality | 'unknown'>('unknown');
  const [error, setError] = useState<SocketError | null>(null);

  const [permission, setPermission] = useState<MediaPermission>('pending');
  const [audioBlocked, setAudioBlocked] = useState(false);
  const enableAudio = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return;
    await room.startAudio();
    if (room === roomRef.current) setAudioBlocked(!room.canPlaybackAudio);
  }, []);
  const [localVideoTrack, setLocalVideoTrack] = useState<LocalVideoTrack | null>(null);
  const [localAudioTrack, setLocalAudioTrack] = useState<LocalAudioTrack | null>(null);
  const [localScreenTrack, setLocalScreenTrack] = useState<LocalVideoTrack | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [isSharingScreen, setIsSharingScreen] = useState(false);
  const localTracksRef = useRef({
    video: null as LocalVideoTrack | null,
    audio: null as LocalAudioTrack | null,
    screen: null as LocalVideoTrack | null,
  });

  useEffect(() => {
    localTracksRef.current = {
      video: localVideoTrack,
      audio: localAudioTrack,
      screen: localScreenTrack,
    };
  }, [localVideoTrack, localAudioTrack, localScreenTrack]);

  const {
    addPeer, removePeer, updatePeerTracks, updatePeerMediaState,
    setActiveSpeakers, updatePeerQuality,
  } = useRoomStore();

  // ── Token fetch ────────────────────────────────────────────────────────────
  const fetchToken = useCallback(async (signal: AbortSignal): Promise<{ url: string; token: string }> => {
    const user = auth.currentUser;
    if (!user) throw new Error('Not signed in');
    const requestToken = async (refresh: boolean) => {
      const idToken = await user.getIdToken(refresh);
      if (auth.currentUser !== user || signal.aborted) throw new Error('Sign-in changed or timed out');
      return fetch(`${SIGNALING_URL}/livekit/token`, {
        signal,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ roomCode, name: displayName }),
      });
    };
    let res = await requestToken(false);
    if (res.status === 401 && !signal.aborted) res = await requestToken(true);

    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      const code = res.status === 401 ? 'SIGN_IN_REQUIRED'
        : ['ROOM_FULL', 'ROOM_NOT_FOUND', 'ROOM_UNAVAILABLE'].includes(body?.error)
          ? body.error : 'LIVEKIT_ERROR';
      throw new TokenError(code, `Token request failed (${res.status})`);
    }
    return res.json();
  }, [roomCode, displayName]);

  // ── Permissions / local track creation ─────────────────────────────────────
  const captureId = useRef(0);
  const requestMedia = useCallback(async (withCamera: boolean) => {
    const id = ++captureId.current;
    const active = () => id === captureId.current;
    const tracks = await acquireMedia(
      () => createLocalAudioTrack({
        echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      }),
      withCamera ? () => createLocalVideoTrack({
        resolution: { width: 1280, height: 720 },
        facingMode: 'user',
      }) : null,
      active,
      audio => { localTracksRef.current.audio = audio; },
    ).catch(() => {
      if (active()) setPermission('denied');
      return null;
    });
    if (!tracks) return;
    const { audio, video } = tracks;
    if (!active()) {
      audio.stop();
      video?.stop();
      return;
    }
    localTracksRef.current.video = video;
    setLocalAudioTrack(audio);
    setLocalVideoTrack(video);
    setIsCameraOff(!video);
    setPermission(video ? 'granted' : 'skipped');
  }, []);

  const requestCamera = useCallback(() => requestMedia(true), [requestMedia]);
  const requestAudioOnly = useCallback(() => requestMedia(false), [requestMedia]);

  // ── Connect once we have permission + a Firebase user ──────────────────────
  useEffect(() => {
    if (!enabled) return;
    if (permission !== 'granted' && permission !== 'skipped') return;
    if (roomRef.current) return; // already connected / connecting

    let cancelled = false;
    const room = new Room({
      adaptiveStream: true,          // auto-adjust quality to viewport size
      dynacast: true,                // drop layers no one subscribes to
      publishDefaults: {
        simulcast: true,             // publish low/mid/high — SFU picks layer
      },
    });
    roomRef.current = room;
    const syncPlayback = () => setAudioBlocked(!room.canPlaybackAudio);
    syncPlayback();
    room.on(RoomEvent.AudioPlaybackStatusChanged, syncPlayback);

    // ── Room-level events ────────────────────────────────────────────────────
    const onConnStateChange = (s: ConnectionState) => setConnectionState(s);
    const onDisconnected = (reason?: DisconnectReason) => {
      if (cancelled || reason === DisconnectReason.CLIENT_INITIATED) return;
      setConnectionState(ConnectionState.Disconnected);
      setConnectionQuality(ConnectionQuality.Unknown);
      setError(current => current || { code: 'LIVEKIT_ERROR', message: 'Video connection ended' });
      localTracksRef.current.audio?.stop();
      localTracksRef.current.video?.stop();
      localTracksRef.current.screen?.stop();
      useRoomStore.setState({ peers: new Map(), lastSpeakers: [], pinnedIdentity: null });
    };
    const onLocalQuality = (q: ConnectionQuality, participant: Participant) => {
      if (participant === room.localParticipant) {
        setConnectionQuality(q);
      } else {
        updatePeerQuality(participant.identity, q);
      }
    };

    room.on(RoomEvent.ConnectionStateChanged, onConnStateChange);
    room.on(RoomEvent.Disconnected,            onDisconnected);
    room.on(RoomEvent.ConnectionQualityChanged, onLocalQuality);

    // ── Remote participant tracking ──────────────────────────────────────────
    const onParticipantConnected = (p: RemoteParticipant) => {
      addPeer(makePeer(p));
      // Backfill already-published tracks
      p.trackPublications.forEach(pub => {
        if (pub.track) handleTrackSubscribed(pub.track as RemoteTrack, pub, p);
      });
    };
    const onParticipantDisconnected = (p: RemoteParticipant) => {
      removePeer(p.identity);
    };

    const handleTrackSubscribed = (
      track: RemoteTrack, pub: RemoteTrackPublication, p: RemoteParticipant,
    ) => {
      if (track.kind === Track.Kind.Video) {
        if (pub.source === Track.Source.ScreenShare) {
          updatePeerTracks(p.identity, { screenTrack: track as RemoteVideoTrack });
        } else {
          updatePeerTracks(p.identity, { videoTrack: track as RemoteVideoTrack });
          updatePeerMediaState(p.identity, !p.isMicrophoneEnabled, !p.isCameraEnabled);
        }
      } else if (track.kind === Track.Kind.Audio) {
        updatePeerTracks(p.identity, { audioTrack: track as RemoteAudioTrack });
        updatePeerMediaState(p.identity, !p.isMicrophoneEnabled, !p.isCameraEnabled);
      }
    };
    const onTrackSubscribed = handleTrackSubscribed;

    const onTrackUnsubscribed = (
      track: RemoteTrack, pub: RemoteTrackPublication, p: RemoteParticipant,
    ) => {
      if (track.kind === Track.Kind.Video) {
        if (pub.source === Track.Source.ScreenShare) {
          updatePeerTracks(p.identity, { screenTrack: null });
        } else {
          updatePeerTracks(p.identity, { videoTrack: null });
        }
      } else if (track.kind === Track.Kind.Audio) {
        updatePeerTracks(p.identity, { audioTrack: null });
      }
    };

    const onTrackMuted = (_pub: unknown, p: Participant) => {
      if (p === room.localParticipant) return;
      updatePeerMediaState(p.identity, !p.isMicrophoneEnabled, !p.isCameraEnabled);
    };
    const onTrackUnmuted = onTrackMuted;

    const onSpeakersChanged = (speakers: Participant[]) => {
      setActiveSpeakers(new Set(speakers.map(s => s.identity)));
    };

    room.on(RoomEvent.ParticipantConnected,    onParticipantConnected);
    room.on(RoomEvent.ParticipantDisconnected, onParticipantDisconnected);
    room.on(RoomEvent.TrackSubscribed,         onTrackSubscribed);
    room.on(RoomEvent.TrackUnsubscribed,       onTrackUnsubscribed);
    room.on(RoomEvent.TrackMuted,              onTrackMuted);
    room.on(RoomEvent.TrackUnmuted,            onTrackUnmuted);
    room.on(RoomEvent.ActiveSpeakersChanged,   onSpeakersChanged);

    const request = new AbortController();
    const timeout = window.setTimeout(() => request.abort(), 15000);
    (async () => {
      try {
        const { url, token } = await fetchToken(request.signal).finally(() => window.clearTimeout(timeout));
        if (cancelled) return;

        await room.connect(url, token);
        if (cancelled) { await room.disconnect(); return; }

        // Publish whatever local tracks we already created
        if (localAudioTrack) await room.localParticipant.publishTrack(localAudioTrack);
        if (cancelled) return;
        if (localVideoTrack) await room.localParticipant.publishTrack(localVideoTrack);
        if (cancelled) return;

        // Backfill peers already present before we joined
        room.remoteParticipants.forEach(p => onParticipantConnected(p as RemoteParticipant));
      } catch (err) {
        if (cancelled) return;
        localAudioTrack?.stop();
        localVideoTrack?.stop();
        setError({
          code: err instanceof TokenError ? err.code : 'LIVEKIT_ERROR',
          message: err instanceof Error ? err.message : 'Failed to connect',
        });
        await room.disconnect().catch(() => {});
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      request.abort();
      room.off(RoomEvent.AudioPlaybackStatusChanged, syncPlayback);
      room.off(RoomEvent.ConnectionStateChanged, onConnStateChange);
      room.off(RoomEvent.Disconnected,            onDisconnected);
      room.off(RoomEvent.ConnectionQualityChanged, onLocalQuality);
      room.off(RoomEvent.ParticipantConnected,    onParticipantConnected);
      room.off(RoomEvent.ParticipantDisconnected, onParticipantDisconnected);
      room.off(RoomEvent.TrackSubscribed,         onTrackSubscribed);
      room.off(RoomEvent.TrackUnsubscribed,       onTrackUnsubscribed);
      room.off(RoomEvent.TrackMuted,              onTrackMuted);
      room.off(RoomEvent.TrackUnmuted,            onTrackUnmuted);
      room.off(RoomEvent.ActiveSpeakersChanged,   onSpeakersChanged);
      room.disconnect().catch(() => {});
      roomRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, permission, fetchToken]);

  // Publish local tracks if they arrive AFTER the room is already connected
  // (shouldn't normally happen, but handles edge-case re-permission flows).
  useEffect(() => {
    const room = roomRef.current;
    if (!room || room.state !== ConnectionState.Connected) return;
    const lp = room.localParticipant;

    if (localAudioTrack && !lp.getTrackPublication(Track.Source.Microphone)) {
      lp.publishTrack(localAudioTrack).catch(console.error);
    }
    if (localVideoTrack && !lp.getTrackPublication(Track.Source.Camera)) {
      lp.publishTrack(localVideoTrack).catch(console.error);
    }
  }, [localAudioTrack, localVideoTrack]);

  // ── Local controls ─────────────────────────────────────────────────────────
  useEffect(() => {
    const audio = localAudioTrack?.mediaStreamTrack;
    const video = localVideoTrack?.mediaStreamTrack;
    function audioEnded() {
      if (localAudioTrack?.mediaStreamTrack !== audio) return;
      setIsMuted(true);
      setLocalAudioTrack(null);
    }
    function videoEnded() {
      if (localVideoTrack?.mediaStreamTrack !== video) return;
      setIsCameraOff(true);
      setLocalVideoTrack(null);
    }
    audio?.addEventListener('ended', audioEnded);
    video?.addEventListener('ended', videoEnded);
    return () => {
      audio?.removeEventListener('ended', audioEnded);
      video?.removeEventListener('ended', videoEnded);
    };
  }, [localAudioTrack, localVideoTrack, isMuted, isCameraOff]);

  const toggleMute = useCallback(async () => {
    const room = roomRef.current;
    const next = !isMuted;
    if (room) {
      const publication = await room.localParticipant.setMicrophoneEnabled(!next);
      if (roomRef.current !== room) return;
      if (!next) {
        const track = publication?.audioTrack;
        if (!track || track.mediaStreamTrack.readyState === 'ended') throw new Error('Microphone unavailable');
        setLocalAudioTrack(track);
      }
    } else if (localAudioTrack) {
      // Not connected yet — flip track enabled state so preview reflects it
      await (next ? localAudioTrack.mute() : localAudioTrack.unmute());
    }
    setIsMuted(next);
  }, [isMuted, localAudioTrack]);

  const toggleCamera = useCallback(async () => {
    const room = roomRef.current;
    const next = !isCameraOff;
    if (room) {
      const publication = await room.localParticipant.setCameraEnabled(!next);
      if (roomRef.current !== room) return;
      if (!next) {
        const track = publication?.videoTrack;
        if (!track || track.mediaStreamTrack.readyState === 'ended') throw new Error('Camera unavailable');
        setLocalVideoTrack(track);
      }
    } else if (localVideoTrack) {
      await (next ? localVideoTrack.mute() : localVideoTrack.unmute());
    } else {
      throw new Error('Camera unavailable');
    }
    setIsCameraOff(next);
  }, [isCameraOff, localVideoTrack]);

  const sharingPending = useRef(false);
  const startScreenShare = useCallback(async (): Promise<boolean> => {
    const room = roomRef.current;
    if (!room || isSharingScreen || sharingPending.current) return false;
    sharingPending.current = true;
    const id = captureId.current;
    let pending: LocalVideoTrack | undefined;
    try {
      const tracks = await createLocalScreenTracks({ audio: false });
      const videoTrack = tracks.find(t => t.kind === Track.Kind.Video) as LocalVideoTrack | undefined;
      for (const track of tracks) if (track !== videoTrack) track.stop();
      pending = videoTrack;
      if (!videoTrack || id !== captureId.current || room !== roomRef.current) return false;
      await room.localParticipant.publishTrack(videoTrack, { source: Track.Source.ScreenShare });
      if (id !== captureId.current || room !== roomRef.current || videoTrack.mediaStreamTrack.readyState === 'ended') {
        await room.localParticipant.unpublishTrack(videoTrack);
        return false;
      }
      pending = undefined;
      localTracksRef.current.screen = videoTrack;
      setLocalScreenTrack(videoTrack);
      setIsSharingScreen(true);

      // Browser "Stop sharing" button — the track fires 'ended'
      videoTrack.mediaStreamTrack.addEventListener('ended', () => {
        void room.localParticipant.unpublishTrack(videoTrack).catch(() => {});
        videoTrack.stop();
        setLocalScreenTrack(current => current === videoTrack ? null : current);
        setIsSharingScreen(false);
      });
      return true;
    } catch (err) {
      console.warn('[LiveKit] Screen share cancelled / failed:', err);
      return false;
    } finally {
      pending?.stop();
      sharingPending.current = false;
    }
  }, [isSharingScreen]);

  const stopScreenShare = useCallback(async () => {
    const room = roomRef.current;
    const screenTrack = localScreenTrack;
    if (!screenTrack) {
      setIsSharingScreen(false);
      setLocalScreenTrack(null);
      return;
    }
    try {
      if (room) await room.localParticipant.unpublishTrack(screenTrack);
    } finally {
      screenTrack.stop();
      setLocalScreenTrack(null);
      setIsSharingScreen(false);
    }
  }, [localScreenTrack]);

  const disconnect = useCallback(async () => {
    captureId.current++;
    localTracksRef.current.audio?.stop();
    localTracksRef.current.screen?.stop();
    localTracksRef.current.video?.stop();
    setLocalVideoTrack(null);
    setLocalAudioTrack(null);
    setLocalScreenTrack(null);
    const room = roomRef.current;
    if (room) await room.disconnect();
  }, []);

  // ── Cleanup on unmount ─────────────────────────────────────────────────────
  useEffect(() => {
    return () => {
      captureId.current++;
      const tracks = localTracksRef.current;
      tracks.video?.stop();
      tracks.audio?.stop();
      tracks.screen?.stop();
    };
  }, []);

  const isConnected = connectionState === ConnectionState.Connected;

  return {
    room: roomRef.current,
    connectionState,
    connectionQuality,
    isConnected,
    error,
    localVideoTrack,
    localAudioTrack,
    localScreenTrack,
    permission,
    audioBlocked,
    enableAudio,
    isMuted,
    isCameraOff,
    isSharingScreen,
    requestCamera,
    requestAudioOnly,
    toggleMute,
    toggleCamera,
    startScreenShare,
    stopScreenShare,
    disconnect,
  };
}

// Re-export for consumers
export { ConnectionQuality, ConnectionState };
export type { LocalVideoTrack, LocalAudioTrack, RemoteVideoTrack, RemoteAudioTrack };

// Unused imports (kept so tree-shaking doesn't drop symbols we may need later)
void LocalParticipant;
