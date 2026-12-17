import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';

/**
 * CollabRoom — one Durable Object instance per collaborative surface
 * (a drawing sheet, a 3D model, a conversation). It relays real-time events
 * between connected clients and tracks presence.
 *
 * Persistence is NOT done here: clients save annotations through the REST API
 * (which enforces permissions and writes to D1), then the API calls
 * `broadcast` on this room so other viewers refresh the changed item. The room
 * therefore never becomes a source of truth and can be evicted at any time.
 *
 * Uses the WebSocket Hibernation API so idle rooms cost nothing.
 */
interface Attachment {
  userId: string;
  userName: string;
  connId: string;
}

export class CollabRoom extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.endsWith('/broadcast') && request.method === 'POST') {
      const msg = await request.text();
      this.send(msg, null);
      return new Response('ok');
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected websocket', { status: 426 });
    }
    // These headers are set by the Worker after it authenticated the user and
    // checked access to the room. The DO is not reachable from the internet directly.
    const userId = request.headers.get('X-User-Id');
    const userName = request.headers.get('X-User-Name') ?? 'User';
    if (!userId) return new Response('Unauthorized', { status: 401 });

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const connId = crypto.randomUUID();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ userId, userName, connId } satisfies Attachment);
    server.send(JSON.stringify({ type: 'hello', connId, presence: this.presence() }));
    this.send(JSON.stringify({ type: 'presence', presence: this.presence() }), null);
    return new Response(null, { status: 101, webSocket: client });
  }

  private presence() {
    const seen = new Map<string, { userId: string; userName: string; connections: number }>();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (!a) continue;
      const p = seen.get(a.userId) ?? { userId: a.userId, userName: a.userName, connections: 0 };
      p.connections++;
      seen.set(a.userId, p);
    }
    return [...seen.values()];
  }

  private send(msg: string, except: WebSocket | null) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try {
        ws.send(msg);
      } catch {
        /* socket closing */
      }
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string' || message.length > 8192) return;
    let data: { type?: string; [k: string]: unknown };
    try {
      data = JSON.parse(message);
    } catch {
      return;
    }
    const a = ws.deserializeAttachment() as Attachment;
    // Clients may only relay ephemeral signals (cursor position, camera pose,
    // "I changed item X, please refetch"). Each is stamped with the server-known identity.
    const allowed = new Set(['cursor', 'camera', 'changed', 'typing', 'ping']);
    if (!data.type || !allowed.has(data.type)) return;
    if (data.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong' }));
      return;
    }
    this.send(JSON.stringify({ ...data, from: { userId: a.userId, userName: a.userName, connId: a.connId } }), ws);
  }

  async webSocketClose(ws: WebSocket) {
    ws.close();
    this.send(JSON.stringify({ type: 'presence', presence: this.presence().filter(() => true) }), ws);
  }

  async webSocketError(ws: WebSocket) {
    this.send(JSON.stringify({ type: 'presence', presence: this.presence() }), ws);
  }
}

/** Broadcast a server-originated event to everyone in a room. */
export async function broadcast(env: Env, room: string, event: Record<string, unknown>): Promise<void> {
  try {
    const stub = env.COLLAB.get(env.COLLAB.idFromName(room));
    await stub.fetch('https://collab/broadcast', { method: 'POST', body: JSON.stringify(event) });
  } catch {
    // Real-time is best-effort; data is already persisted in D1.
  }
}
