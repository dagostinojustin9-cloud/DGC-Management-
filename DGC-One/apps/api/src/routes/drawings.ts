import { Hono, type Context } from 'hono';
import { broadcast } from '../collab';
import type { AppEnv, AuthUser, Env } from '../env';
import { auditStmt, notifyStmt } from '../lib/audit';
import { projectAccess, requireProjectPerm, type ProjectAccess } from '../lib/authz';
import { registerFileChecker, type FileRow } from '../lib/files';
import { HttpError, clientIp, newId, nowIso } from '../lib/util';
import { body, dateStr, optText, z } from '../lib/validate';

/**
 * Construction drawings: sheets, revisions, markups, comments.
 *
 * Permission model (all enforced here):
 *  - drawings.view              see sheets whose revision is current (or superseded history)
 *  - drawings.upload            upload new sheets/revisions, see pending revisions
 *  - drawings.approve_revisions make a pending revision current / reject it
 *  - drawings.markup            create markups and comments; edit/delete own
 *  - drawings.approve_markups   mark markups official; edit/delete anyone's markups
 * Private markups are only ever returned to their author.
 */
export const drawingRoutes = new Hono<AppEnv>();

export const DISCIPLINES = ['general', 'civil', 'landscape', 'architectural', 'structural', 'mechanical', 'plumbing', 'electrical', 'fire_protection', 'interiors', 'other'] as const;

export const MARKUP_TYPES = [
  'pen',
  'highlighter',
  'line',
  'arrow',
  'rect',
  'ellipse',
  'cloud',
  'polygon',
  'text',
  'callout',
  'measure_length',
  'measure_area',
  'count',
  'stamp',
  'issue',
  'photo',
  'link',
] as const;

const canSeePending = (a: ProjectAccess) => a.permissions.has('drawings.upload') || a.permissions.has('drawings.approve_revisions');

// Drawing PDFs: a file attached only to pending/rejected revisions is hidden from view-only users.
registerFileChecker('drawing', async (env: Env, user: AuthUser, f: FileRow) => {
  if (!f.project_id) return false;
  const access = await projectAccess(env.DB, user, f.project_id).catch(() => null);
  if (!access || !access.permissions.has('drawings.view')) return false;
  if (canSeePending(access)) return true;
  const visible = await env.DB.prepare(
    "SELECT 1 FROM drawing_revisions WHERE (file_id = ? OR thumb_file_id = ?) AND status IN ('current','superseded') LIMIT 1",
  )
    .bind(f.id, f.id)
    .first();
  return !!visible;
});

async function loadSheet(env: Env, user: AuthUser, sheetId: string) {
  const sheet = await env.DB.prepare('SELECT * FROM drawing_sheets WHERE id = ? AND deleted_at IS NULL').bind(sheetId).first<SheetRow>();
  if (!sheet) throw new HttpError(404, 'Sheet not found.', 'not_found');
  const access = await projectAccess(env.DB, user, sheet.project_id);
  requireProjectPerm(access, 'drawings.view');
  if (!sheet.current_revision_id && !canSeePending(access)) throw new HttpError(404, 'Sheet not found.', 'not_found');
  return { sheet, access };
}

async function loadRevision(env: Env, user: AuthUser, revisionId: string) {
  const rev = await env.DB.prepare('SELECT * FROM drawing_revisions WHERE id = ?').bind(revisionId).first<RevisionRow>();
  if (!rev) throw new HttpError(404, 'Revision not found.', 'not_found');
  const { sheet, access } = await loadSheet(env, user, rev.sheet_id);
  if ((rev.status === 'pending' || rev.status === 'rejected') && !canSeePending(access)) throw new HttpError(404, 'Revision not found.', 'not_found');
  return { rev, sheet, access };
}

interface SheetRow {
  id: string;
  project_id: string;
  set_id: string | null;
  number: string;
  title: string;
  discipline: string;
  current_revision_id: string | null;
  sort_order: number;
}
interface RevisionRow {
  id: string;
  sheet_id: string;
  project_id: string;
  revision: string;
  status: string;
  file_id: string;
  page_index: number;
  page_width: number;
  page_height: number;
  thumb_file_id: string | null;
  scale_units_per_point: number | null;
  scale_unit: string | null;
  scale_label: string | null;
}
interface MarkupRow {
  id: string;
  project_id: string;
  sheet_id: string;
  revision_id: string;
  type: string;
  geometry: string;
  style: string;
  text: string | null;
  visibility: string;
  status: string;
  assignee_id: string | null;
  created_by: string;
  version: number;
  approved_at: string | null;
}

function notifyRoom(c: Context<AppEnv>, room: string, event: Record<string, unknown>) {
  const p = broadcast(c.env, room, event);
  try {
    c.executionCtx.waitUntil(p);
  } catch {
    /* no execution context in some test paths */
  }
}

// ---------------------------------------------------------------- Project drawing index

drawingRoutes.get('/projects/:projectId', async (c) => {
  const user = c.get('user');
  const projectId = c.req.param('projectId');
  const access = await projectAccess(c.env.DB, user, projectId);
  requireProjectPerm(access, 'drawings.view');
  const pending = canSeePending(access);
  const db = c.env.DB;
  const [sets, sheets] = await db.batch([
    db.prepare('SELECT id, name, issued_on, description FROM drawing_sets WHERE project_id = ? ORDER BY issued_on DESC, created_at DESC').bind(projectId),
    db.prepare(
      `SELECT s.id, s.number, s.title, s.discipline, s.set_id, s.sort_order, s.current_revision_id, s.updated_at,
              r.revision AS current_revision, r.revision_date AS current_revision_date, r.thumb_file_id, r.created_at AS current_created_at,
              (SELECT COUNT(*) FROM drawing_revisions pr WHERE pr.sheet_id = s.id AND pr.status = 'pending') AS pending_revisions,
              (SELECT COUNT(*) FROM markups m WHERE m.revision_id = s.current_revision_id AND m.deleted_at IS NULL AND (m.visibility = 'shared' OR m.created_by = ?)) AS markup_count,
              (SELECT COUNT(*) FROM markups m WHERE m.sheet_id = s.id AND m.type = 'issue' AND m.status = 'open' AND m.deleted_at IS NULL AND m.visibility = 'shared') AS open_issues,
              (SELECT MAX(m.updated_at) FROM markups m WHERE m.sheet_id = s.id AND m.deleted_at IS NULL AND m.visibility = 'shared') AS last_markup_at,
              v.viewed_at
         FROM drawing_sheets s
         LEFT JOIN drawing_revisions r ON r.id = s.current_revision_id
         LEFT JOIN sheet_views v ON v.sheet_id = s.id AND v.user_id = ?
        WHERE s.project_id = ? AND s.deleted_at IS NULL ${pending ? '' : 'AND s.current_revision_id IS NOT NULL'}
        ORDER BY s.sort_order, s.number`,
    ).bind(user.id, user.id, projectId),
  ]);
  return c.json({
    sets: sets.results,
    sheets: sheets.results,
    permissions: {
      upload: access.permissions.has('drawings.upload'),
      approveRevisions: access.permissions.has('drawings.approve_revisions'),
      markup: access.permissions.has('drawings.markup'),
      approveMarkups: access.permissions.has('drawings.approve_markups'),
    },
  });
});

drawingRoutes.post('/projects/:projectId/sets', async (c) => {
  const user = c.get('user');
  const projectId = c.req.param('projectId');
  const access = await projectAccess(c.env.DB, user, projectId);
  requireProjectPerm(access, 'drawings.upload');
  const input = await body(c, z.object({ name: z.string().min(1).max(200), issuedOn: dateStr.nullable().optional(), description: optText(2000) }));
  const id = newId('dset');
  await c.env.DB.prepare('INSERT INTO drawing_sets (id, project_id, name, issued_on, description, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, projectId, input.name, input.issuedOn ?? null, input.description ?? null, user.id, nowIso())
    .run();
  return c.json({ id }, 201);
});

/**
 * Register sheets from an uploaded PDF. The browser reads the PDF with PDF.js
 * (page count, page size, suggested sheet numbers) and the user confirms the
 * sheet number/title for each page. Existing sheet numbers get a new revision.
 */
drawingRoutes.post('/projects/:projectId/publish', async (c) => {
  const user = c.get('user');
  const projectId = c.req.param('projectId');
  const access = await projectAccess(c.env.DB, user, projectId);
  requireProjectPerm(access, 'drawings.upload');
  const input = await body(
    c,
    z.object({
      fileId: z.string().max(64),
      setId: z.string().max(64).nullable().optional(),
      newSetName: optText(200),
      revision: z.string().min(1).max(20),
      revisionDate: dateStr.nullable().optional(),
      description: optText(2000),
      makeCurrent: z.boolean().optional(),
      pages: z
        .array(
          z.object({
            pageIndex: z.number().int().min(0).max(5000),
            number: z.string().min(1).max(40),
            title: z.string().min(1).max(200),
            discipline: z.enum(DISCIPLINES).optional(),
            width: z.number().positive().max(100000),
            height: z.number().positive().max(100000),
            thumbFileId: z.string().max(64).nullable().optional(),
          }),
        )
        .min(1)
        .max(1000),
    }),
  );
  const db = c.env.DB;
  const file = await db.prepare("SELECT id, uploaded_by, status, project_id FROM files WHERE id = ? AND purpose = 'drawing'").bind(input.fileId).first<{ uploaded_by: string; status: string; project_id: string }>();
  if (!file || file.status !== 'ready' || file.uploaded_by !== user.id || file.project_id !== projectId) throw new HttpError(400, 'Upload the drawing PDF first.');
  const numbers = input.pages.map((p) => p.number.trim().toUpperCase());
  if (new Set(numbers).size !== numbers.length) throw new HttpError(400, 'Each page needs a different sheet number.');
  for (const p of input.pages) {
    if (!p.thumbFileId) continue;
    const t = await db.prepare("SELECT uploaded_by, status FROM files WHERE id = ? AND purpose = 'drawing'").bind(p.thumbFileId).first<{ uploaded_by: string; status: string }>();
    if (!t || t.uploaded_by !== user.id || t.status !== 'ready') throw new HttpError(400, 'Invalid sheet thumbnail.');
  }
  const makeCurrent = !!input.makeCurrent && access.permissions.has('drawings.approve_revisions');
  const now = nowIso();
  const stmts: D1PreparedStatement[] = [];
  let setId = input.setId ?? null;
  if (!setId && input.newSetName) {
    setId = newId('dset');
    stmts.push(
      db.prepare('INSERT INTO drawing_sets (id, project_id, name, issued_on, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(setId, projectId, input.newSetName, input.revisionDate ?? null, user.id, now),
    );
  } else if (setId) {
    const s = await db.prepare('SELECT 1 FROM drawing_sets WHERE id = ? AND project_id = ?').bind(setId, projectId).first();
    if (!s) throw new HttpError(400, 'Drawing set not found.');
  }
  const existing = await db
    .prepare(`SELECT id, number, current_revision_id FROM drawing_sheets WHERE project_id = ? AND deleted_at IS NULL AND upper(number) IN (${numbers.map(() => '?').join(',')})`)
    .bind(projectId, ...numbers)
    .all<{ id: string; number: string; current_revision_id: string | null }>();
  const byNumber = new Map(existing.results.map((r) => [r.number.toUpperCase(), r]));
  const maxSort = await db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS n FROM drawing_sheets WHERE project_id = ?').bind(projectId).first<{ n: number }>();
  let sort = maxSort?.n ?? 0;
  const created: { sheetId: string; revisionId: string; number: string; newSheet: boolean }[] = [];
  for (const p of input.pages) {
    const num = p.number.trim();
    const ex = byNumber.get(num.toUpperCase());
    const sheetId = ex?.id ?? newId('sht');
    const revId = newId('rev');
    if (!ex) {
      stmts.push(
        db
          .prepare('INSERT INTO drawing_sheets (id, project_id, set_id, number, title, discipline, sort_order, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(sheetId, projectId, setId, num, p.title, p.discipline ?? guessDiscipline(num), ++sort, user.id, now, now),
      );
    }
    stmts.push(
      db
        .prepare(
          `INSERT INTO drawing_revisions (id, sheet_id, project_id, revision, revision_date, description, file_id, page_index, page_width, page_height, thumb_file_id, status, uploaded_by, created_at, decided_by, decided_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          revId,
          sheetId,
          projectId,
          input.revision,
          input.revisionDate ?? null,
          input.description ?? null,
          input.fileId,
          p.pageIndex,
          p.width,
          p.height,
          p.thumbFileId ?? null,
          makeCurrent ? 'current' : 'pending',
          user.id,
          now,
          makeCurrent ? user.id : null,
          makeCurrent ? now : null,
        ),
    );
    if (makeCurrent) {
      stmts.push(db.prepare("UPDATE drawing_revisions SET status = 'superseded' WHERE sheet_id = ? AND status = 'current' AND id != ?").bind(sheetId, revId));
      stmts.push(db.prepare('UPDATE drawing_sheets SET current_revision_id = ?, title = ?, updated_at = ? WHERE id = ?').bind(revId, p.title, now, sheetId));
    } else if (ex) {
      stmts.push(db.prepare('UPDATE drawing_sheets SET updated_at = ? WHERE id = ?').bind(now, sheetId));
    }
    created.push({ sheetId, revisionId: revId, number: num, newSheet: !ex });
  }
  stmts.push(
    auditStmt(db, {
      actorId: user.id,
      action: 'drawings.publish',
      entityType: 'project',
      entityId: projectId,
      projectId,
      summary: `${user.name} uploaded ${input.pages.length} sheet${input.pages.length === 1 ? '' : 's'} (revision ${input.revision})${makeCurrent ? '' : ' for approval'}`,
      details: { sheets: numbers },
      ip: clientIp(c.req.raw),
    }),
  );
  if (!makeCurrent) {
    const approvers = await approversFor(db, projectId, user.id);
    for (const a of approvers)
      stmts.push(
        notifyStmt(db, a, {
          type: 'drawing.revision',
          title: `Drawing revision ${input.revision} awaiting approval`,
          body: `${user.name} uploaded ${input.pages.length} sheet(s): ${numbers.slice(0, 5).join(', ')}${numbers.length > 5 ? '…' : ''}`,
          link: `/projects/${projectId}/drawings?pending=1`,
        }),
      );
  }
  await db.batch(stmts);
  // Carry forward shared open markups when a revision is made current immediately.
  if (makeCurrent) for (const cr of created) if (!cr.newSheet) await carryForward(db, cr.sheetId, cr.revisionId, user.id);
  for (const cr of created) notifyRoom(c, `sheet:${cr.sheetId}`, { type: 'revisions.changed', sheetId: cr.sheetId });
  return c.json({ created, setId, status: makeCurrent ? 'current' : 'pending' }, 201);
});

function guessDiscipline(num: string): (typeof DISCIPLINES)[number] {
  const p = num.toUpperCase();
  if (/^FP|^FA/.test(p)) return 'fire_protection';
  const map: Record<string, (typeof DISCIPLINES)[number]> = { G: 'general', T: 'general', C: 'civil', L: 'landscape', A: 'architectural', S: 'structural', M: 'mechanical', P: 'plumbing', E: 'electrical', I: 'interiors' };
  return map[p[0]] ?? 'other';
}

async function approversFor(db: D1Database, projectId: string, exclude: string): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT u.id FROM users u
         JOIN role_permissions rp ON rp.role_id = u.role_id AND rp.permission = 'drawings.approve_revisions'
        WHERE u.status = 'active' AND u.id != ?
          AND (u.id IN (SELECT user_id FROM project_members WHERE project_id = ?)
               OR EXISTS (SELECT 1 FROM role_permissions v WHERE v.role_id = u.role_id AND v.permission = 'projects.view_all'))
        LIMIT 25`,
    )
    .bind(exclude, projectId)
    .all<{ id: string }>();
  return rows.results.map((r) => r.id);
}

/** Copy open, shared markups from the sheet's previous current revision onto a new one (scaled to the new page size). */
async function carryForward(db: D1Database, sheetId: string, newRevisionId: string, userId: string): Promise<number> {
  const prev = await db
    .prepare("SELECT id, page_width, page_height FROM drawing_revisions WHERE sheet_id = ? AND id != ? AND status = 'superseded' ORDER BY decided_at DESC, created_at DESC LIMIT 1")
    .bind(sheetId, newRevisionId)
    .first<{ id: string; page_width: number; page_height: number }>();
  const next = await db.prepare('SELECT page_width, page_height, project_id FROM drawing_revisions WHERE id = ?').bind(newRevisionId).first<{ page_width: number; page_height: number; project_id: string }>();
  if (!prev || !next) return 0;
  const sx = next.page_width / prev.page_width;
  const sy = next.page_height / prev.page_height;
  const rows = await db
    .prepare("SELECT * FROM markups WHERE revision_id = ? AND deleted_at IS NULL AND visibility = 'shared' AND (type != 'issue' OR status = 'open')")
    .bind(prev.id)
    .all<MarkupRow & { due_date: string | null; link_sheet_id: string | null }>();
  if (!rows.results.length) return 0;
  const now = nowIso();
  const stmts = rows.results.map((m) =>
    db
      .prepare(
        `INSERT INTO markups (id, project_id, sheet_id, revision_id, type, geometry, style, text, visibility, status, assignee_id, due_date, link_sheet_id, carried_from, created_by, created_at, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'shared', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(newId('mk'), next.project_id, sheetId, newRevisionId, m.type, JSON.stringify(scaleGeometry(JSON.parse(m.geometry), sx, sy)), m.style, m.text, m.status, m.assignee_id, m.due_date, m.link_sheet_id, m.id, m.created_by, now, userId, now),
  );
  await db.batch(stmts);
  return stmts.length;
}

function scaleGeometry(g: Geometry, sx: number, sy: number): Geometry {
  return { ...g, points: g.points.map(([x, y]) => [x * sx, y * sy] as [number, number]) };
}

// ---------------------------------------------------------------- Sheets & revisions

drawingRoutes.get('/sheets/:id', async (c) => {
  const user = c.get('user');
  const { sheet, access } = await loadSheet(c.env, user, c.req.param('id'));
  const pending = canSeePending(access);
  const db = c.env.DB;
  const [revs, setRow] = await db.batch([
    db.prepare(
      `SELECT r.id, r.revision, r.revision_date, r.description, r.file_id, r.page_index, r.page_width, r.page_height, r.thumb_file_id, r.status,
              r.scale_units_per_point, r.scale_unit, r.scale_label, r.created_at, r.decided_at, r.decision_note,
              u.name AS uploaded_by_name, d.name AS decided_by_name,
              (SELECT COUNT(*) FROM markups m WHERE m.revision_id = r.id AND m.deleted_at IS NULL AND (m.visibility = 'shared' OR m.created_by = ?)) AS markup_count
         FROM drawing_revisions r LEFT JOIN users u ON u.id = r.uploaded_by LEFT JOIN users d ON d.id = r.decided_by
        WHERE r.sheet_id = ? ${pending ? '' : "AND r.status IN ('current','superseded')"}
        ORDER BY r.created_at DESC`,
    ).bind(user.id, sheet.id),
    db.prepare('SELECT name FROM drawing_sets WHERE id = ?').bind(sheet.set_id),
  ]);
  await db
    .prepare('INSERT INTO sheet_views (user_id, sheet_id, viewed_at) VALUES (?, ?, ?) ON CONFLICT(user_id, sheet_id) DO UPDATE SET viewed_at = excluded.viewed_at')
    .bind(user.id, sheet.id, nowIso())
    .run();
  return c.json({
    sheet: { ...sheet, set_name: (setRow.results[0] as { name: string } | undefined)?.name ?? null },
    revisions: revs.results,
    permissions: {
      upload: access.permissions.has('drawings.upload'),
      approveRevisions: access.permissions.has('drawings.approve_revisions'),
      markup: access.permissions.has('drawings.markup'),
      approveMarkups: access.permissions.has('drawings.approve_markups'),
    },
  });
});

drawingRoutes.patch('/sheets/:id', async (c) => {
  const user = c.get('user');
  const { sheet, access } = await loadSheet(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drawings.upload');
  const input = await body(
    c,
    z.object({ number: z.string().min(1).max(40).optional(), title: z.string().min(1).max(200).optional(), discipline: z.enum(DISCIPLINES).optional(), setId: z.string().max(64).nullable().optional() }),
  );
  const map: Record<string, string> = { number: 'number', title: 'title', discipline: 'discipline', setId: 'set_id' };
  const sets: string[] = [];
  const binds: unknown[] = [];
  for (const [k, col] of Object.entries(map)) if (k in input) (sets.push(`${col} = ?`), binds.push((input as Record<string, unknown>)[k] ?? null));
  if (!sets.length) return c.json({ ok: true });
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE drawing_sheets SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...binds, nowIso(), sheet.id),
      auditStmt(c.env.DB, { actorId: user.id, action: 'drawings.sheet_update', entityType: 'drawing_sheet', entityId: sheet.id, projectId: sheet.project_id, summary: `${user.name} updated sheet ${input.number ?? sheet.number}` }),
    ]);
  } catch (e) {
    if (String(e).includes('UNIQUE')) throw new HttpError(409, 'Another sheet already uses that number.');
    throw e;
  }
  return c.json({ ok: true });
});

drawingRoutes.delete('/sheets/:id', async (c) => {
  const user = c.get('user');
  const { sheet, access } = await loadSheet(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drawings.approve_revisions');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE drawing_sheets SET deleted_at = ? WHERE id = ?').bind(nowIso(), sheet.id),
    auditStmt(c.env.DB, { actorId: user.id, action: 'drawings.sheet_delete', entityType: 'drawing_sheet', entityId: sheet.id, projectId: sheet.project_id, summary: `${user.name} removed sheet ${sheet.number}` }),
  ]);
  return c.json({ ok: true });
});

drawingRoutes.post('/revisions/:id/decision', async (c) => {
  const user = c.get('user');
  const { rev, sheet, access } = await loadRevision(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drawings.approve_revisions');
  const input = await body(c, z.object({ decision: z.enum(['approve', 'reject']), note: optText(2000), carryForward: z.boolean().optional() }));
  if (rev.status !== 'pending') throw new HttpError(409, 'This revision has already been decided.');
  if (input.decision === 'reject' && !input.note) throw new HttpError(400, 'Please give a reason for rejecting the revision.');
  const db = c.env.DB;
  const now = nowIso();
  const stmts: D1PreparedStatement[] = [];
  if (input.decision === 'approve') {
    stmts.push(db.prepare("UPDATE drawing_revisions SET status = 'superseded' WHERE sheet_id = ? AND status = 'current'").bind(sheet.id));
    stmts.push(db.prepare("UPDATE drawing_revisions SET status = 'current', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?").bind(user.id, now, input.note ?? null, rev.id));
    stmts.push(db.prepare('UPDATE drawing_sheets SET current_revision_id = ?, updated_at = ? WHERE id = ?').bind(rev.id, now, sheet.id));
  } else {
    stmts.push(db.prepare("UPDATE drawing_revisions SET status = 'rejected', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?").bind(user.id, now, input.note ?? null, rev.id));
  }
  stmts.push(
    auditStmt(db, {
      actorId: user.id,
      action: input.decision === 'approve' ? 'drawings.revision_approve' : 'drawings.revision_reject',
      entityType: 'drawing_revision',
      entityId: rev.id,
      projectId: sheet.project_id,
      summary: `${user.name} ${input.decision === 'approve' ? 'approved' : 'rejected'} revision ${rev.revision} of ${sheet.number}`,
      ip: clientIp(c.req.raw),
    }),
  );
  const uploader = await db.prepare('SELECT uploaded_by FROM drawing_revisions WHERE id = ?').bind(rev.id).first<{ uploaded_by: string | null }>();
  if (uploader?.uploaded_by && uploader.uploaded_by !== user.id)
    stmts.push(
      notifyStmt(db, uploader.uploaded_by, {
        type: 'drawing.revision',
        title: `${sheet.number} revision ${rev.revision} ${input.decision === 'approve' ? 'approved' : 'rejected'}`,
        body: input.note ?? `${user.name} ${input.decision === 'approve' ? 'approved' : 'rejected'} the revision.`,
        link: `/projects/${sheet.project_id}/drawings/${sheet.id}`,
      }),
    );
  await db.batch(stmts);
  let carried = 0;
  if (input.decision === 'approve' && input.carryForward !== false) carried = await carryForward(db, sheet.id, rev.id, user.id);
  notifyRoom(c, `sheet:${sheet.id}`, { type: 'revisions.changed', sheetId: sheet.id });
  return c.json({ ok: true, carried });
});

drawingRoutes.put('/revisions/:id/scale', async (c) => {
  const user = c.get('user');
  const { rev, sheet, access } = await loadRevision(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drawings.markup');
  const input = await body(
    c,
    z.object({ unitsPerPoint: z.number().positive().max(1e6).nullable(), unit: z.enum(['ft', 'in', 'm', 'mm']).nullable(), label: optText(60) }),
  );
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE drawing_revisions SET scale_units_per_point = ?, scale_unit = ?, scale_label = ? WHERE id = ?').bind(input.unitsPerPoint, input.unit, input.label ?? null, rev.id),
    auditStmt(c.env.DB, { actorId: user.id, action: 'drawings.scale', entityType: 'drawing_revision', entityId: rev.id, projectId: sheet.project_id, summary: `${user.name} set the scale of ${sheet.number} to ${input.label ?? 'custom'}` }),
  ]);
  notifyRoom(c, `sheet:${sheet.id}`, { type: 'revisions.changed', sheetId: sheet.id });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Markups

const point = z.tuple([z.number().finite(), z.number().finite()]);
const geometry = z.object({
  points: z.array(point).min(1).max(5000),
  closed: z.boolean().optional(),
  rotation: z.number().finite().optional(),
});
type Geometry = z.infer<typeof geometry>;
const style = z
  .object({
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    fill: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
    width: z.number().min(0.1).max(100).optional(),
    opacity: z.number().min(0.05).max(1).optional(),
    fontSize: z.number().min(4).max(400).optional(),
    stamp: z.enum(['approved', 'rejected', 'revise', 'reviewed', 'void', 'for_information']).optional(),
  })
  .strict();

const markupInput = z.object({
  type: z.enum(MARKUP_TYPES),
  geometry,
  style: style.optional(),
  text: optText(4000),
  visibility: z.enum(['private', 'shared']).optional(),
  status: z.enum(['open', 'resolved']).optional(),
  assigneeId: z.string().max(64).nullable().optional(),
  dueDate: dateStr.nullable().optional(),
  linkSheetId: z.string().max(64).nullable().optional(),
  clientId: z.string().max(64).optional(), // lets the author's other tabs ignore their own echo
});

function serializeMarkup(m: Record<string, unknown>) {
  return { ...m, geometry: JSON.parse(m.geometry as string), style: JSON.parse((m.style as string) || '{}') };
}

const MARKUP_SELECT = `SELECT m.id, m.sheet_id, m.revision_id, m.type, m.geometry, m.style, m.text, m.visibility, m.status, m.assignee_id, m.due_date, m.link_sheet_id,
        m.approved_by, m.approved_at, m.carried_from, m.version, m.created_by, m.created_at, m.updated_at,
        cu.name AS created_by_name, au.name AS assignee_name, ap.name AS approved_by_name, ls.number AS link_sheet_number,
        (SELECT COUNT(*) FROM markup_comments mc WHERE mc.markup_id = m.id AND mc.deleted_at IS NULL) AS comment_count
   FROM markups m
   JOIN users cu ON cu.id = m.created_by
   LEFT JOIN users au ON au.id = m.assignee_id
   LEFT JOIN users ap ON ap.id = m.approved_by
   LEFT JOIN drawing_sheets ls ON ls.id = m.link_sheet_id`;

drawingRoutes.get('/revisions/:id/markups', async (c) => {
  const user = c.get('user');
  const { rev } = await loadRevision(c.env, user, c.req.param('id'));
  const rows = await c.env.DB.prepare(`${MARKUP_SELECT} WHERE m.revision_id = ? AND m.deleted_at IS NULL AND (m.visibility = 'shared' OR m.created_by = ?) ORDER BY m.created_at`)
    .bind(rev.id, user.id)
    .all();
  return c.json({ items: rows.results.map(serializeMarkup) });
});

async function validateRefs(db: D1Database, projectId: string, input: { assigneeId?: string | null; linkSheetId?: string | null }) {
  if (input.assigneeId) {
    const a = await db
      .prepare("SELECT 1 FROM users u WHERE u.id = ? AND u.status = 'active' AND (u.id IN (SELECT user_id FROM project_members WHERE project_id = ?) OR EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = u.role_id AND rp.permission = 'projects.view_all'))")
      .bind(input.assigneeId, projectId)
      .first();
    if (!a) throw new HttpError(400, 'The assignee does not have access to this project.');
  }
  if (input.linkSheetId) {
    const s = await db.prepare('SELECT 1 FROM drawing_sheets WHERE id = ? AND project_id = ? AND deleted_at IS NULL').bind(input.linkSheetId, projectId).first();
    if (!s) throw new HttpError(400, 'Linked sheet not found.');
  }
}

function checkBounds(g: Geometry, rev: RevisionRow) {
  const mx = rev.page_width * 0.5;
  const my = rev.page_height * 0.5;
  for (const [x, y] of g.points) if (x < -mx || y < -my || x > rev.page_width + mx || y > rev.page_height + my) throw new HttpError(400, 'Markup is outside the sheet.');
}

drawingRoutes.post('/revisions/:id/markups', async (c) => {
  const user = c.get('user');
  const { rev, sheet, access } = await loadRevision(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drawings.markup');
  const input = await body(c, markupInput);
  checkBounds(input.geometry, rev);
  await validateRefs(c.env.DB, sheet.project_id, input);
  if (input.type === 'issue' && input.visibility === 'private') throw new HttpError(400, 'Issues are always shared with the project team.');
  const id = newId('mk');
  const now = nowIso();
  const stmts = [
    c.env.DB.prepare(
      `INSERT INTO markups (id, project_id, sheet_id, revision_id, type, geometry, style, text, visibility, status, assignee_id, due_date, link_sheet_id, created_by, created_at, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      sheet.project_id,
      sheet.id,
      rev.id,
      input.type,
      JSON.stringify(input.geometry),
      JSON.stringify(input.style ?? {}),
      input.text ?? null,
      input.visibility ?? 'shared',
      input.status ?? 'open',
      input.assigneeId ?? null,
      input.dueDate ?? null,
      input.linkSheetId ?? null,
      user.id,
      now,
      user.id,
      now,
    ),
  ];
  if (input.type === 'issue') {
    stmts.push(
      auditStmt(c.env.DB, { actorId: user.id, action: 'drawings.issue_create', entityType: 'markup', entityId: id, projectId: sheet.project_id, summary: `${user.name} opened an issue on ${sheet.number}: ${(input.text ?? '').slice(0, 80)}` }),
    );
    if (input.assigneeId && input.assigneeId !== user.id)
      stmts.push(
        notifyStmt(c.env.DB, input.assigneeId, {
          type: 'drawing.issue',
          title: `Issue assigned to you on ${sheet.number}`,
          body: (input.text ?? '').slice(0, 200),
          link: `/projects/${sheet.project_id}/drawings/${sheet.id}?markup=${id}`,
        }),
      );
  }
  await c.env.DB.batch(stmts);
  const row = await c.env.DB.prepare(`${MARKUP_SELECT} WHERE m.id = ?`).bind(id).first();
  if ((input.visibility ?? 'shared') === 'shared') notifyRoom(c, `sheet:${sheet.id}`, { type: 'markups.changed', revisionId: rev.id, markupId: id, clientId: input.clientId });
  return c.json({ item: serializeMarkup(row!) }, 201);
});

async function loadMarkup(env: Env, user: AuthUser, id: string) {
  const m = await env.DB.prepare('SELECT * FROM markups WHERE id = ? AND deleted_at IS NULL').bind(id).first<MarkupRow>();
  if (!m) throw new HttpError(404, 'Markup not found.', 'not_found');
  if (m.visibility === 'private' && m.created_by !== user.id) throw new HttpError(404, 'Markup not found.', 'not_found');
  const { rev, sheet, access } = await loadRevision(env, user, m.revision_id);
  return { m, rev, sheet, access };
}

drawingRoutes.patch('/markups/:id', async (c) => {
  const user = c.get('user');
  const { m, rev, sheet, access } = await loadMarkup(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drawings.markup');
  const input = await body(c, markupInput.omit({ type: true }).partial().extend({ version: z.number().int().min(1) }));
  const own = m.created_by === user.id;
  const moderator = access.permissions.has('drawings.approve_markups');
  const statusOnly = Object.keys(input).every((k) => ['status', 'version', 'clientId'].includes(k));
  const mayResolve = own || moderator || m.assignee_id === user.id || access.permissions.has('projects.edit');
  if (statusOnly ? !mayResolve : !own && !moderator) throw new HttpError(403, 'Only the author or a markup approver can change this markup.');
  if (m.approved_at && !moderator && !statusOnly) throw new HttpError(403, 'This markup has been approved as official and is locked.');
  if (input.geometry) checkBounds(input.geometry, rev);
  if (input.visibility === 'private' && (m.type === 'issue' || !own)) throw new HttpError(400, 'This markup cannot be made private.');
  await validateRefs(c.env.DB, sheet.project_id, input);

  const map: Record<string, string> = {
    geometry: 'geometry',
    style: 'style',
    text: 'text',
    visibility: 'visibility',
    status: 'status',
    assigneeId: 'assignee_id',
    dueDate: 'due_date',
    linkSheetId: 'link_sheet_id',
  };
  const sets: string[] = [];
  const binds: unknown[] = [];
  for (const [k, col] of Object.entries(map)) {
    if (!(k in input)) continue;
    const v = (input as Record<string, unknown>)[k];
    sets.push(`${col} = ?`);
    binds.push(k === 'geometry' || k === 'style' ? JSON.stringify(v ?? {}) : v ?? null);
  }
  if (!sets.length) return c.json({ ok: true });
  // Optimistic concurrency: refuse to overwrite a newer edit made by someone else.
  const r = await c.env.DB.prepare(`UPDATE markups SET ${sets.join(', ')}, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ? AND version = ? AND deleted_at IS NULL`)
    .bind(...binds, user.id, nowIso(), m.id, input.version)
    .run();
  if (!r.meta.changes) throw new HttpError(409, 'Someone else changed this markup. Your view has been refreshed.', 'conflict');
  const stmts: D1PreparedStatement[] = [];
  if (m.type === 'issue' && input.status && input.status !== m.status) {
    stmts.push(
      auditStmt(c.env.DB, { actorId: user.id, action: `drawings.issue_${input.status}`, entityType: 'markup', entityId: m.id, projectId: sheet.project_id, summary: `${user.name} ${input.status === 'resolved' ? 'resolved' : 'reopened'} an issue on ${sheet.number}` }),
    );
    if (m.created_by !== user.id)
      stmts.push(notifyStmt(c.env.DB, m.created_by, { type: 'drawing.issue', title: `Issue ${input.status === 'resolved' ? 'resolved' : 'reopened'} on ${sheet.number}`, body: `${user.name} ${input.status === 'resolved' ? 'resolved' : 'reopened'} your issue.`, link: `/projects/${sheet.project_id}/drawings/${sheet.id}?markup=${m.id}` }));
  }
  if (input.assigneeId && input.assigneeId !== m.assignee_id && input.assigneeId !== user.id)
    stmts.push(notifyStmt(c.env.DB, input.assigneeId, { type: 'drawing.issue', title: `Issue assigned to you on ${sheet.number}`, body: (m.text ?? '').slice(0, 200), link: `/projects/${sheet.project_id}/drawings/${sheet.id}?markup=${m.id}` }));
  if (stmts.length) await c.env.DB.batch(stmts);
  const row = await c.env.DB.prepare(`${MARKUP_SELECT} WHERE m.id = ?`).bind(m.id).first();
  const vis = input.visibility ?? m.visibility;
  if (vis === 'shared' || m.visibility === 'shared') notifyRoom(c, `sheet:${sheet.id}`, { type: 'markups.changed', revisionId: rev.id, markupId: m.id, clientId: input.clientId });
  return c.json({ item: serializeMarkup(row!) });
});

drawingRoutes.delete('/markups/:id', async (c) => {
  const user = c.get('user');
  const { m, rev, sheet, access } = await loadMarkup(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drawings.markup');
  const moderator = access.permissions.has('drawings.approve_markups');
  if (m.created_by !== user.id && !moderator) throw new HttpError(403, 'Only the author or a markup approver can delete this markup.');
  if (m.approved_at && !moderator) throw new HttpError(403, 'This markup has been approved as official and is locked.');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE markups SET deleted_at = ?, updated_by = ?, updated_at = ?, version = version + 1 WHERE id = ?').bind(nowIso(), user.id, nowIso(), m.id),
    auditStmt(c.env.DB, { actorId: user.id, action: 'drawings.markup_delete', entityType: 'markup', entityId: m.id, projectId: sheet.project_id, summary: `${user.name} deleted a ${m.type} markup on ${sheet.number}` }),
  ]);
  if (m.visibility === 'shared') notifyRoom(c, `sheet:${sheet.id}`, { type: 'markups.changed', revisionId: rev.id, markupId: m.id, deleted: true, clientId: c.req.query('clientId') });
  return c.json({ ok: true });
});

drawingRoutes.post('/markups/:id/approve', async (c) => {
  const user = c.get('user');
  const { m, rev, sheet, access } = await loadMarkup(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drawings.approve_markups');
  const input = await body(c, z.object({ approved: z.boolean() }));
  if (m.visibility !== 'shared') throw new HttpError(400, 'Private markups cannot be approved.');
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE markups SET approved_by = ?, approved_at = ?, version = version + 1, updated_at = ? WHERE id = ?').bind(input.approved ? user.id : null, input.approved ? now : null, now, m.id),
    auditStmt(c.env.DB, { actorId: user.id, action: input.approved ? 'drawings.markup_approve' : 'drawings.markup_unapprove', entityType: 'markup', entityId: m.id, projectId: sheet.project_id, summary: `${user.name} ${input.approved ? 'approved' : 'removed approval of'} a markup on ${sheet.number}` }),
  ]);
  notifyRoom(c, `sheet:${sheet.id}`, { type: 'markups.changed', revisionId: rev.id, markupId: m.id });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Comments

drawingRoutes.get('/markups/:id/comments', async (c) => {
  const user = c.get('user');
  const { m } = await loadMarkup(c.env, user, c.req.param('id'));
  const rows = await c.env.DB.prepare(
    `SELECT mc.id, mc.body, mc.file_id, mc.created_at, mc.edited_at, mc.created_by, u.name AS author_name, u.photo_key
       FROM markup_comments mc JOIN users u ON u.id = mc.created_by
      WHERE mc.markup_id = ? AND mc.deleted_at IS NULL ORDER BY mc.created_at`,
  )
    .bind(m.id)
    .all<{ photo_key: string | null; created_by: string }>();
  return c.json({ items: rows.results.map(({ photo_key, ...r }) => ({ ...r, author_photo: photo_key ? `/api/employees/${r.created_by}/photo` : null })) });
});

drawingRoutes.post('/markups/:id/comments', async (c) => {
  const user = c.get('user');
  const { m, rev, sheet, access } = await loadMarkup(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drawings.markup');
  const input = await body(c, z.object({ body: z.string().trim().min(1).max(4000), fileId: z.string().max(64).nullable().optional(), clientId: z.string().max(64).optional() }));
  if (input.fileId) {
    const f = await c.env.DB.prepare("SELECT uploaded_by, status, project_id FROM files WHERE id = ? AND purpose IN ('attachment','media')").bind(input.fileId).first<{ uploaded_by: string; status: string; project_id: string | null }>();
    if (!f || f.uploaded_by !== user.id || f.status !== 'ready' || f.project_id !== sheet.project_id) throw new HttpError(400, 'Upload the attachment first.');
  }
  const id = newId('mkc');
  const stmts = [
    c.env.DB.prepare('INSERT INTO markup_comments (id, markup_id, body, file_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, m.id, input.body, input.fileId ?? null, user.id, nowIso()),
    c.env.DB.prepare('UPDATE markups SET updated_at = ? WHERE id = ?').bind(nowIso(), m.id),
  ];
  const recipients = new Set([m.created_by, m.assignee_id].filter((x): x is string => !!x && x !== user.id));
  if (m.visibility === 'shared') {
    const prior = await c.env.DB.prepare('SELECT DISTINCT created_by FROM markup_comments WHERE markup_id = ? AND deleted_at IS NULL').bind(m.id).all<{ created_by: string }>();
    for (const p of prior.results) if (p.created_by !== user.id) recipients.add(p.created_by);
  }
  for (const r of recipients)
    stmts.push(notifyStmt(c.env.DB, r, { type: 'drawing.comment', title: `${user.name} commented on ${sheet.number}`, body: input.body.slice(0, 200), link: `/projects/${sheet.project_id}/drawings/${sheet.id}?markup=${m.id}` }));
  await c.env.DB.batch(stmts);
  if (m.visibility === 'shared') notifyRoom(c, `sheet:${sheet.id}`, { type: 'comments.changed', revisionId: rev.id, markupId: m.id, clientId: input.clientId });
  return c.json({ id }, 201);
});

drawingRoutes.delete('/comments/:id', async (c) => {
  const user = c.get('user');
  const row = await c.env.DB.prepare('SELECT id, markup_id, created_by FROM markup_comments WHERE id = ? AND deleted_at IS NULL').bind(c.req.param('id')).first<{ id: string; markup_id: string; created_by: string }>();
  if (!row) throw new HttpError(404, 'Comment not found.', 'not_found');
  const { rev, sheet, access } = await loadMarkup(c.env, user, row.markup_id);
  if (row.created_by !== user.id && !access.permissions.has('drawings.approve_markups')) throw new HttpError(403, 'You can only delete your own comments.');
  await c.env.DB.prepare('UPDATE markup_comments SET deleted_at = ? WHERE id = ?').bind(nowIso(), row.id).run();
  notifyRoom(c, `sheet:${sheet.id}`, { type: 'comments.changed', revisionId: rev.id, markupId: row.markup_id });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Issues across the project

drawingRoutes.get('/projects/:projectId/issues', async (c) => {
  const user = c.get('user');
  const projectId = c.req.param('projectId');
  const access = await projectAccess(c.env.DB, user, projectId);
  requireProjectPerm(access, 'drawings.view');
  const status = c.req.query('status') === 'resolved' ? 'resolved' : c.req.query('status') === 'all' ? null : 'open';
  const mine = c.req.query('mine') === '1';
  const rows = await c.env.DB.prepare(
    `${MARKUP_SELECT}
       JOIN drawing_sheets s ON s.id = m.sheet_id AND s.deleted_at IS NULL
       JOIN drawing_revisions r ON r.id = m.revision_id
      WHERE m.project_id = ? AND m.type = 'issue' AND m.deleted_at IS NULL AND m.visibility = 'shared'
        AND r.status = 'current'
        ${status ? 'AND m.status = ?' : ''} ${mine ? 'AND m.assignee_id = ?' : ''}
        ${canSeePending(access) ? '' : "AND s.current_revision_id IS NOT NULL"}
      ORDER BY m.status, m.due_date IS NULL, m.due_date, m.created_at DESC LIMIT 500`,
  )
    .bind(projectId, ...(status ? [status] : []), ...(mine ? [user.id] : []))
    .all<Record<string, unknown>>();
  const sheets = await c.env.DB.prepare('SELECT id, number, title FROM drawing_sheets WHERE project_id = ?').bind(projectId).all<{ id: string; number: string; title: string }>();
  const byId = new Map(sheets.results.map((s) => [s.id, s]));
  return c.json({ items: rows.results.map((r) => ({ ...serializeMarkup(r), sheet_number: byId.get(r.sheet_id as string)?.number, sheet_title: byId.get(r.sheet_id as string)?.title })) });
});

/** Used by the WebSocket route to authorize joining a sheet's collaboration room. */
export async function authorizeSheetRoom(env: Env, user: AuthUser, sheetId: string) {
  await loadSheet(env, user, sheetId);
}

/** Dashboard helpers. */
export async function pendingRevisionCount(db: D1Database, user: AuthUser): Promise<number> {
  if (!user.permissions.has('drawings.approve_revisions')) return 0;
  const viewAll = user.permissions.has('projects.view_all') && !user.isSubcontractor;
  const r = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM drawing_revisions r JOIN drawing_sheets s ON s.id = r.sheet_id AND s.deleted_at IS NULL
        WHERE r.status = 'pending' ${viewAll ? '' : 'AND r.project_id IN (SELECT project_id FROM project_members WHERE user_id = ?)'}`,
    )
    .bind(...(viewAll ? [] : [user.id]))
    .first<{ n: number }>();
  return r?.n ?? 0;
}

/** Pending revisions across all projects the user can approve in. */
drawingRoutes.get('/pending', async (c) => {
  const user = c.get('user');
  const viewAll = user.permissions.has('projects.view_all') && !user.isSubcontractor;
  const rows = await c.env.DB.prepare(
    `SELECT r.id, r.revision, r.revision_date, r.description, r.created_at, r.thumb_file_id, s.id AS sheet_id, s.number, s.title,
            p.id AS project_id, p.name AS project_name, u.name AS uploaded_by_name
       FROM drawing_revisions r JOIN drawing_sheets s ON s.id = r.sheet_id AND s.deleted_at IS NULL
       JOIN projects p ON p.id = r.project_id LEFT JOIN users u ON u.id = r.uploaded_by
      WHERE r.status = 'pending' ${viewAll ? '' : 'AND r.project_id IN (SELECT project_id FROM project_members WHERE user_id = ?)'}
      ORDER BY r.created_at DESC LIMIT 300`,
  )
    .bind(...(viewAll ? [] : [user.id]))
    .all<{ project_id: string }>();
  // Keep only projects where this user may approve revisions (company or project role).
  const allowed = new Map<string, boolean>();
  const items = [];
  for (const r of rows.results) {
    if (!allowed.has(r.project_id)) {
      const a = await projectAccess(c.env.DB, user, r.project_id).catch(() => null);
      allowed.set(r.project_id, !!a?.permissions.has('drawings.approve_revisions'));
    }
    if (allowed.get(r.project_id)) items.push(r);
  }
  return c.json({ items });
});
