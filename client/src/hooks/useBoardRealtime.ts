import { useCallback, useEffect, useRef, useState } from 'react';

import type { BoardEvent, PresenceViewer } from '../lib/types';

export type RealtimeStatus = 'connecting' | 'live' | 'reconnecting';

interface ServerPresenceMessage {
  type: 'presence';
  boardId: string;
  viewers: PresenceViewer[];
}

type ServerMessage =
  | { type: 'ready'; connectionId: string; user: { id: string; name: string; kind: string } }
  | { type: 'subscribed'; boardId: string }
  | ServerPresenceMessage
  | { type: 'pong' }
  | { type: 'error'; code: string; message: string }
  | BoardEvent;

function realtimeUrl(): string {
  const apiBase = import.meta.env.VITE_API_URL as string | undefined;
  if (apiBase) {
    const url = new URL(apiBase, window.location.origin);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = '/ws';
    url.search = '';
    url.hash = '';
    return url.toString();
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

const MAX_RECONNECT_DELAY_MS = 10_000;

export interface BoardRealtime {
  status: RealtimeStatus;
  presence: PresenceViewer[];
  setViewingTask: (taskId: string | null) => void;
}

/**
 * Keeps one WebSocket subscribed to a board's realtime channel while the board
 * page is mounted, reconnects with exponential backoff, exposes presence and
 * forwards board events to `onEvent`.
 */
export function useBoardRealtime(
  boardId: string | null | undefined,
  onEvent: (event: BoardEvent) => void,
): BoardRealtime {
  const [status, setStatus] = useState<RealtimeStatus>('connecting');
  const [presence, setPresence] = useState<PresenceViewer[]>([]);

  const onEventRef = useRef(onEvent);
  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  const socketRef = useRef<WebSocket | null>(null);
  const subscribedRef = useRef(false);
  const viewingTaskRef = useRef<string | null>(null);

  const setViewingTask = useCallback((taskId: string | null) => {
    viewingTaskRef.current = taskId;
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN && subscribedRef.current) {
      socket.send(JSON.stringify({ type: 'viewing', taskId }));
    }
  }, []);

  useEffect(() => {
    if (!boardId) return;

    let disposed = false;
    let attempt = 0;
    let reconnectTimer: number | undefined;

    viewingTaskRef.current = null;
    subscribedRef.current = false;
    setPresence([]);
    setStatus('connecting');

    const connect = () => {
      if (disposed) return;
      setStatus(attempt === 0 ? 'connecting' : 'reconnecting');

      const socket = new WebSocket(realtimeUrl());
      socketRef.current = socket;

      socket.onopen = () => {
        if (disposed) {
          socket.close();
          return;
        }
        socket.send(JSON.stringify({ type: 'subscribe', boardId }));
      };

      socket.onmessage = (event) => {
        if (disposed) return;
        let message: ServerMessage;
        try {
          message = JSON.parse(String(event.data)) as ServerMessage;
        } catch {
          return;
        }

        if (message.type === 'subscribed') {
          if (message.boardId !== boardId) return;
          subscribedRef.current = true;
          attempt = 0;
          setStatus('live');
          if (viewingTaskRef.current) {
            socket.send(JSON.stringify({ type: 'viewing', taskId: viewingTaskRef.current }));
          }
          return;
        }

        if (message.type === 'presence') {
          if (message.boardId === boardId) setPresence(message.viewers);
          return;
        }

        if (message.type === 'ready' || message.type === 'pong' || message.type === 'error') {
          return;
        }

        onEventRef.current(message);
      };

      socket.onclose = () => {
        if (disposed) return;
        subscribedRef.current = false;
        if (socketRef.current === socket) socketRef.current = null;
        setPresence([]);
        setStatus('reconnecting');
        const delay = Math.min(1000 * 2 ** attempt, MAX_RECONNECT_DELAY_MS);
        attempt += 1;
        reconnectTimer = window.setTimeout(connect, delay);
      };

      socket.onerror = () => {
        // The browser follows up with `close`; reconnection is handled there.
      };
    };

    connect();

    return () => {
      disposed = true;
      subscribedRef.current = false;
      viewingTaskRef.current = null;
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      const socket = socketRef.current;
      socketRef.current = null;
      socket?.close();
      setPresence([]);
    };
  }, [boardId]);

  return { status, presence, setViewingTask };
}
