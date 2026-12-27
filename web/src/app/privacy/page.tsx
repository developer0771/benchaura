import Link from 'next/link';

export const metadata = { title: 'Privacy | Benchaura' };

export default function PrivacyPage() {
  return (
    <main style={{ maxWidth: 720, margin: 'auto', padding: '48px 24px', lineHeight: 1.7 }}>
      <Link className="nav-brand" href="/">Benchaura</Link>
      <h1 style={{ marginBlock: 24 }}>Privacy and room data</h1>
      <article style={{ display: 'grid', gap: 16 }}>
        <h2>Account and device</h2>
        <p>Firebase handles sign-in. Benchaura stores your name, email address, course and up to
          ten recent room codes in Firestore. This browser also keeps a copy of your student
          profile and current room so you can return after a refresh.</p>
        <h2>Calls and messages</h2>
        <p>People with the code can sign in and join your room. Your display name, raised hand
          and reactions are visible to participants. LiveKit routes microphone, camera and
          shared screen streams. Audio-only entry leaves your camera off.</p>
        <p>Room details and chat messages are stored in Firestore. Leaving a call does not erase
          the chat or invalidate an invitation. Avoid sharing sensitive details in chat.</p>
        <h2>Your choices</h2>
        <p>Use your <Link href="/profile" style={{ textDecoration: 'underline' }}>profile</Link> to
          clear recent room codes or sign out on a shared device. Clearing history does not
          delete rooms or messages. Camera and microphone permissions can also be revoked
          in your browser settings.</p>
      </article>
    </main>
  );
}
