// ─── hooks/useChat.ts ────────────────────────────────────────────────────────
// Real-time chat backed by Firestore.
// Every message goes to the database → Firestore pushes to ALL subscribers.
// This replaces the old DOM-only chat that nobody else could see.

'use client';
import { useState, useEffect, useCallback } from 'react';
import { sendMessage, subscribeToMessages, type ChatMessage } from '@/lib/firestore';
import { useRoomStore } from '@/store/useRoomStore';

interface UseChatProps {
  roomCode: string;
  uid: string;
  name: string;
}

interface UseChatReturn {
  messages: ChatMessage[];
  send: (text: string) => Promise<boolean>;
  isSending: boolean;
  chatFailed: boolean;
  retryChat: () => void;
}

export function useChat({ roomCode, uid, name }: UseChatProps): UseChatReturn {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [chatFailed, setChatFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const incrementUnread = useRoomStore(s => s.incrementUnread);

  // ── Subscribe to Firestore messages in real-time ─────────────────────────
  useEffect(() => {
    setMessages([]);
    useRoomStore.getState().clearUnread();
  }, [roomCode, uid]);

  useEffect(() => {
    setChatFailed(false);
    if (!roomCode || !uid) return;

    const unsubscribe = subscribeToMessages(roomCode, uid, (newMessages, unread) => {
      setMessages(newMessages);
      if (unread) incrementUnread(unread);
    }, () => setChatFailed(true));

    // Cleanup: unsubscribe from Firestore when leaving the room
    // Without this, you'd have dangling listeners causing memory leaks and
    // "can't update state on unmounted component" errors
    return unsubscribe;
  }, [roomCode, uid, incrementUnread, attempt]);

  // ── Send a message ───────────────────────────────────────────────────────
  const send = useCallback(async (text: string) => {
    if (!text.trim() || isSending || !uid || !roomCode) return false;
    setIsSending(true);
    try {
      await sendMessage(roomCode, { uid, name }, text);
      return true;
    } catch (err) {
      console.error('[Chat] Failed to send message:', err);
      return false;
    } finally {
      setIsSending(false);
    }
  }, [roomCode, uid, name, isSending]);

  return { messages, send, isSending, chatFailed, retryChat: () => setAttempt(n => n + 1) };
}
