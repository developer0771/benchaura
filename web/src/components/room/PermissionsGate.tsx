// ─── components/room/PermissionsGate.tsx ────────────────────────────────────
// Overlay shown before camera/mic access is granted.

'use client';
import { useState, useRef, useEffect } from 'react';
import { Icon } from '@/components/ui/Icon';

interface PermissionsGateProps {
  onAllowCamera: () => Promise<void>;
  onAudioOnly:   () => Promise<void>;
  denied: boolean;
  onLeave: () => void;
}

export function PermissionsGate({ onAllowCamera, onAudioOnly, denied, onLeave }: PermissionsGateProps) {
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  async function request(start: () => Promise<void>) {
    setBusy(true);
    try { await start(); } finally { setBusy(false); }
  }
  return (
    <dialog className="permissions-overlay room-dialog" ref={dialog}
      onCancel={event => { event.preventDefault(); onLeave(); }} aria-labelledby="device-title">
      <div className="permissions-card">
        <div className="perm-icon-wrap">
          <Icon name="video" size={36} strokeWidth={1.6} />
        </div>
        <h2 id="device-title">Camera &amp; Microphone Access</h2>
        <p>
          Your microphone and optional camera stream through LiveKit to others
          in this room. If your camera is unavailable, you’ll join with audio only.
        </p>
        <div className="perm-features">
          <div className="perm-feat"><Icon name="shield" size={16} /> You control your mic and camera</div>
        </div>
        {denied && <p role="alert">Microphone unavailable. Check your device and browser permissions, then try again.</p>}
        <button disabled={busy} className="btn btn-primary btn-full btn-lg" onClick={() => request(onAllowCamera)}>
          <Icon name="check" size={18} /> Join with microphone and camera
        </button>
        <button disabled={busy} className="btn btn-ghost btn-full" onClick={() => request(onAudioOnly)}>
          <Icon name="volume" size={18} /> Continue with audio only
        </button>
        <button className="btn btn-ghost btn-full" onClick={onLeave}>Leave room</button>
      </div>
    </dialog>
  );
}
