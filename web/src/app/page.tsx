// ─── app/page.tsx ─────────────────────────────────────────────────────────────
// Landing page — migrated from index.html to Next.js.
// Differences from original:
// • Navbar scroll uses useEffect
// • All event handlers are proper React onClick/onChange

'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Icon } from '@/components/ui/Icon';

export default function HomePage() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    function dismiss(event: Event) {
      const target = event.target as Node;
      if (!navigation.current?.contains(target) && !toggle.current?.contains(target)) setMenuOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      toggle.current?.focus();
    }
    document.addEventListener('keydown', escape);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('pointerdown', dismiss);
    return () => {
      document.removeEventListener('keydown', escape);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('pointerdown', dismiss);
    };
  }, [menuOpen]);

  // Navbar scroll effect
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 40);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <div className="page-home">
      {/* Ambient background */}
      <div className="bg-orbs">
        <div className="bg-orb orb-1" />
        <div className="bg-orb orb-2" />
      </div>
      <div className="noise-overlay" />

      {/* Navbar */}
      <header className={`navbar${scrolled ? ' scrolled' : ''}`}>
        <div className="nav-brand">
          <span className="logo-icon">⬡</span>
          <span className="logo-text">Benchaura</span>
        </div>
        <nav className="nav-links">
          <a href="#features">Features</a>
          <a href="#how">How it Works</a>
          <Link href="/join?mode=join" className="btn btn-sm btn-primary">Join Room</Link>
        </nav>
        <button ref={toggle} className="hamburger" onClick={() => setMenuOpen(o => !o)}
          aria-expanded={menuOpen} aria-controls={menuOpen ? 'mobile-nav' : undefined} aria-label="Menu">☰</button>
      </header>

      {/* Mobile nav */}
      {menuOpen && (
        <div id="mobile-nav" ref={navigation} className="mobile-nav open" role="navigation" aria-label="Mobile">
          <a href="#features" onClick={() => setMenuOpen(false)}>Features</a>
          <a href="#how"      onClick={() => setMenuOpen(false)}>How it Works</a>
          <Link href="/join?mode=join" onClick={() => setMenuOpen(false)}>Join Room</Link>
        </div>
      )}

      {/* Hero */}
      <section className="hero">
        <div className="hero-badge">
          <span className="badge-dot" />
          Free for all students
        </div>
        <h1 className="hero-title">
          Study Together.<br />
          <span className="gradient-text">Grow Together.</span>
        </h1>
        <p className="hero-sub">
          Benchaura is a real-time video collaboration platform built for students.
          Create a room, invite your class, and learn side by side — no downloads needed.
        </p>
        <div className="hero-cta">
          <Link href="/join?new=1" className="btn btn-primary btn-lg">
            <span>Start a Room</span>
            <Icon name="arrowRight" size={16} />
          </Link>
          <a href="#how" className="btn btn-ghost btn-lg">See how it works</a>
        </div>

        {/* Live demo preview */}
        <div className="hero-preview">
          <div className="preview-bar">
            <div className="preview-dots"><span /><span /><span /></div>
            <span className="preview-title">benchaura.app/room/CS4-AB2X</span>
          </div>
          <div className="preview-body">
            <div className="preview-grid">
              {[
                { initial: 'A', name: 'Arjun (You)', gradient: 'linear-gradient(135deg,#00c896,#0084ff)', active: true },
                { initial: 'P', name: 'Priya',       gradient: 'linear-gradient(135deg,#f59e0b,#ef4444)', active: false },
                { initial: 'R', name: 'Rohan',       gradient: 'linear-gradient(135deg,#8b5cf6,#ec4899)', active: false },
                { initial: 'S', name: 'Sneha',       gradient: 'linear-gradient(135deg,#10b981,#3b82f6)', active: false },
              ].map((p) => (
                <div key={p.name} className={`preview-card${p.active ? ' active' : ''}`}>
                  <div className="preview-avatar" style={{ background: p.gradient }}>{p.initial}</div>
                  <span className="preview-name">{p.name}</span>
                  {p.active && <span className="preview-live">● LIVE</span>}
                </div>
              ))}
            </div>
            <div className="preview-controls">
              <span className="pc-btn"><Icon name="mic" size={14} /></span>
              <span className="pc-btn"><Icon name="video" size={14} /></span>
              <span className="pc-btn"><Icon name="screen" size={14} /></span>
              <span className="pc-btn"><Icon name="chat" size={14} /></span>
              <span className="pc-btn red"><Icon name="phoneOff" size={14} /> Leave</span>
            </div>
          </div>
        </div>
      </section>

      <section className="stats-bar" aria-label="Shared timer presets">
        {[25, 50, 5, 15].map(minutes => (
          <div key={minutes} className="stat">
            <span className="stat-num">{minutes}m</span>
            <span className="stat-label">{minutes >= 25 ? 'Focus' : 'Break'}</span>
          </div>
        ))}
      </section>

      {/* Features */}
      <section className="features" id="features">
        <div className="section-label">Platform Features</div>
        <h2 className="section-title">Everything your study group needs</h2>
        <div className="features-grid">
          {([
            { icon: 'hd',      title: 'HD Video Conferencing', desc: 'Crystal-clear video with adaptive quality that works even on slower connections.', large: true  },
            { icon: 'chat',    title: 'Live Chat',             desc: 'Share links, ask questions, and collaborate in real-time — backed by Firebase.',      large: false },
            { icon: 'screen',  title: 'Screen Sharing',        desc: 'Share your screen, slides, or code with one click. Perfect for group problem solving.', large: false },
            { icon: 'lock',    title: 'Room Invitations',      desc: 'Anyone signed in with the room code can join. Share it only with your study group.', large: true },
            { icon: 'volume',  title: 'Noise Control',         desc: 'Mute/unmute your mic anytime. See who is speaking in real time.',                    large: false },
            { icon: 'devices', title: 'Works Everywhere',      desc: 'Runs in any modern browser on desktop, tablet, or mobile. Zero downloads.',           large: false },
          ] as const).map((f) => (
            <div key={f.title} className={`feature-card${f.large ? ' feature-large' : ''}`}>
              <div className="feature-icon"><Icon name={f.icon} size={22} /></div>
              <h3>{f.title}</h3>
              <p>{f.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* How it works */}
      <section className="how" id="how">
        <div className="section-label">Simple Process</div>
        <h2 className="section-title">Start a study session</h2>
        <div className="steps">
          {[
            { num: '01', title: 'Sign in', desc: 'Use Google or register with your email address and password.' },
            { num: '02', title: 'Get a room code',    desc: 'A unique room code is generated. Share it with your study group.' },
            { num: '03', title: 'Study together',     desc: 'HD video, real-time chat, screen share — all in one place.' },
          ].map((s, i) => (
            <div key={s.num} style={{ display: 'contents' }}>
              <div className="step">
                <div className="step-num">{s.num}</div>
                <h3>{s.title}</h3>
                <p>{s.desc}</p>
              </div>
              {i < 2 && <div className="step-arrow">→</div>}
            </div>
          ))}
        </div>
        <div className="cta-center">
          <Link href="/join?new=1" className="btn btn-primary btn-lg">
            Create your room
            <Icon name="arrowRight" size={18} />
          </Link>
        </div>
      </section>

      {/* Footer */}
      <footer className="footer">
        <div className="footer-brand">
          <span className="logo-icon">⬡</span>
          <span className="logo-text">Benchaura</span>
        </div>
        <p className="footer-tagline">Built for students, by students.</p>
        <div className="footer-links">
          <Link href="/join?mode=join">Join</Link>
          <Link href="/profile">Profile</Link>
          <Link href="/privacy">Privacy</Link>
        </div>
        <p className="footer-copy">© {new Date().getFullYear()} Benchaura. All rights reserved.</p>
      </footer>
    </div>
  );
}
