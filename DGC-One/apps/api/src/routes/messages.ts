import { Hono, type Context } from 'hono';
import type { AppEnv, AuthUser, Env } from '../env';
import { broadcast } from '../collab';
import { notifyStmt } from '../lib/audit';
import { has, projectAccess, requirePerm, visibleProjectsClause } from '../lib/authz';
import { registerFileChecker, type FileRow } from '../lib/files';
import { HttpError, clampInt, newId, nowIso } from '../lib/util';
import { body, z } from '../lib/validate';

/**
 * Messaging between the people running a project.
 *
 *  - Project conversations: everyone who can see the project can read and post.
 *    Each project has a default "General" conversation; more topics can be added.
 *  - Direct (1:1) and group conversations: members only.
 *  - Messages can carry photos and files (uploaded first with purpose "attachment").
 *
 * All access is checked here on the server. Subcontractors only see their assigned
 * projects and can only start conversations with people who share a project with them.
 * New messages are pushed live over the "chat:<id>" collaboration room; the browser
 * also polls as a fallback.
 */
export const messageRoutes = new Hono<AppEnv>();

interface ConvRow {
  id: string;
  kind: 'project' | 'direct' | 'group';
  project_id: string | null;
  title: string | null;
  is_default: number;
  created_by: string | null;
  created_at: string;
  last_message_at: string | null;
  archived_at: string | null;
}

const PHOTO_EXT = ['jpg', 'jpeg', 'png', 'webp', 'heic'];

/** Throws 404 when the user may not see this conversation. */
async function loadConversation(env: Env, user: AuthUser, id: string): Promise<ConvRow> {
  if (!has(user, 'messages.use')) throw new HttpError(403, 'You do not have access to messaging.', 'forbidden');
  const conv = await env.DB.prepare('SELECT * FROM conversations WHERE id = ?').bind(id).first<ConvRow>();
  if (!conv || !(await canSee(env, user, conv))) throw new HttpError(404, 'Conversation not found.', 'not_found');
  return conv;
}

async function canSee(env: Env, user: AuthUser, conv: ConvRow): Promise<boolean> {
  if (conv.kind === 'project') {
    const a = await projectAccess(env.DB, user, conv.project_id!).catch(() => null);
    return !!a;
  }
  const m = await env.DB.prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?').bind(conv.id, user.id).first();
  return !!m;
}

/** Room authorizer for live updates. */
export async function authorizeChatRoom(env: Env, user: AuthUser, id: string) {
  await loadConversation(env, user, id);
}

// Photos and files sent in a message are readable by whoever can read the conversation.
registerFileChecker('attachment', async (env: Env, user: AuthUser, f: FileRow) => {
  const rows = await env.DB.prepare(
    `SELECT c.* FROM message_attachments a JOIN messages m ON m.id = a.message_id JOIN conversations c ON c.id = m.conversation_id
      WHERE a.file_id = ? AND m.deleted_at IS NULL`,
  )
    .bind(f.id)
    .all<ConvRow>();
  if (!rows.results.length) return undefined;
  if (!has(user, 'messages.use')) return false;
  for (const conv of rows.results) if (await canSee(env, user, conv)) return true;
  return false;
});

/** Make sure every visible active project has its default conversation. */
async function ensureProjectConversations(env: Env, user: AuthUser) {
  const vis = visibleProjectsClause(user);
  const missing = await env.DB.prepare(
    `SELECT p.id FROM projects p WHERE ${vis.sql} AND p.status != 'archived'
       AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.project_id = p.id AND c.is_default = 1) LIMIT 200`,
  )
    .bind(...vis.binds)
    .all<{ id: string }>();
  if (!missing.results.length) return;
  const now = nowIso();
  await env.DB.batch(
    missing.results.map((p) =>
      env.DB.prepare("INSERT OR IGNORE INTO conversations (id, kind, project_id, title, is_default, created_at) VALUES (?, 'project', ?, 'General', 1, ?)").bind(newId('cnv'), p.id, now),
    ),
  );
}

function notify(c: Context<AppEnv>, room: string, event: Record<string, unknown>) {
  const p = broadcast(c.env, room, event);
  try {
    c.executionCtx.waitUntil(p);
  } catch {
    /* no execution context in some test paths */
  }
}

// ---------------------------------------------------------------- Conversation list

messageRoutes.get('/conversations', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'messages.use');
  await ensureProjectConversations(c.env, user);
  const vis = visibleProjectsClause(user);
  const projectId = c.req.query('projectId');
  const rows = await c.env.DB.prepare(
    `SELECT c.id, c.kind, c.project_id, c.title, c.is_default, c.created_at, c.last_message_at,
            p.name AS project_name, p.number AS project_number,
            me.last_read_at, me.muted,
            CASE WHEN c.kind != 'project' OR me.user_id IS NOT NULL
                      OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = c.project_id AND pm.user_id = ?)
                 THEN (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL AND m.user_id != ?
                         AND (me.last_read_at IS NULL OR m.created_at > me.last_read_at))
                 ELSE 0 END AS unread,
            (SELECT json_object('body', m.body, 'user', u.name, 'userId', m.user_id, 'at', m.created_at,
                                'files', (SELECT COUNT(*) FROM message_attachments a WHERE a.message_id = m.id))
               FROM messages m JOIN users u ON u.id = m.user_id
              WHERE m.conversation_id = c.id AND m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT 1) AS last_json
       FROM conversations c
       LEFT JOIN projects p ON p.id = c.project_id
       LEFT JOIN conversation_members me ON me.conversation_id = c.id AND me.user_id = ?
      WHERE c.archived_at IS NULL
        AND ((c.kind = 'project' AND ${vis.sql.replace(/\bp\.id\b/g, 'c.project_id')} AND p.status != 'archived')
             OR (c.kind != 'project' AND me.user_id IS NOT NULL))
        ${projectId ? 'AND c.project_id = ?' : ''}
      ORDER BY COALESCE(c.last_message_at, c.created_at) DESC
      LIMIT 300`,
  )
    .bind(user.id, user.id, user.id, ...vis.binds, ...(projectId ? [projectId] : []))
    .all<Record<string, unknown> & { id: string; kind: string; last_json: string | null; muted: number | null; unread: number }>();

  const ids = rows.results.filter((r) => r.kind !== 'project').map((r) => r.id);
  const members = new Map<string, { id: string; name: string; title: string | null }[]>();
  if (ids.length) {
    const ms = await c.env.DB.prepare(
      `SELECT cm.conversation_id, u.id, u.name, u.title FROM conversation_members cm JOIN users u ON u.id = cm.user_id
        WHERE cm.conversation_id IN (${ids.map(() => '?').join(',')}) ORDER BY u.name`,
    )
      .bind(...ids)
      .all<{ conversation_id: string; id: string; name: string; title: string | null }>();
    for (const m of ms.results) {
      const list = members.get(m.conversation_id) ?? [];
      list.push({ id: m.id, name: m.name, title: m.title });
      members.set(m.conversation_id, list);
    }
  }
  const items = rows.results.map(({ last_json, ...r }) => ({
    ...r,
    last: last_json ? JSON.parse(last_json) : null,
    members: r.kind === 'project' ? undefined : members.get(r.id) ?? [],
  }));
  const unread = items.reduce((n, x) => n + (x.muted ? 0 : Number(x.unread) || 0), 0);
  return c.json({ items, unread });
});

/** Small call for the navigation badge. */
messageRoutes.get('/unread', async (c) => {
  const user = c.get('user');
  if (!has(user, 'messages.use')) return c.json({ unread: 0 });
  const vis = visibleProjectsClause(user);
  const r = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       LEFT JOIN projects p ON p.id = c.project_id
       LEFT JOIN conversation_members me ON me.conversation_id = c.id AND me.user_id = ?
      WHERE m.deleted_at IS NULL AND m.user_id != ? AND c.archived_at IS NULL AND COALESCE(me.muted, 0) = 0
        AND (me.last_read_at IS NULL OR m.created_at > me.last_read_at)
        AND ((c.kind = 'project' AND p.status != 'archived' AND ${vis.sql.replace(/\bp\.id\b/g, 'c.project_id')}
              AND (me.user_id IS NOT NULL OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = c.project_id AND pm.user_id = ?)))
             OR (c.kind != 'project' AND me.user_id IS NOT NULL))`,
  )
    .bind(user.id, user.id, ...vis.binds, user.id)
    .first<{ n: number }>();
  return c.json({ unread: r?.n ?? 0 });
});

/** People this user can start a conversation with. */
messageRoutes.get('/people', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'messages.use');
  const limitToShared = user.isSubcontractor;
  const rows = await c.env.DB.prepare(
    `SELECT u.id, u.name, u.title, u.department, s.company_name AS company
       FROM users u LEFT JOIN subcontractors s ON s.id = u.subcontractor_id
      WHERE u.status = 'active' AND u.id != ?
        AND (EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = u.role_id AND rp.permission = 'messages.use')
             OR EXISTS (SELECT 1 FROM user_permission_overrides o WHERE o.user_id = u.id AND o.permission = 'messages.use' AND o.effect = 'allow'))
        AND NOT EXISTS (SELECT 1 FROM user_permission_overrides o WHERE o.user_id = u.id AND o.permission = 'messages.use' AND o.effect = 'deny')
        ${limitToShared ? 'AND u.id IN (SELECT m2.user_id FROM project_members m1 JOIN project_members m2 ON m2.project_id = m1.project_id WHERE m1.user_id = ?)' : ''}
      ORDER BY u.name LIMIT 500`,
  )
    .bind(user.id, ...(limitToShared ? [user.id] : []))
    .all();
  return c.json({ items: rows.results });
});

// ---------------------------------------------------------------- Create

messageRoutes.post('/conversations', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'messages.use');
  const input = await body(
    c,
    z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('direct'), userId: z.string().min(1).max(64) }),
      z.object({ kind: z.literal('group'), title: z.string().trim().min(1).max(120), userIds: z.array(z.string().min(1).max(64)).min(1).max(50) }),
      z.object({ kind: z.literal('project'), projectId: z.string().min(1).max(64), title: z.string().trim().min(1).max(120) }),
    ]),
  );
  const db = c.env.DB;
  const now = nowIso();

  if (input.kind === 'project') {
    await projectAccess(db, user, input.projectId);
    const id = newId('cnv');
    await db
      .prepare("INSERT INTO conversations (id, kind, project_id, title, created_by, created_at) VALUES (?, 'project', ?, ?, ?, ?)")
      .bind(id, input.projectId, input.title, user.id, now)
      .run();
    return c.json({ id }, 201);
  }

  const others = [...new Set(input.kind === 'direct' ? [input.userId] : input.userIds)].filter((x) => x !== user.id);
  if (!others.length) throw new HttpError(400, 'Choose at least one other person.');
  // Every recipient must be someone this user may message (same rule as GET /people).
  const allowed = await db
    .prepare(
      `SELECT u.id FROM users u WHERE u.status = 'active' AND u.id IN (${others.map(() => '?').join(',')})
         AND (EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = u.role_id AND rp.permission = 'messages.use')
              OR EXISTS (SELECT 1 FROM user_permission_overrides o WHERE o.user_id = u.id AND o.permission = 'messages.use' AND o.effect = 'allow'))
         AND NOT EXISTS (SELECT 1 FROM user_permission_overrides o WHERE o.user_id = u.id AND o.permission = 'messages.use' AND o.effect = 'deny')
         ${user.isSubcontractor ? 'AND u.id IN (SELECT m2.user_id FROM project_members m1 JOIN project_members m2 ON m2.project_id = m1.project_id WHERE m1.user_id = ?)' : ''}`,
    )
    .bind(...others, ...(user.isSubcontractor ? [user.id] : []))
    .all<{ id: string }>();
  if (allowed.results.length !== others.length) throw new HttpError(400, 'One or more of those people cannot be messaged.');

  if (input.kind === 'direct') {
    const key = [user.id, others[0]].sort().join('|');
    const found = await db.prepare('SELECT id FROM conversations WHERE direct_key = ?').bind(key).first<{ id: string }>();
    if (found) return c.json({ id: found.id, existing: true });
    const id = newId('cnv');
    await db.batch([
      db.prepare("INSERT INTO conversations (id, kind, direct_key, created_by, created_at) VALUES (?, 'direct', ?, ?, ?)").bind(id, key, user.id, now),
      db.prepare('INSERT INTO conversation_members (conversation_id, user_id, joined_at, last_read_at) VALUES (?, ?, ?, ?)').bind(id, user.id, now, now),
      db.prepare('INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)').bind(id, others[0], now),
    ]);
    return c.json({ id }, 201);
  }

  const id = newId('cnv');
  await db.batch([
    db.prepare("INSERT INTO conversations (id, kind, title, created_by, created_at) VALUES (?, 'group', ?, ?, ?)").bind(id, input.title, user.id, now),
    db.prepare('INSERT INTO conversation_members (conversation_id, user_id, joined_at, last_read_at) VALUES (?, ?, ?, ?)').bind(id, user.id, now, now),
    ...others.map((o) => db.prepare('INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)').bind(id, o, now)),
  ]);
  return c.json({ id }, 201);
});

// ---------------------------------------------------------------- One conversation

messageRoutes.get('/conversations/:id', async (c) => {
  const user = c.get('user');
  const conv = await loadConversation(c.env, user, c.req.param('id'));
  const db = c.env.DB;
  const before = c.req.query('before');
  const after = c.req.query('after');
  const limit = clampInt(c.req.query('limit'), 1, 200, 60);
  const rows = await db
    .prepare(
      `SELECT m.id, m.user_id, u.name AS user_name, u.title AS user_title, m.body, m.created_at, m.edited_at
         FROM messages m JOIN users u ON u.id = m.user_id
        WHERE m.conversation_id = ? AND m.deleted_at IS NULL
          ${before ? 'AND m.created_at < ?' : ''} ${after ? 'AND m.created_at > ?' : ''}
        ORDER BY m.created_at DESC LIMIT ?`,
    )
    .bind(conv.id, ...(before ? [before] : []), ...(after ? [after] : []), limit + 1)
    .all<{ id: string; user_id: string; user_name: string; body: string; created_at: string }>();
  const hasMore = rows.results.length > limit;
  const msgs = rows.results.slice(0, limit).reverse();
  const files = new Map<string, unknown[]>();
  if (msgs.length) {
    const fs = await db
      .prepare(
        `SELECT a.message_id, f.id, f.original_name AS name, f.content_type, f.size_bytes AS size, (f.thumb_key IS NOT NULL) AS has_thumb
           FROM message_attachments a JOIN files f ON f.id = a.file_id
          WHERE a.message_id IN (${msgs.map(() => '?').join(',')}) AND f.status = 'ready' ORDER BY a.sort_order`,
      )
      .bind(...msgs.map((m) => m.id))
      .all<{ message_id: string; name: string; has_thumb: number; [k: string]: unknown }>();
    for (const { message_id, ...f } of fs.results) {
      const list = files.get(message_id) ?? [];
      list.push({ ...f, isPhoto: PHOTO_EXT.includes((f.name.split('.').pop() ?? '').toLowerCase()), hasThumb: !!f.has_thumb });
      files.set(message_id, list);
    }
  }
  let project: { id: string; name: string; number: string | null } | null = null;
  let members: { id: string; name: string; title: string | null; email?: string | null; phone?: string | null; mobile?: string | null }[] = [];
  if (conv.kind === 'project') {
    project = await db.prepare('SELECT id, name, number FROM projects WHERE id = ?').bind(conv.project_id).first();
    const team = await db
      .prepare("SELECT u.id, u.name, u.title FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ? AND u.status = 'active' ORDER BY u.name LIMIT 200")
      .bind(conv.project_id)
      .all<{ id: string; name: string; title: string | null }>();
    members = team.results;
  } else {
    const ms = await db
      .prepare('SELECT u.id, u.name, u.title FROM conversation_members cm JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ? ORDER BY u.name')
      .bind(conv.id)
      .all<{ id: string; name: string; title: string | null }>();
    members = ms.results;
  }
  // Work phone / email for tap-to-call in direct and group conversations (employees only, like the directory).
  if (conv.kind !== 'project' && !user.isSubcontractor && members.length) {
    const ids = members.map((m) => m.id);
    const contacts = await db
      .prepare(`SELECT id, email, phone, mobile FROM users WHERE id IN (${ids.map(() => '?').join(',')})`)
      .bind(...ids)
      .all<{ id: string; email: string; phone: string | null; mobile: string | null }>();
    const by = new Map(contacts.results.map((r) => [r.id, r]));
    members = members.map((m) => ({ ...m, email: by.get(m.id)?.email ?? null, phone: by.get(m.id)?.phone ?? null, mobile: by.get(m.id)?.mobile ?? null }));
  }
  const me = await db.prepare('SELECT last_read_at, muted FROM conversation_members WHERE conversation_id = ? AND user_id = ?').bind(conv.id, user.id).first<{ last_read_at: string | null; muted: number }>();
  return c.json({
    conversation: { ...conv, project, members, muted: !!me?.muted },
    lastReadAt: me?.last_read_at ?? null,
    messages: msgs.map((m) => ({ ...m, files: files.get(m.id) ?? [] })),
    hasMore,
    canRename: conv.kind !== 'direct' && (conv.created_by === user.id || (conv.kind === 'project' && has(user, 'projects.edit'))),
  });
});

messageRoutes.post('/conversations/:id/read', async (c) => {
  const user = c.get('user');
  const conv = await loadConversation(c.env, user, c.req.param('id'));
  const now = nowIso();
  await c.env.DB.prepare(
    `INSERT INTO conversation_members (conversation_id, user_id, joined_at, last_read_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_at = excluded.last_read_at`,
  )
    .bind(conv.id, user.id, now, now)
    .run();
  return c.json({ ok: true });
});

messageRoutes.patch('/conversations/:id', async (c) => {
  const user = c.get('user');
  const conv = await loadConversation(c.env, user, c.req.param('id'));
  const input = await body(c, z.object({ title: z.string().trim().min(1).max(120).optional(), muted: z.boolean().optional(), addUserIds: z.array(z.string().max(64)).max(50).optional() }));
  const db = c.env.DB;
  const now = nowIso();
  if (input.muted !== undefined) {
    await db
      .prepare(
        `INSERT INTO conversation_members (conversation_id, user_id, joined_at, muted) VALUES (?, ?, ?, ?)
         ON CONFLICT (conversation_id, user_id) DO UPDATE SET muted = excluded.muted`,
      )
      .bind(conv.id, user.id, now, input.muted ? 1 : 0)
      .run();
  }
  if (input.title !== undefined) {
    if (conv.kind === 'direct') throw new HttpError(400, 'Direct conversations do not have a title.');
    if (!(conv.created_by === user.id || (conv.kind === 'project' && has(user, 'projects.edit')))) throw new HttpError(403, 'Only the person who started this conversation can rename it.', 'forbidden');
    await db.prepare('UPDATE conversations SET title = ? WHERE id = ?').bind(input.title, conv.id).run();
  }
  if (input.addUserIds?.length) {
    if (conv.kind !== 'group') throw new HttpError(400, 'People can only be added to group conversations.');
    const ok = await db
      .prepare(`SELECT id FROM users WHERE status = 'active' AND id IN (${input.addUserIds.map(() => '?').join(',')})`)
      .bind(...input.addUserIds)
      .all<{ id: string }>();
    if (user.isSubcontractor) throw new HttpError(403, 'Ask a project manager to add people.', 'forbidden');
    await db.batch(ok.results.map((u) => db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)').bind(conv.id, u.id, now)));
  }
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Send / delete

messageRoutes.post('/conversations/:id/messages', async (c) => {
  const user = c.get('user');
  const conv = await loadConversation(c.env, user, c.req.param('id'));
  if (conv.archived_at) throw new HttpError(400, 'This conversation is archived.');
  const input = await body(c, z.object({ body: z.string().max(8000).default(''), fileIds: z.array(z.string().min(1).max(64)).max(20).default([]) }));
  const text = input.body.trim();
  if (!text && !input.fileIds.length) throw new HttpError(400, 'Write a message or attach a photo.');
  const db = c.env.DB;
  const fileIds = [...new Set(input.fileIds)];
  // Only the sender's own finished uploads can be attached; for a project conversation
  // they must belong to that project, otherwise to no project.
  for (const fid of fileIds) {
    const f = await db.prepare("SELECT uploaded_by, status, purpose, project_id FROM files WHERE id = ?").bind(fid).first<{ uploaded_by: string; status: string; purpose: string; project_id: string | null }>();
    if (!f || f.uploaded_by !== user.id || f.status !== 'ready' || f.purpose !== 'attachment' || (f.project_id ?? null) !== (conv.kind === 'project' ? conv.project_id : null)) {
      throw new HttpError(400, 'One of the attachments is not available. Upload it again.');
    }
  }
  const id = newId('msg');
  const now = nowIso();
  const stmts = [
    db.prepare('INSERT INTO messages (id, conversation_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, conv.id, user.id, text, now),
    ...fileIds.map((fid, i) => db.prepare('INSERT INTO message_attachments (message_id, file_id, sort_order) VALUES (?, ?, ?)').bind(id, fid, i)),
    db.prepare('UPDATE conversations SET last_message_at = ? WHERE id = ?').bind(now, conv.id),
    db
      .prepare(
        `INSERT INTO conversation_members (conversation_id, user_id, joined_at, last_read_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_at = excluded.last_read_at`,
      )
      .bind(conv.id, user.id, now, now),
  ];

  // Notify: conversation members (direct/group) or the project team (project), skipping
  // muted people and anyone who already has an unread notification for this conversation.
  let recipients: string[];
  let where = '';
  if (conv.kind === 'project') {
    const project = await db.prepare('SELECT name FROM projects WHERE id = ?').bind(conv.project_id).first<{ name: string }>();
    where = `${project?.name ?? 'Project'} · ${conv.title ?? 'General'}`;
    const team = await db
      .prepare("SELECT pm.user_id FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ? AND u.status = 'active' AND pm.user_id != ?")
      .bind(conv.project_id, user.id)
      .all<{ user_id: string }>();
    // People who opened the conversation without being on the team (e.g. executives) also get notified.
    const followers = await db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?').bind(conv.id, user.id).all<{ user_id: string }>();
    recipients = [...new Set([...team.results.map((r) => r.user_id), ...followers.results.map((r) => r.user_id)])];
  } else {
    where = conv.kind === 'group' ? conv.title ?? 'Group' : 'Direct message';
    const ms = await db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?').bind(conv.id, user.id).all<{ user_id: string }>();
    recipients = ms.results.map((r) => r.user_id);
  }
  if (recipients.length) {
    const link = `/messages/${conv.id}`;
    const skip = await db
      .prepare(
        `SELECT user_id FROM conversation_members WHERE conversation_id = ? AND muted = 1
         UNION SELECT user_id FROM notifications WHERE link = ? AND read_at IS NULL`,
      )
      .bind(conv.id, link)
      .all<{ user_id: string }>();
    const skipSet = new Set(skip.results.map((r) => r.user_id));
    const preview = text ? text.slice(0, 160) : fileIds.length === 1 ? 'Sent a photo' : `Sent ${fileIds.length} attachments`;
    for (const r of recipients.slice(0, 200)) {
      if (skipSet.has(r)) continue;
      stmts.push(notifyStmt(db, r, { type: 'message', title: `${user.name} · ${where}`, body: preview, link }));
    }
  }
  await db.batch(stmts);
  notify(c, `chat:${conv.id}`, { type: 'message', id, userId: user.id });
  return c.json({ id, created_at: now }, 201);
});

messageRoutes.patch('/:messageId', async (c) => {
  const user = c.get('user');
  const m = await c.env.DB.prepare('SELECT id, conversation_id, user_id FROM messages WHERE id = ? AND deleted_at IS NULL').bind(c.req.param('messageId')).first<{ id: string; conversation_id: string; user_id: string }>();
  if (!m) throw new HttpError(404, 'Message not found.', 'not_found');
  await loadConversation(c.env, user, m.conversation_id);
  if (m.user_id !== user.id) throw new HttpError(403, 'You can only edit your own messages.', 'forbidden');
  const input = await body(c, z.object({ body: z.string().trim().min(1).max(8000) }));
  await c.env.DB.prepare('UPDATE messages SET body = ?, edited_at = ? WHERE id = ?').bind(input.body, nowIso(), m.id).run();
  notify(c, `chat:${m.conversation_id}`, { type: 'message', id: m.id, userId: user.id });
  return c.json({ ok: true });
});

messageRoutes.delete('/:messageId', async (c) => {
  const user = c.get('user');
  const m = await c.env.DB.prepare('SELECT id, conversation_id, user_id FROM messages WHERE id = ? AND deleted_at IS NULL').bind(c.req.param('messageId')).first<{ id: string; conversation_id: string; user_id: string }>();
  if (!m) throw new HttpError(404, 'Message not found.', 'not_found');
  await loadConversation(c.env, user, m.conversation_id);
  if (m.user_id !== user.id && !has(user, 'admin.audit')) throw new HttpError(403, 'You can only delete your own messages.', 'forbidden');
  await c.env.DB.prepare('UPDATE messages SET deleted_at = ? WHERE id = ?').bind(nowIso(), m.id).run();
  notify(c, `chat:${m.conversation_id}`, { type: 'message', id: m.id, userId: user.id });
  return c.json({ ok: true });
});
