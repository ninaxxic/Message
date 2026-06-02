import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from './AuthContext';

type RealtimeEvent = Record<string, any> & { type: string };
type Listener = (event: RealtimeEvent) => void;

interface RealtimeContextType {
  connected: boolean;
  send: (event: RealtimeEvent) => void;
  subscribe: (listener: Listener) => () => void;
}

const RealtimeContext = createContext<RealtimeContextType>({
  connected: false,
  send: () => undefined,
  subscribe: () => () => undefined,
});

export const useRealtime = () => useContext(RealtimeContext);

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const listenersRef = useRef(new Set<Listener>());
  const pendingRef = useRef<string[]>([]);
  const reconnectTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!user) return;

    let closed = false;
    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${protocol}//${window.location.host}/api/realtime`);
      socketRef.current = socket;

      socket.onopen = () => {
        setConnected(true);
        for (const payload of pendingRef.current) socket.send(payload);
        pendingRef.current = [];
      };
      socket.onmessage = (message) => {
        try {
          const event = JSON.parse(message.data);
          listenersRef.current.forEach((listener) => listener(event));
        } catch (error) {
          console.error('Invalid realtime event', error);
        }
      };
      socket.onclose = () => {
        setConnected(false);
        if (!closed) {
          reconnectTimerRef.current = window.setTimeout(connect, 1200);
        }
      };
      socket.onerror = () => socket.close();
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      socketRef.current?.close();
      socketRef.current = null;
      setConnected(false);
    };
  }, [user]);

  const send = useCallback((event: RealtimeEvent) => {
    const payload = JSON.stringify(event);
    if (socketRef.current?.readyState === WebSocket.OPEN) {
      socketRef.current.send(payload);
    } else {
      pendingRef.current.push(payload);
    }
  }, []);

  const subscribe = useCallback((listener: Listener) => {
    listenersRef.current.add(listener);
    return () => listenersRef.current.delete(listener);
  }, []);

  const value = useMemo(() => ({ connected, send, subscribe }), [connected, send, subscribe]);

  return (
    <RealtimeContext.Provider value={value}>
      {children}
    </RealtimeContext.Provider>
  );
}
