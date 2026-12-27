// ─── components/room/ChatPanel.tsx ──────────────────────────────────────────
// Real-time chat sidebar powered by Firestore.
// v3 polish: avatar bubbles per sender + HH:MM timestamps + grouped messages.

'use client';
import { Fragment, useState, useEffect, useRef } from 'react';
import { useRoomStore } from '@/store/useRoomStore';
import { type ChatMessage } from '@/lib/firestore';
import { avatarGradient, formatChatTime, getInitials } from '@/lib/utils';
import { Icon } from '@/components/ui/Icon';

interface ChatPanelProps {
  messages: ChatMessage[];
  onSend: (text: string) => Promise<boolean>;
  currentUid: string;
  isSending: boolean;
  chatFailed: boolean;
  retryChat: () => void;
}

export function ChatPanel({ messages, onSend, currentUid, isSending, chatFailed, retryChat }: ChatPanelProps) {
  const [input, setInput]   = useState('');
  const [failed, setFailed] = useState('');
  const [search, setSearch] = useState('');
  const query = search.trim().toLocaleLowerCase();
  const visible = query ? messages.filter(message =>
    message.text.toLocaleLowerCase().includes(query) ||
    message.senderName.toLocaleLowerCase().includes(query)) : messages;
  const revision = useRef(0);
  const history = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [hasNew, setHasNew] = useState(false);
  const { chatOpen, toggleChat } = useRoomStore();
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!chatOpen) return;
    const opener = document.activeElement;
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, [chatOpen]);

  function showLatest() {
    const list = history.current;
    if (list) list.scrollTop = list.scrollHeight;
    follow.current = true;
    setHasNew(false);
  }

  const last = messages[messages.length - 1];
  useEffect(() => {
    if (query && history.current) history.current.scrollTop = 0;
    if (!query) follow.current = true;
  }, [query]);
  useEffect(() => {
    if (!chatOpen) {
      follow.current = true;
      return;
    }
    if (query) return;
    if (follow.current || last?.senderUid === currentUid) showLatest();
    else setHasNew(true);
  }, [last?.id, last?.senderUid, currentUid, chatOpen, query]);

  async function handleSend() {
    const text = input.trim();
    if (!text || isSending || (failed && failed !== input)) return;
    const sentRevision = revision.current;
    const sent = await onSend(text);
    if (!sent) {
      setFailed(input);
      return;
    }
    if (revision.current === sentRevision) setInput('');
    setSearch('');
    showLatest();
    if (failed === input) setFailed('');
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSend();
    }
  }

  // Group consecutive messages by the same sender within a 2-minute window.
  // Only the first message of a group shows the avatar + name + time header.
  type Grouped = ChatMessage & { showHeader: boolean; day?: string };
  const dayOf = (msg?: ChatMessage) => msg?.createdAt && Number.isFinite(msg.createdAt.seconds)
    ? new Date(msg.createdAt.seconds * 1000).toLocaleDateString() : undefined;
  const grouped: Grouped[] = visible.map((msg, i) => {
    const prev = visible[i - 1];
    const day = dayOf(msg);
    if (!prev || day !== dayOf(prev)) return { ...msg, showHeader: true, day };
    if (query) return { ...msg, showHeader: true };

    const sameSender = prev.senderUid === msg.senderUid;
    const prevTime = msg.createdAt && prev.createdAt
      ? (msg.createdAt.seconds ?? 0) - (prev.createdAt.seconds ?? 0)
      : Infinity;
    const tooFarApart = Math.abs(prevTime) > 120; // 2 min
    return { ...msg, showHeader: !sameSender || tooFarApart };
  });

  return (
    <aside id="room-chat" aria-label="Room chat" className={`chat-panel${chatOpen ? ' open' : ''}`}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          if (search) { event.preventDefault(); setSearch(''); return; }
          toggleChat();
        }
      }}>
      <div className="chat-header">
        <span className="chat-header-title"><Icon name="chat" size={16} /> Room Chat</span>
        <button ref={closeButton} className="icon-btn" onClick={toggleChat} aria-label="Close chat">
          <Icon name="close" size={16} />
        </button>
      </div>

      <div style={{ padding: '8px 12px' }}>
        <input type="search" value={search} onChange={event => setSearch(event.target.value)}
          aria-label="Search recent messages or senders" placeholder="Search recent messages" className="form-input" />
        {query && <div className="chat-system" role="status">{visible.length} matching messages</div>}
      </div>
      <div className="chat-messages" role="log" aria-label="Messages" tabIndex={0} ref={history} onScroll={event => {
        const list = event.currentTarget;
        follow.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
        if (follow.current) setHasNew(false);
      }}>

        {grouped.map(msg => {
          const isSelf = msg.senderUid === currentUid;
          const initials = getInitials(msg.senderName || '?');
          const gradient = avatarGradient(msg.senderUid || msg.senderName || 'x');
          const time = formatChatTime(msg.createdAt);

          return (
            <Fragment key={msg.id}>
            {msg.day && <div className="chat-system">{msg.day}</div>}
            <div
              className={`chat-msg${isSelf ? ' self' : ''}${msg.showHeader ? '' : ' chat-msg-follow'}`}
            >
              {/* Left: avatar (only first msg in a group, hidden for self) */}
              {!isSelf && (
                msg.showHeader ? (
                  <div className="chat-avatar" style={{ background: gradient }} title={msg.senderName}>
                    {initials}
                  </div>
                ) : (
                  <div className="chat-avatar-spacer" aria-hidden="true" />
                )
              )}

              <div className="chat-bubble-wrap">
                {msg.showHeader && (
                  <div className="chat-meta">
                    <span className="chat-from">{isSelf ? 'You' : msg.senderName}</span>
                    {time && <span className="chat-time">· {time}</span>}
                  </div>
                )}
                {/* React auto-escapes textContent — no XSS risk */}
                <span className="chat-text">{msg.text}</span>
              </div>
            </div>
            </Fragment>
          );
        })}

      </div>
      {hasNew && !query && (
        <button className="btn btn-ghost btn-sm" onClick={showLatest}>New messages</button>
      )}

      {chatFailed && (
        <div className="chat-system" role="alert">
          Chat updates stopped.
          <button className="btn btn-ghost btn-sm" onClick={retryChat}>Reconnect chat</button>
        </div>
      )}
      {failed && (
        <div className="chat-system" role="alert">
          Message not sent.
          <button className="btn btn-ghost btn-sm" disabled={isSending}
            onClick={() => setFailed('')}>Dismiss</button>
          {failed !== input && (
            <button className="btn btn-ghost btn-sm" disabled={isSending}
              onClick={async () => { if (await onSend(failed)) setFailed(''); }}>Retry previous</button>
          )}
        </div>
      )}
      <div className="chat-input-row">
        <textarea
          rows={2}
          placeholder="Type a message…"
          maxLength={500}
          value={input}
          onChange={e => {
            if (failed === input) setFailed('');
            revision.current++;
            setInput(e.target.value);
          }}
          onKeyDown={handleKeyDown}
          aria-label="Room message"
        />
        <button
          className="btn btn-primary btn-sm"
          onClick={handleSend}
          disabled={!input.trim() || isSending || (!!failed && failed !== input)}
        >
          {isSending ? 'Sending' : failed && failed === input ? 'Retry' : 'Send'}
        </button>
      </div>
    </aside>
  );
}
