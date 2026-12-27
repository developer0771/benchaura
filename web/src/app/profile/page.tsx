// ─── app/profile/page.tsx ─────────────────────────────────────────────────────
// User profile page — now backed by Firestore, not localStorage.

'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { signOut } from 'firebase/auth';
import { auth } from '@/lib/firebase';
import { clearRoomHistory, getUserProfile, type UserProfile } from '@/lib/firestore';
import { useAuthStore } from '@/store/useAuthStore';
import { getInitials } from '@/lib/utils';
import { Icon } from '@/components/ui/Icon';

export default function ProfilePage() {
  const router = useRouter();
  const { student, clearSession, firebaseUser, isAuthLoading } = useAuthStore();
  const uid = student?.uid === firebaseUser?.uid ? student?.uid : undefined;
  const [profile, setProfile]   = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [clearFailed, setClearFailed] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);

  // Load Firestore profile (richer than cached student object)
  useEffect(() => {
    setProfile(null);
    setClearFailed(false);
    if (!uid) {
      setIsLoading(false);
      return;
    }
    let active = true;
    setIsLoading(true);
    getUserProfile(uid)
      .then(p => { if (active) setProfile(p); })
      .catch(() => { if (active) setProfile(null); })
      .finally(() => { if (active) setIsLoading(false); });
    return () => { active = false; };
  }, [uid]);

  async function handleClearHistory() {
    if (!uid || clearing || !confirm('Clear your recent rooms? Rooms and messages will not be deleted.')) return;
    setClearing(true);
    setClearFailed(false);
    try {
      await clearRoomHistory(uid);
      setProfile(current => current?.uid === uid ? { ...current, roomHistory: [] } : current);
    } catch {
      if (auth.currentUser?.uid === uid) setClearFailed(true);
    } finally {
      setClearing(false);
    }
  }

  async function handleSignOut() {
    if (!confirm('Sign out of Benchaura?')) return;
    setSigningOut(true);
    setSignOutFailed(false);
    try {
      await signOut(auth);
      clearSession();
      router.replace('/');
    } catch {
      setSignOutFailed(true);
      setSigningOut(false);
    }
  }

  if (isAuthLoading || isLoading) {
    return (
      <div className="page-profile" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', position: 'relative' }}>
        <div className="bg-orbs"><div className="bg-orb orb-1" /></div>
        <div className="noise-overlay" />
        <p style={{ color: 'var(--text-muted)', position: 'relative', zIndex: 1 }}>Loading profile…</p>
      </div>
    );
  }

  if (!uid || !student) {
    return (
      <div className="page-profile" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', position: 'relative' }}>
        <div className="bg-orbs"><div className="bg-orb orb-1" /></div>
        <div className="noise-overlay" />
        <div className="profile-card" style={{ textAlign: 'center', maxWidth: 400, position: 'relative', zIndex: 1 }}>
          <p style={{ color: 'var(--text-muted)', marginBottom: 20 }}>No session found.</p>
          <Link href="/join" className="btn btn-primary btn-full">Join a Room</Link>
        </div>
      </div>
    );
  }

  const initials = getInitials(student.name);
  const displayProfile = profile?.uid === uid ? profile : { ...student, roomHistory: [] };

  return (
    <div className="page-profile">
      <div className="bg-orbs"><div className="bg-orb orb-1" /></div>
      <div className="noise-overlay" />

      <header className="navbar">
        <Link href="/" className="nav-brand">
          <span className="logo-icon">⬡</span>
          <span className="logo-text">Benchaura</span>
        </Link>
        <nav className="nav-links">
          {student.currentRoomCode && (
            <Link href={`/room/${student.currentRoomCode}`} className="btn btn-sm">
              Back to Room
            </Link>
          )}
        </nav>
      </header>

      <main className="profile-main">
        <div className="profile-card">
          {/* Avatar */}
          <div className="profile-avatar">{initials}</div>
          <h1 className="profile-name">{student.name}</h1>
          <p className="profile-course">{displayProfile.course}</p>

          {/* Details */}
          <div className="profile-details">
            {([
              { icon: 'mail',  label: 'Email',        value: student.email },
              { icon: 'user',  label: 'Course',       value: displayProfile.course },
              { icon: 'key',   label: 'Current Room', value: student.currentRoomCode || '—' },
              { icon: 'crown', label: 'Role',         value: student.isHost ? 'Room Host' : 'Participant' },
              { icon: 'shield', label: 'Auth Status', value: firebaseUser ? 'Signed in' : 'Not verified' },
            ] as const).map(({ icon, label, value }) => (
              <div key={label} className="detail-row">
                <span className="detail-icon"><Icon name={icon} size={18} /></span>
                <div>
                  <span className="detail-label">{label}</span>
                  <span className="detail-value">{value}</span>
                </div>
              </div>
            ))}
          </div>

          {/* Room history */}
          {displayProfile.roomHistory && displayProfile.roomHistory.length > 0 && (
            <div className="room-history">
              <h3>Recent Rooms</h3>
              <div className="history-chips">
                {displayProfile.roomHistory.map(code => (
                  <Link key={code} href={{ pathname: '/join', query: { room: code } }} className="history-chip">{code}</Link>
                ))}
              </div>
              <button className="btn btn-ghost btn-sm" onClick={handleClearHistory} disabled={clearing}>
                {clearing ? 'Clearing…' : 'Clear history'}
              </button>
              {clearFailed && <p role="alert">Could not clear history. Please retry.</p>}
            </div>
          )}

          {/* Actions */}
          <div className="profile-actions">
            {student.currentRoomCode && (
              <Link href={`/room/${student.currentRoomCode}`} className="btn btn-primary">
                <span>Rejoin Room</span>
                <Icon name="arrowRight" size={16} />
              </Link>
            )}
            <Link href="/join?new=1" className="btn btn-ghost">
              <Icon name="sparkle" size={16} />
              <span>New Room</span>
            </Link>
            {signOutFailed && <p role="alert">Could not sign out. Please retry.</p>}
            <button className="btn btn-danger" disabled={signingOut} onClick={handleSignOut}>
              <Icon name="phoneOff" size={16} />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
