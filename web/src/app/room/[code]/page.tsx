// web/src/app/room/[code]/page.tsx — v3 (LiveKit SFU)
//
// WHAT CHANGED FROM v2:
//   • Media no longer flows over a WebRTC mesh via our Socket.io server.
//     Instead, useLiveKit connects to a LiveKit SFU, publishes camera + mic
//     once, and subscribes to remote tracks. Socket.io stays for presence,
//     chat, host controls, reactions, raise-hand, and the Pomodoro timer.
//   • useMedia / useWebRTC / useIceServers / useConnectionQuality /
//     useReconnection are retired — their responsibilities now live inside
//     useLiveKit (+ native LiveKit reconnection).
//   • VideoGrid receives LiveKit tracks instead of MediaStreams.
//   • Screen share uses LiveKit's publishTrack(source=ScreenShare).

'use client';
import { useEffect, useRef, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';

import { useAuthStore } from '@/store/useAuthStore';
import { useRoomStore } from '@/store/useRoomStore';
import { useSocket } from '@/hooks/useSocket';
import { useLiveKit } from '@/hooks/useLiveKit';
import { useChat } from '@/hooks/useChat';
import { useRoomSocial } from '@/hooks/useRoomSocial';
import { addToRoomHistory, leaveRoom } from '@/lib/firestore';
import { formatTime, isValidRoomCode } from '@/lib/utils';

import { VideoGrid } from '@/components/room/VideoGrid';
import { ChatPanel } from '@/components/room/ChatPanel';
import { RoomControls } from '@/components/room/RoomControls';
import { RoomAudio } from '@/components/room/RoomAudio';
import { PermissionsGate } from '@/components/room/PermissionsGate';
import { RoomSkeleton } from '@/components/room/RoomSkeleton';
import { RoomError } from '@/components/room/RoomError';
import { ConnectionQualityBadge } from '@/components/room/ConnectionQuality';
import { Pomodoro } from '@/components/room/Pomodoro';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { ToastContainer, toast } from '@/components/ui/Toast';
import { Icon } from '@/components/ui/Icon';

interface RoomPageProps {
  params: { code: string };
}

export default function RoomPage({ params }: RoomPageProps) {
  const roomCode = isValidRoomCode(params.code) ? params.code.toUpperCase() : '';
  const router = useRouter();
  const { student, firebaseUser, isAuthLoading, updateStudent } = useAuthStore();
  const [isLeaving, setIsLeaving] = useState(false);
  const canEnterRoom = !!roomCode && !!student && student.uid === firebaseUser?.uid
    && student.currentRoomCode === roomCode && !isAuthLoading && !isLeaving;
  const resetRoom = useRoomStore(s => s.reset);

  // ── Guard: redirect if not authenticated ──────────────────────────────────
  useEffect(() => {
    if (isAuthLoading || isLeaving || canEnterRoom) return;
    router.replace(roomCode ? `/join?room=${roomCode}` : '/join?new=1');
  }, [canEnterRoom, isAuthLoading, isLeaving, roomCode, router]);

  useEffect(() => {
    resetRoom();
    useRoomStore.getState().setRoomCode(roomCode);
  }, [roomCode, resetRoom]);

  // ── Timer ─────────────────────────────────────────────────────────────────
  const [elapsed, setElapsed] = useState(0);
  const startTime = useRoomStore(s => s.startTime);
  useEffect(() => {
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - startTime) / 1000)), 1000);
    return () => clearInterval(t);
  }, [startTime]);

  // ── Socket (presence, chat, reactions, host controls) ────────────────────
  const { socket, isConnected, socketError, clearError, reconnect } = useSocket({ enabled: canEnterRoom });

  // ── LiveKit (media) ───────────────────────────────────────────────────────
  // Note: localAudioTrack is intentionally unused in the grid — LiveKit
  // publishes it to the SFU for us and we don't render it in the local
  // tile (would cause echo).
  const {
    connectionQuality,
    isConnected: lkConnected,
    error: lkError,
    localVideoTrack, localScreenTrack,
    permission,
    audioBlocked, enableAudio,
    isMuted, isCameraOff, isSharingScreen,
    requestCamera, requestAudioOnly,
    toggleMute, toggleCamera,
    startScreenShare, stopScreenShare,
    disconnect: lkDisconnect,
  } = useLiveKit({
    roomCode,
    displayName: student?.name ?? 'Guest',
    enabled:     canEnterRoom,
  });

  // ── Join signaling room (for presence + chat/reactions/timer) ────────────
  const joinedSocket = useRef<string>();
  const [confirmedId, setConfirmedId] = useState<string>();
  const signalingReady = isConnected && !!confirmedId && confirmedId === socket?.id;
  const participantName = student?.name;
  const historyRecorded = useRef<string>();
  useEffect(() => {
    if (!signalingReady || !canEnterRoom || !student) return;
    const key = student.uid + ':' + roomCode;
    if (historyRecorded.current === key) return;
    historyRecorded.current = key;
    void addToRoomHistory(student.uid, roomCode).catch(() => {
      if (historyRecorded.current === key) historyRecorded.current = undefined;
    });
  }, [signalingReady, canEnterRoom, student, roomCode]);
  useEffect(() => {
    if (!socket || !isConnected || !participantName) return;
    const confirmed = () => {
      setConfirmedId(socket.id);
      toast(`Joined room ${roomCode}`);
    };
    socket.once('room-peers', confirmed);
    if (joinedSocket.current !== socket.id) {
      joinedSocket.current = socket.id;
      socket.emit('join-room', { roomCode, name: participantName });
    }
    return () => { socket.off('room-peers', confirmed); };
  }, [socket, isConnected, participantName, roomCode]);

  // ── Chat ──────────────────────────────────────────────────────────────────
  const { messages, send, isSending, chatFailed, retryChat } = useChat({
    roomCode: canEnterRoom ? roomCode : '',
    uid:  student?.uid  ?? '',
    name: student?.name ?? 'Unknown',
  });

  // ── Reactions, raise hand, pomodoro (socket-driven) ──────────────────────
  const { sendReaction, toggleHand, setTimerState } = useRoomSocial({
    socket,
    ready: signalingReady,
    uid: student?.uid ?? '',
  });

  // ── Peer count (LiveKit-backed) ──────────────────────────────────────────
  const peers     = useRoomStore(s => s.peers);
  const peerCount = peers.size + 1;

  // ── Copy room code ────────────────────────────────────────────────────────
  async function copyInvite(value: string, message: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast(message);
    } catch {
      window.prompt('Copy this room invitation:', value);
    }
  }

  function handleCopyCode() {
    return copyInvite(roomCode, 'Room code copied!');
  }

  async function handleShareLink() {
    const invite = new URL('/join', window.location.origin);
    invite.searchParams.set('room', roomCode);
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Join my Benchaura room',
          text: `Join my study room on Benchaura! Room code: ${roomCode}`,
          url: invite.href,
        });
        return;
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return;
      }
    }
    await copyInvite(invite.href, 'Invite link copied!');
  }

  // ── Toggle mute / camera (wrapped to add toasts) ──────────────────────────
  const handleToggleMute = useCallback(async () => {
    try {
      await toggleMute();
    } catch {
      toast('Could not change microphone. Check your device permissions.');
      return;
    }
    toast(!isMuted ? '🔇 Microphone off' : '🎤 Microphone on');
  }, [toggleMute, isMuted]);

  const handleToggleCamera = useCallback(async () => {
    try {
      await toggleCamera();
    } catch {
      toast('Could not change camera. Check your device permissions.');
      return;
    }
    toast(!isCameraOff ? '📵 Camera off' : '📷 Camera on');
  }, [toggleCamera, isCameraOff]);

  // ── Screen share ─────────────────────────────────────────────────────────
  const handleToggleScreen = useCallback(async () => {
    if (isSharingScreen) {
      await stopScreenShare();
      toast('⏹️ Screen sharing stopped');
    } else {
      const started = await startScreenShare();
      if (!started) return;
      toast('🖥️ Screen sharing started');
    }
  }, [isSharingScreen, startScreenShare, stopScreenShare]);

  // ── Stable refs for media state (avoid stale closures) ────────────────────
  const isMutedRef      = useRef(isMuted);
  const isCameraOffRef  = useRef(isCameraOff);
  const isSharingRef    = useRef(isSharingScreen);
  useEffect(() => { isMutedRef.current     = isMuted;         }, [isMuted]);
  useEffect(() => { isCameraOffRef.current = isCameraOff;     }, [isCameraOff]);
  useEffect(() => { isSharingRef.current   = isSharingScreen; }, [isSharingScreen]);

  // ── Incoming host-control commands (still over our Socket.io) ────────────
  useEffect(() => {
    if (!socket) return;

    const handle = ({ action }: { action: string }) => {
      switch (action) {
        case 'mute':
          if (!isMutedRef.current) { void toggleMute(); toast('🔇 Host muted your microphone'); }
          break;
        case 'request-unmute':
          if (isMutedRef.current) toast('The host asks you to unmute your microphone.');
          break;
        case 'camera-off':
          if (!isCameraOffRef.current) { void toggleCamera(); toast('📵 Host turned off your camera'); }
          break;
        case 'request-camera-on':
          if (isCameraOffRef.current) toast('The host asks you to turn on your camera.');
          break;
        case 'stop-screenshare':
          if (isSharingRef.current) { void stopScreenShare(); toast('⏹️ Host stopped your screen share'); }
          break;
      }
    };

    socket.on('host-control', handle);
    return () => { socket.off('host-control', handle); };
  }, [socket, toggleMute, toggleCamera, stopScreenShare]);

  // ── Host sends a control command to a specific participant ────────────────
  const sendHostControl = useCallback((targetSocketId: string, action: string) => {
    if (!signalingReady || !socket?.connected) return;
    socket.emit('host-control', { targetSocketId, action });
    toast(action.startsWith('request-') ? 'Request sent' : 'Control sent');
  }, [socket, signalingReady]);

  // ── Host broadcasts a control to everyone in the room ─────────────────────
  const sendHostControlAll = useCallback((action: string) => {
    if (!signalingReady || !socket?.connected) return;
    socket.emit('host-control-all', { action });
    toast('📢 Command sent to all participants');
  }, [socket, signalingReady]);

  // ── Leave room ────────────────────────────────────────────────────────────
  // Device cleanup and navigation must not wait for an offline Firestore transaction.
  const handleLeave = useCallback(async () => {
    if (!student || isLeaving) return;
    setIsLeaving(true);
    void lkDisconnect().catch(() => console.warn('Media disconnect failed'));
    socket?.disconnect();
    const cleanup = leaveRoom(roomCode, student.uid, student.joinedAtMs)
      .catch(() => console.warn('Room presence cleanup failed'));
    updateStudent({ currentRoomCode: null, isHost: false, joinedAtMs: undefined });
    resetRoom();
    await Promise.race([cleanup, new Promise(resolve => window.setTimeout(resolve, 1200))]);
    window.location.replace('/');
  }, [student, isLeaving, lkDisconnect, socket, roomCode, updateStudent, resetRoom]);

  if (isLeaving) return <main className="page-room" role="status">Leaving room…</main>;
  if (!canEnterRoom || !student) return null;

  const mediaReady = permission === 'granted' || permission === 'skipped';
  const showSkeleton = mediaReady && !lkConnected && !lkError;

  // Quality badge — LiveKit returns a 4-state enum; map to the existing
  // ConnectionQualityBadge shape (unknown/good/degraded/poor/failed).
  const badgeQuality: 'unknown' | 'good' | 'degraded' | 'poor' | 'failed' =
    connectionQuality === 'unknown'    ? 'unknown'
    : connectionQuality === 'excellent' ? 'good'
    : connectionQuality === 'good'      ? 'good'
    : connectionQuality === 'poor'      ? 'poor'
    : connectionQuality === 'lost'      ? 'failed'
    : 'degraded';

  return (
    <div className="page-room">
      <ToastContainer />
      {mediaReady && <RoomAudio />}

      {/* Socket error overlay — suppressed while leaving */}
      {!isLeaving && socketError && (
        <RoomError
          onLeave={handleLeave}
          error={socketError}
          onRetry={['CONNECTION_ERROR', 'SERVER_SHUTDOWN', 'ROOM_UNAVAILABLE'].includes(socketError.code)
            ? reconnect : undefined}
          onDismiss={
            ['CONNECTION_ERROR', 'SERVER_SHUTDOWN'].includes(socketError.code)
              ? clearError
              : undefined
          }
        />
      )}

      {/* LiveKit connect error — suppressed while leaving */}
      {!isLeaving && !socketError && lkError && (
        <RoomError
          error={{ code: 'LIVEKIT_ERROR', message: lkError }}
          onLeave={handleLeave}
        />
      )}

      {/* Camera permissions overlay */}
      {!socketError && !lkError && (permission === 'pending' || permission === 'denied') && (
        <PermissionsGate
          denied={permission === 'denied'}
          onLeave={handleLeave}
          onAllowCamera={requestCamera}
          onAudioOnly={requestAudioOnly}
        />
      )}

      {/* Top bar */}
      <header className="room-topbar">
        <div className="room-brand">
          <span className="logo-icon">⬡</span>
          <span className="logo-text">Benchaura</span>
        </div>
        <div className="room-meta">
          <div className="room-code-badge">
            <span>{roomCode}</span>
            <button className="copy-btn" onClick={handleCopyCode} title="Copy room code" aria-label="Copy code">
              <Icon name="copy" size={14} />
            </button>
            <button className="copy-btn" onClick={handleShareLink} title="Share invite link" aria-label="Share">
              <Icon name="share" size={14} />
            </button>
          </div>
          <div className="meeting-timer">{formatTime(elapsed)}</div>
          <div className="participants-badge">
            <Icon name="users" size={14} />
            <span>{peerCount}</span>
          </div>
          <ConnectionQualityBadge quality={badgeQuality} rtt={null} />
        </div>
        <a href="/profile" className="btn btn-sm btn-ghost">Profile</a>
      </header>

      {/* Pomodoro study timer — shared across the room */}
      <div className="pomodoro-dock">
        <Pomodoro isHost={student.isHost && signalingReady} onChange={setTimerState} />
      </div>

      {/* Main layout */}
      {audioBlocked && lkConnected && (
        <button className="btn btn-primary btn-sm" style={{ alignSelf: 'center' }}
          onClick={() => enableAudio().catch(() => toast('Allow audio playback in your browser and try again.'))}>
          <Icon name="volume" size={16} /> Enable audio
        </button>
      )}
      <div className="room-layout">
        <main className="video-area">
          <ErrorBoundary
            fallback={
              <div style={{ display:'flex', alignItems:'center', justifyContent:'center', height:'100%', flexDirection:'column', gap:16 }}>
                <div style={{ fontSize:40 }}>⚠️</div>
                <p style={{ color:'var(--text-muted)' }}>Video error — try refreshing the page</p>
                <button className="btn btn-ghost btn-sm" onClick={() => window.location.reload()}>Refresh</button>
              </div>
            }
          >
            {showSkeleton ? (
              <RoomSkeleton />
            ) : mediaReady ? (
              <VideoGrid
                localName={student.name}
                localVideoTrack={localVideoTrack}
                localScreenTrack={localScreenTrack}
                localMuted={isMuted}
                localCameraOff={isCameraOff}
                isHost={student.isHost && signalingReady}
                onHostControl={sendHostControl}
                onHostControlAll={sendHostControlAll}
              />
            ) : null}
          </ErrorBoundary>
        </main>

        <ChatPanel
          key={JSON.stringify([roomCode, student?.uid])}
          messages={messages}
          onSend={send}
          chatFailed={chatFailed}
          retryChat={retryChat}
          currentUid={student.uid}
          isSending={isSending}
        />
      </div>

      <RoomControls
        signalingReady={signalingReady}
        isMuted={isMuted}
        isCameraOff={isCameraOff}
        isSharingScreen={isSharingScreen}
        onToggleMute={handleToggleMute}
        onToggleCamera={handleToggleCamera}
        onToggleScreen={handleToggleScreen}
        onLeave={handleLeave}
        onToggleHand={toggleHand}
        onReaction={sendReaction}
      />

    </div>
  );
}
