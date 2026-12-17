import { Hono } from 'hono';
import type { AppEnv, AuthUser, Env } from '../env';
import { originAllowed } from '../middleware/security';
import { HttpError } from '../lib/util';

/**
 * WebSocket entry point for real-time collaboration rooms.
 * Room names are "<kind>:<id>". Each kind registers an authorizer that throws
 * when the user may not join; the Durable Object only ever sees users that passed it.
 */
type RoomAuthorizer = (env: Env, user: AuthUser, id: string) => Promise<void>;
const authorizers: Record<string, RoomAuthorizer> = {};
export function registerRoom(kind: string, fn: RoomAuthorizer) {
  authorizers[kind] = fn;
}

export const collabRoutes = new Hono<AppEnv>();

collabRoutes.get('/:room', async (c) => {
  if (c.req.header('Upgrade') !== 'websocket') throw new HttpError(426, 'Expected a WebSocket upgrade.');
  // Browsers always send Origin on WebSocket handshakes; block cross-site socket hijacking.
  const origin = c.req.header('Origin');
  if (!origin || !originAllowed(c, origin)) throw new HttpError(403, 'Cross-origin connection blocked.', 'csrf');
  const room = c.req.param('room');
  const m = /^([a-z]+):([A-Za-z0-9_-]{1,64})$/.exec(room);
  const auth = m && authorizers[m[1]];
  if (!m || !auth) throw new HttpError(404, 'Unknown room.', 'not_found');
  const user = c.get('user');
  await auth(c.env, user, m[2]);
  const stub = c.env.COLLAB.get(c.env.COLLAB.idFromName(room));
  const headers = new Headers({ Upgrade: 'websocket', 'X-User-Id': user.id, 'X-User-Name': user.name });
  return stub.fetch('https://collab/connect', { headers });
});
