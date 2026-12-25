// web/src/hooks/useSocket.ts — v2
// KEY CHANGE FROM v1:
//   Sends Firebase ID token in socket handshake auth so the server
//   can verify the user's identity. Without this, anyone can claim any uid.
//
// Resolve the current Firebase token for every Socket.IO handshake.

'use client';
import { useEffect, useState, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import { auth } from '@/lib/firebase';

const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL || 'http://localhost:4000';

export interface SocketError {
  code: string;
  message: string;
}

interface UseSocketOptions {
  enabled?: boolean;
}

export function useSocket({ enabled = true }: UseSocketOptions = {}) {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [socketError, setSocketError] = useState<SocketError | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    const client = io(SOCKET_URL, {
      autoConnect: false,
      auth: async send => {
        const user = auth.currentUser;
        const token = await user?.getIdToken().catch(() => undefined);
        if (!disposed) send({ token: user === auth.currentUser ? token : undefined });
      },
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 5,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      timeout: 10_000,
    });

    client.on('connect', () => {
      setIsConnected(true);
      setSocketError(null);
    });
    client.on('disconnect', () => setIsConnected(false));
    client.on('connect_error', err => {
      setSocketError({ code: 'CONNECTION_ERROR', message: err.message });
      setIsConnected(false);
    });
    client.on('error', (err: SocketError) => setSocketError(err));
    client.on('server-shutdown', ({ message }: { message: string }) => {
      setSocketError({ code: 'SERVER_SHUTDOWN', message });
    });

    setSocket(client);
    client.connect();
    return () => {
      disposed = true;
      client.removeAllListeners();
      client.disconnect();
      setSocket(null);
      setIsConnected(false);
      setSocketError(null);
    };
  }, [enabled]);

  const clearError = useCallback(() => setSocketError(null), []);
  const reconnect = useCallback(() => {
    if (!socket) return;
    setSocketError(null);
    socket.disconnect().connect();
  }, [socket]);

  return {
    socket,
    isConnected,
    socketError,
    clearError,
    reconnect,
  };
}
