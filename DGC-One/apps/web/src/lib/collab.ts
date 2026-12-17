import { useEffect, useRef, useState } from 'react';

export interface Presence {
  userId: string;
  userName: string;
  connections: number;
}

export interface RoomEvent {
  type: string;
  from?: { userId: string; userName: string; connId: string };
  [k: string]: unknown;
}

/** A random id for this browser tab, so it can ignore echoes of its own changes. */
export const CLIENT_ID = Math.random().toString(36).slice(2, 12);

/**
 * Joins a real-time room (e.g. "sheet:<id>") over WebSocket. Reconnects with
 * back-off. Data is always saved over REST first; the room only says "X changed".
 */
export function useRoom(room: string | null, onEvent: (e: RoomEvent) => void) {
  const [presence, setPresence] = useState<Presence[]>([]);
  const [connected, setConnected] = useState(false);
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const sock = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!room) return;
    let closed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${location.host}/api/collab/${encodeURIComponent(room)}`);
      sock.current = ws;
      ws.onopen = () => {
        attempt = 0;
        setConnected(true);
        ping = setInterval(() => ws.readyState === 1 && ws.send('{"type":"ping"}'), 30_000);
      };
      ws.onmessage = (ev) => {
        let e: RoomEvent;
        try {
          e = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (e.type === 'hello' || e.type === 'presence') setPresence((e.presence as Presence[]) ?? []);
        if (e.type === 'pong') return;
        handler.current(e);
      };
      ws.onclose = () => {
        clearInterval(ping);
        setConnected(false);
        sock.current = null;
        if (closed) return;
        attempt++;
        timer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5)));
        // A reconnect may have missed events: let the page refetch.
        handler.current({ type: 'reconnect' });
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      clearInterval(ping);
      sock.current?.close();
      setPresence([]);
    };
  }, [room]);

  const send = (e: Record<string, unknown>) => {
    if (sock.current?.readyState === 1) sock.current.send(JSON.stringify(e));
  };
  return { presence, connected, send };
}
