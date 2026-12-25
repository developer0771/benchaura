// ─── components/room/PermissionsGate.tsx ────────────────────────────────────
// Overlay shown before camera/mic access is granted.

'use client';
import { useState } from 'react';
import { Icon } from '@/components/ui/Icon';

interface PermissionsGateProps {
  onAllowCamera: () => Promise<void>;
  onAudioOnly:   () => Promise<void>;
  denied: boolean;
}

export function PermissionsGate({ onAllowCamera, onAudioOnly, denied }: PermissionsGateProps) {
  const [busy, setBusy] = useState(false);
  async function request(start: () => Promise<void>) {
    setBusy(true);
    try { await start(); } finally { setBusy(false); }
  }
  return (
    <div className="permissions-overlay">
      <div className="permissions-card">
        <div className="perm-icon-wrap">
          <Icon name="video" size={36} strokeWidth={1.6} />
        </div>
        <h2>Camera &amp; Microphone Access</h2>
        <p>
          Benchaura needs your camera and microphone to connect you with your
          study group. Video is sent peer-to-peer — never stored on our servers.
        </p>
        <div className="perm-features">
          <div className="perm-feat"><Icon name="shield" size={16} /> End-to-end peer connection</div>
          <div className="perm-feat"><Icon name="lock" size={16} /> Private, room-coded access</div>
        </div>
        {denied && <p role="alert">Microphone unavailable. Check your device and browser permissions, then try again.</p>}
        <button disabled={busy} className="btn btn-primary btn-full btn-lg" onClick={() => request(onAllowCamera)}>
          <Icon name="check" size={18} /> Allow access
        </button>
        <button disabled={busy} className="btn btn-ghost btn-full" onClick={() => request(onAudioOnly)}>
          <Icon name="volume" size={18} /> Continue with audio only
        </button>
      </div>
    </div>
  );
}
