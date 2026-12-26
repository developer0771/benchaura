'use client';

import { useEffect, useRef } from 'react';
import type { RemoteAudioTrack } from 'livekit-client';
import { useRoomStore } from '@/store/useRoomStore';

function ParticipantAudio({ track }: { track: RemoteAudioTrack }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    track.attach(element);
    return () => { track.detach(element); };
  }, [track]);
  return <audio ref={ref} autoPlay playsInline />;
}

// Participant audio must survive changes between camera and presentation layouts.
export function RoomAudio() {
  const peers = useRoomStore(s => s.peers);
  return <>{Array.from(peers.values(), peer => peer.audioTrack
    ? <ParticipantAudio key={peer.identity} track={peer.audioTrack} />
    : null)}</>;
}
