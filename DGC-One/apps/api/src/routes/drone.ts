import { Hono, type Context } from 'hono';
import { broadcast } from '../collab';
import type { AppEnv, AuthUser, Env } from '../env';
import { auditStmt, notifyStmt } from '../lib/audit';
import { projectAccess, requireProjectPerm, type ProjectAccess } from '../lib/authz';
import { extOf, registerFileChecker, type FileRow } from '../lib/files';
import { HttpError, clientIp, newId, nowIso } from '../lib/util';
import { body, dateStr, optText, z } from '../lib/validate';

/**
 * Drone mapping datasets and 3D annotations.
 *
 *  - drone.view      see published datasets on projects the user can access
 *  - drone.upload    create datasets, add files, see unpublished datasets
 *  - drone.publish   publish/unpublish datasets, edit georeferencing
 *  - drone.annotate  add 3D pins/issues/labels and comments
 *  - drone.measure   add measurements (Phase 5)
 */
export const droneRoutes = new Hono<AppEnv>();

export const ASSET_KINDS = ['model', 'orthophoto', 'pointcloud', 'elevation', 'raw_image', 'report', 'other'] as const;
export const ANNOTATION_TYPES = ['pin', 'issue', 'label', 'distance', 'area', 'volume', 'elevation', 'polyline'] as const;
const MEASURE_TYPES = new Set(['distance', 'area', 'volume', 'elevation', 'polyline']);

const canSeeDrafts = (a: ProjectAccess) => a.permissions.has('drone.upload') || a.permissions.has('drone.publish');

interface DatasetRow {
  id: string;
  project_id: string;
  name: string;
  status: string;
  published: number;
  created_by: string | null;
}

// Drone files of unpublished datasets are only visible to uploaders/publishers.
registerFileChecker('drone', async (env: Env, user: AuthUser, f: FileRow) => {
  if (!f.project_id) return false;
  const access = await projectAccess(env.DB, user, f.project_id).catch(() => null);
  if (!access || !access.permissions.has('drone.view')) return false;
  if (canSeeDrafts(access)) return true;
  const ok = await env.DB.prepare(
    `SELECT 1 FROM drone_datasets d WHERE d.published = 1 AND d.deleted_at IS NULL
        AND (d.thumb_file_id = ? OR d.id IN (SELECT dataset_id FROM drone_assets WHERE file_id = ?)) LIMIT 1`,
  )
    .bind(f.id, f.id)
    .first();
  return !!ok;
});

async function loadDataset(env: Env, user: AuthUser, id: string) {
  const d = await env.DB.prepare('SELECT * FROM drone_datasets WHERE id = ? AND deleted_at IS NULL').bind(id).first<DatasetRow>();
  if (!d) throw new HttpError(404, 'Dataset not found.', 'not_found');
  const access = await projectAccess(env.DB, user, d.project_id);
  requireProjectPerm(access, 'drone.view');
  if (!d.published && !canSeeDrafts(access)) throw new HttpError(404, 'Dataset not found.', 'not_found');
  return { d, access };
}

function perms(a: ProjectAccess) {
  return {
    upload: a.permissions.has('drone.upload'),
    publish: a.permissions.has('drone.publish'),
    annotate: a.permissions.has('drone.annotate'),
    measure: a.permissions.has('drone.measure'),
  };
}

function notifyRoom(c: Context<AppEnv>, room: string, event: Record<string, unknown>) {
  const p = broadcast(c.env, room, event);
  try {
    c.executionCtx.waitUntil(p);
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------- Datasets

droneRoutes.get('/projects/:projectId', async (c) => {
  const user = c.get('user');
  const projectId = c.req.param('projectId');
  const access = await projectAccess(c.env.DB, user, projectId);
  requireProjectPerm(access, 'drone.view');
  const drafts = canSeeDrafts(access);
  const rows = await c.env.DB.prepare(
    `SELECT d.id, d.name, d.captured_on, d.aircraft, d.description, d.status, d.published, d.published_at, d.thumb_file_id, d.created_at, d.updated_at,
            p.name AS pilot_name, u.name AS created_by_name,
            (SELECT GROUP_CONCAT(DISTINCT kind) FROM drone_assets a WHERE a.dataset_id = d.id) AS kinds,
            (SELECT COUNT(*) FROM drone_assets a WHERE a.dataset_id = d.id AND a.kind = 'raw_image') AS raw_images,
            (SELECT COALESCE(SUM(f.size_bytes), 0) FROM drone_assets a JOIN files f ON f.id = a.file_id WHERE a.dataset_id = d.id) AS total_bytes,
            (SELECT COUNT(*) FROM annotations_3d n WHERE n.dataset_id = d.id AND n.deleted_at IS NULL AND (n.visibility = 'shared' OR n.created_by = ?)) AS annotation_count,
            (SELECT COUNT(*) FROM annotations_3d n WHERE n.dataset_id = d.id AND n.deleted_at IS NULL AND n.type = 'issue' AND n.status = 'open' AND n.visibility = 'shared') AS open_issues
       FROM drone_datasets d LEFT JOIN users p ON p.id = d.pilot_id LEFT JOIN users u ON u.id = d.created_by
      WHERE d.project_id = ? AND d.deleted_at IS NULL ${drafts ? '' : 'AND d.published = 1'}
      ORDER BY COALESCE(d.captured_on, d.created_at) DESC`,
  )
    .bind(user.id, projectId)
    .all();
  return c.json({ items: rows.results, permissions: perms(access) });
});

const datasetInput = z.object({
  name: z.string().trim().min(1).max(200),
  capturedOn: dateStr.nullable().optional(),
  pilotId: z.string().max(64).nullable().optional(),
  aircraft: optText(120),
  description: optText(4000),
});

droneRoutes.post('/projects/:projectId', async (c) => {
  const user = c.get('user');
  const projectId = c.req.param('projectId');
  const access = await projectAccess(c.env.DB, user, projectId);
  requireProjectPerm(access, 'drone.upload');
  const input = await body(c, datasetInput);
  const id = newId('dds');
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(
      'INSERT INTO drone_datasets (id, project_id, name, captured_on, pilot_id, aircraft, description, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, projectId, input.name, input.capturedOn ?? null, input.pilotId ?? user.id, input.aircraft ?? null, input.description ?? null, user.id, now, now),
    auditStmt(c.env.DB, { actorId: user.id, action: 'drone.dataset_create', entityType: 'drone_dataset', entityId: id, projectId, summary: `${user.name} created drone dataset "${input.name}"`, ip: clientIp(c.req.raw) }),
  ]);
  return c.json({ id }, 201);
});

droneRoutes.get('/datasets/:id', async (c) => {
  const user = c.get('user');
  const { d, access } = await loadDataset(c.env, user, c.req.param('id'));
  const db = c.env.DB;
  const [full, assets] = await db.batch([
    db.prepare(
      `SELECT d.*, p.name AS pilot_name, u.name AS created_by_name, pb.name AS published_by_name, pr.name AS project_name
         FROM drone_datasets d LEFT JOIN users p ON p.id = d.pilot_id LEFT JOIN users u ON u.id = d.created_by
         LEFT JOIN users pb ON pb.id = d.published_by JOIN projects pr ON pr.id = d.project_id WHERE d.id = ?`,
    ).bind(d.id),
    db.prepare(
      `SELECT a.id, a.kind, a.file_id, a.metadata, a.created_at, f.original_name, f.extension, f.size_bytes, f.scan_status, f.status AS file_status
         FROM drone_assets a JOIN files f ON f.id = a.file_id WHERE a.dataset_id = ? ORDER BY a.kind, a.created_at`,
    ).bind(d.id),
  ]);
  const ds = full.results[0] as Record<string, unknown>;
  return c.json({
    dataset: { ...ds, georef: ds.georef ? JSON.parse(ds.georef as string) : null },
    assets: (assets.results as Record<string, unknown>[]).map((a) => ({ ...a, metadata: a.metadata ? JSON.parse(a.metadata as string) : null })),
    permissions: perms(access),
  });
});

droneRoutes.patch('/datasets/:id', async (c) => {
  const user = c.get('user');
  const { d, access } = await loadDataset(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drone.upload');
  const input = await body(
    c,
    datasetInput.partial().extend({
      georef: z
        .object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), alt: z.number().min(-500).max(10000).optional(), headingDeg: z.number().min(-360).max(360).optional() })
        .nullable()
        .optional(),
      thumbFileId: z.string().max(64).nullable().optional(),
    }),
  );
  if (input.georef !== undefined) requireProjectPerm(access, 'drone.publish');
  if (input.thumbFileId) await checkOwnFile(c.env.DB, input.thumbFileId, user.id, d.project_id);
  const map: Record<string, string> = { name: 'name', capturedOn: 'captured_on', pilotId: 'pilot_id', aircraft: 'aircraft', description: 'description', georef: 'georef', thumbFileId: 'thumb_file_id' };
  const sets: string[] = [];
  const binds: unknown[] = [];
  for (const [k, col] of Object.entries(map)) {
    if (!(k in input)) continue;
    const v = (input as Record<string, unknown>)[k];
    sets.push(`${col} = ?`);
    binds.push(k === 'georef' ? (v ? JSON.stringify(v) : null) : v ?? null);
  }
  if (!sets.length) return c.json({ ok: true });
  await c.env.DB.prepare(`UPDATE drone_datasets SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...binds, nowIso(), d.id).run();
  notifyRoom(c, `drone:${d.id}`, { type: 'dataset.changed' });
  return c.json({ ok: true });
});

async function checkOwnFile(db: D1Database, fileId: string, userId: string, projectId: string) {
  const f = await db.prepare("SELECT uploaded_by, status, project_id, purpose FROM files WHERE id = ?").bind(fileId).first<{ uploaded_by: string; status: string; project_id: string | null; purpose: string }>();
  if (!f || f.purpose !== 'drone' || f.status !== 'ready' || f.uploaded_by !== userId || f.project_id !== projectId) throw new HttpError(400, 'Upload the file first.');
  return f;
}

const KIND_BY_EXT: Record<string, (typeof ASSET_KINDS)[number]> = {
  glb: 'model',
  gltf: 'model',
  obj: 'model',
  b3dm: 'model',
  ply: 'pointcloud',
  las: 'pointcloud',
  laz: 'pointcloud',
  pnts: 'pointcloud',
  tif: 'orthophoto',
  tiff: 'orthophoto',
  png: 'orthophoto',
  jpg: 'raw_image',
  jpeg: 'raw_image',
  csv: 'report',
  txt: 'report',
  json: 'other',
  zip: 'other',
  bin: 'other',
  mtl: 'other',
};

droneRoutes.post('/datasets/:id/assets', async (c) => {
  const user = c.get('user');
  const { d, access } = await loadDataset(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drone.upload');
  const input = await body(
    c,
    z.object({
      items: z.array(z.object({ fileId: z.string().max(64), kind: z.enum(ASSET_KINDS).optional(), metadata: z.record(z.unknown()).optional() })).min(1).max(2000),
    }),
  );
  const db = c.env.DB;
  const now = nowIso();
  const stmts: D1PreparedStatement[] = [];
  const kinds = new Set<string>();
  for (const it of input.items) {
    const f = await db.prepare('SELECT original_name FROM files WHERE id = ?').bind(it.fileId).first<{ original_name: string }>();
    await checkOwnFile(db, it.fileId, user.id, d.project_id);
    const kind = it.kind ?? KIND_BY_EXT[extOf(f!.original_name)] ?? 'other';
    kinds.add(kind);
    const meta = it.metadata ? JSON.stringify(it.metadata) : null;
    if (meta && meta.length > 20000) throw new HttpError(400, 'Asset metadata is too large.');
    stmts.push(db.prepare('INSERT INTO drone_assets (id, dataset_id, kind, file_id, metadata, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(newId('das'), d.id, kind, it.fileId, meta, user.id, now));
  }
  // Status: processed outputs make a dataset viewable; raw photos alone wait for external processing.
  const processed = [...kinds].some((k) => k === 'model' || k === 'orthophoto' || k === 'pointcloud');
  const existing = await db.prepare("SELECT COUNT(*) AS n FROM drone_assets WHERE dataset_id = ? AND kind IN ('model','orthophoto','pointcloud')").bind(d.id).first<{ n: number }>();
  const status = processed || (existing?.n ?? 0) > 0 ? 'ready' : kinds.has('raw_image') ? 'awaiting_processing' : d.status;
  stmts.push(db.prepare('UPDATE drone_datasets SET status = ?, updated_at = ? WHERE id = ?').bind(status, now, d.id));
  stmts.push(auditStmt(db, { actorId: user.id, action: 'drone.assets_add', entityType: 'drone_dataset', entityId: d.id, projectId: d.project_id, summary: `${user.name} added ${input.items.length} file(s) to "${d.name}"` }));
  await db.batch(stmts);
  notifyRoom(c, `drone:${d.id}`, { type: 'dataset.changed' });
  return c.json({ ok: true, status }, 201);
});

droneRoutes.delete('/datasets/:id/assets/:assetId', async (c) => {
  const user = c.get('user');
  const { d, access } = await loadDataset(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drone.upload');
  await c.env.DB.prepare('DELETE FROM drone_assets WHERE id = ? AND dataset_id = ?').bind(c.req.param('assetId'), d.id).run();
  notifyRoom(c, `drone:${d.id}`, { type: 'dataset.changed' });
  return c.json({ ok: true });
});

droneRoutes.post('/datasets/:id/publish', async (c) => {
  const user = c.get('user');
  const { d, access } = await loadDataset(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drone.publish');
  const input = await body(c, z.object({ published: z.boolean() }));
  if (input.published && d.status !== 'ready') throw new HttpError(409, 'Add a processed model, orthophoto or point cloud before publishing.');
  const now = nowIso();
  const stmts = [
    c.env.DB.prepare('UPDATE drone_datasets SET published = ?, published_by = ?, published_at = ?, updated_at = ? WHERE id = ?').bind(input.published ? 1 : 0, input.published ? user.id : null, input.published ? now : null, now, d.id),
    auditStmt(c.env.DB, { actorId: user.id, action: input.published ? 'drone.publish' : 'drone.unpublish', entityType: 'drone_dataset', entityId: d.id, projectId: d.project_id, summary: `${user.name} ${input.published ? 'published' : 'unpublished'} drone dataset "${d.name}"`, ip: clientIp(c.req.raw) }),
  ];
  if (input.published) {
    const members = await c.env.DB.prepare('SELECT user_id FROM project_members WHERE project_id = ? AND user_id != ?').bind(d.project_id, user.id).all<{ user_id: string }>();
    for (const m of members.results) stmts.push(notifyStmt(c.env.DB, m.user_id, { type: 'drone.published', title: `New drone map: ${d.name}`, body: 'A new drone mapping dataset is available.', link: `/projects/${d.project_id}/drone/${d.id}` }));
  }
  await c.env.DB.batch(stmts);
  notifyRoom(c, `drone:${d.id}`, { type: 'dataset.changed' });
  return c.json({ ok: true });
});

droneRoutes.delete('/datasets/:id', async (c) => {
  const user = c.get('user');
  const { d, access } = await loadDataset(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drone.publish');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE drone_datasets SET deleted_at = ?, published = 0 WHERE id = ?').bind(nowIso(), d.id),
    auditStmt(c.env.DB, { actorId: user.id, action: 'drone.dataset_delete', entityType: 'drone_dataset', entityId: d.id, projectId: d.project_id, summary: `${user.name} deleted drone dataset "${d.name}"`, ip: clientIp(c.req.raw) }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- 3D annotations

const vec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const annInput = z.object({
  type: z.enum(ANNOTATION_TYPES),
  geometry: z.object({ points: z.array(vec3).min(1).max(5000), normal: vec3.optional(), closed: z.boolean().optional() }),
  camera: z.object({ position: vec3, target: vec3 }).nullable().optional(),
  title: optText(200),
  text: optText(4000),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  result: z.record(z.union([z.number().finite(), z.string().max(100), z.null()])).nullable().optional(),
  visibility: z.enum(['private', 'shared']).optional(),
  status: z.enum(['open', 'resolved']).optional(),
  assigneeId: z.string().max(64).nullable().optional(),
  dueDate: dateStr.nullable().optional(),
  clientId: z.string().max(64).optional(),
});

/** Point-count rules per annotation type: [min, max]. */
const POINT_RULES: Record<string, [number, number]> = {
  pin: [1, 1],
  issue: [1, 1],
  label: [1, 1],
  elevation: [1, 1],
  distance: [2, 2],
  polyline: [2, 5000],
  area: [3, 5000],
  volume: [3, 5000],
};

type V3 = [number, number, number];
const clientVolume = z.object({
  cut: z.number().finite().min(0),
  fill: z.number().finite().min(0),
  baseElevation: z.number().finite(),
  baseMode: z.enum(['lowest', 'average', 'custom', 'survey']),
  cellSize: z.number().finite().positive(),
  comparedDatasetId: z.string().max(64).nullable().optional(),
});

/**
 * Measurement results are computed here from the stored points, so what everyone sees
 * matches the geometry. Volumes need the surface model, which only the browser has
 * loaded: those figures come from the client and are labelled as such.
 */
export function measurementResult(type: string, points: V3[], client?: Record<string, unknown> | null): Record<string, number | string | null> | null {
  const hyp = (a: V3, b: V3) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const hor = (a: V3, b: V3) => Math.hypot(b[0] - a[0], b[2] - a[2]);
  const r4 = (n: number) => Math.round(n * 10000) / 10000;
  if (type === 'elevation') return { elevation: r4(points[0][1]) };
  if (type === 'distance' || type === 'polyline') {
    let d3 = 0, d2 = 0;
    for (let i = 1; i < points.length; i++) {
      d3 += hyp(points[i - 1], points[i]);
      d2 += hor(points[i - 1], points[i]);
    }
    return { length: r4(d3), horizontal: r4(d2), rise: r4(points[points.length - 1][1] - points[0][1]), segments: points.length - 1 };
  }
  if (type === 'area' || type === 'volume') {
    let a = 0, per = 0;
    for (let i = 0; i < points.length; i++) {
      const p = points[i], q = points[(i + 1) % points.length];
      a += p[0] * q[2] - q[0] * p[2];
      per += hor(p, q);
    }
    const base = { area: r4(Math.abs(a) / 2), perimeter: r4(per) };
    if (type === 'area') return base;
    const v = clientVolume.safeParse(client ?? {});
    if (!v.success) throw new HttpError(400, 'Volume results are missing or invalid.');
    return { ...base, cut: r4(v.data.cut), fill: r4(v.data.fill), net: r4(v.data.fill - v.data.cut), baseElevation: r4(v.data.baseElevation), baseMode: v.data.baseMode, cellSize: r4(v.data.cellSize), comparedDatasetId: v.data.comparedDatasetId ?? null, computedBy: 'browser' };
  }
  return null;
}

function checkPoints(type: string, points: V3[]) {
  const [min, max] = POINT_RULES[type] ?? [1, 1];
  if (points.length < min || points.length > max) throw new HttpError(400, `A ${type} needs ${min === max ? min : `${min} or more`} point${min === 1 && max === 1 ? '' : 's'}.`);
}

const ANN_SELECT = `SELECT n.id, n.dataset_id, n.type, n.geometry, n.camera, n.title, n.text, n.color, n.result, n.visibility, n.status, n.assignee_id, n.due_date,
        n.version, n.created_by, n.created_at, n.updated_at, cu.name AS created_by_name, au.name AS assignee_name,
        (SELECT COUNT(*) FROM annotation_3d_comments c WHERE c.annotation_id = n.id AND c.deleted_at IS NULL) AS comment_count
   FROM annotations_3d n JOIN users cu ON cu.id = n.created_by LEFT JOIN users au ON au.id = n.assignee_id`;

function serializeAnn(r: Record<string, unknown>) {
  return {
    ...r,
    geometry: JSON.parse(r.geometry as string),
    camera: r.camera ? JSON.parse(r.camera as string) : null,
    result: r.result ? JSON.parse(r.result as string) : null,
  };
}

async function checkAssignee(db: D1Database, projectId: string, assigneeId?: string | null) {
  if (!assigneeId) return;
  const a = await db
    .prepare("SELECT 1 FROM users u WHERE u.id = ? AND u.status = 'active' AND (u.id IN (SELECT user_id FROM project_members WHERE project_id = ?) OR EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = u.role_id AND rp.permission = 'projects.view_all'))")
    .bind(assigneeId, projectId)
    .first();
  if (!a) throw new HttpError(400, 'The assignee does not have access to this project.');
}

droneRoutes.get('/datasets/:id/annotations', async (c) => {
  const user = c.get('user');
  const { d } = await loadDataset(c.env, user, c.req.param('id'));
  const rows = await c.env.DB.prepare(`${ANN_SELECT} WHERE n.dataset_id = ? AND n.deleted_at IS NULL AND (n.visibility = 'shared' OR n.created_by = ?) ORDER BY n.created_at`)
    .bind(d.id, user.id)
    .all();
  return c.json({ items: rows.results.map(serializeAnn) });
});

droneRoutes.post('/datasets/:id/annotations', async (c) => {
  const user = c.get('user');
  const { d, access } = await loadDataset(c.env, user, c.req.param('id'));
  const input = await body(c, annInput);
  requireProjectPerm(access, MEASURE_TYPES.has(input.type) ? 'drone.measure' : 'drone.annotate');
  if (input.type === 'issue' && input.visibility === 'private') throw new HttpError(400, 'Issues are always shared with the project team.');
  checkPoints(input.type, input.geometry.points);
  const result = measurementResult(input.type, input.geometry.points, input.result);
  await checkAssignee(c.env.DB, d.project_id, input.assigneeId);
  const id = newId('a3d');
  const now = nowIso();
  const stmts = [
    c.env.DB.prepare(
      `INSERT INTO annotations_3d (id, project_id, dataset_id, type, geometry, camera, title, text, color, result, visibility, status, assignee_id, due_date, created_by, created_at, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      d.project_id,
      d.id,
      input.type,
      JSON.stringify(input.geometry),
      input.camera ? JSON.stringify(input.camera) : null,
      input.title ?? null,
      input.text ?? null,
      input.color ?? '#c0392b',
      result ? JSON.stringify(result) : null,
      input.visibility ?? 'shared',
      input.status ?? 'open',
      input.assigneeId ?? null,
      input.dueDate ?? null,
      user.id,
      now,
      user.id,
      now,
    ),
  ];
  if (input.type === 'issue') {
    stmts.push(auditStmt(c.env.DB, { actorId: user.id, action: 'drone.issue_create', entityType: 'annotation_3d', entityId: id, projectId: d.project_id, summary: `${user.name} opened a 3D issue on "${d.name}": ${(input.title ?? input.text ?? '').slice(0, 80)}` }));
    if (input.assigneeId && input.assigneeId !== user.id)
      stmts.push(notifyStmt(c.env.DB, input.assigneeId, { type: 'drone.issue', title: `3D issue assigned to you: ${input.title ?? 'Issue'}`, body: (input.text ?? '').slice(0, 200), link: `/projects/${d.project_id}/drone/${d.id}?a=${id}` }));
  }
  await c.env.DB.batch(stmts);
  const row = await c.env.DB.prepare(`${ANN_SELECT} WHERE n.id = ?`).bind(id).first();
  if ((input.visibility ?? 'shared') === 'shared') notifyRoom(c, `drone:${d.id}`, { type: 'annotations.changed', id, clientId: input.clientId });
  return c.json({ item: serializeAnn(row!) }, 201);
});

async function loadAnn(env: Env, user: AuthUser, id: string) {
  const n = await env.DB.prepare('SELECT * FROM annotations_3d WHERE id = ? AND deleted_at IS NULL').bind(id).first<{
    id: string;
    dataset_id: string;
    type: string;
    visibility: string;
    created_by: string;
    assignee_id: string | null;
    status: string;
    title: string | null;
    text: string | null;
  }>();
  if (!n || (n.visibility === 'private' && n.created_by !== user.id)) throw new HttpError(404, 'Annotation not found.', 'not_found');
  const { d, access } = await loadDataset(env, user, n.dataset_id);
  return { n, d, access };
}

droneRoutes.patch('/annotations/:id', async (c) => {
  const user = c.get('user');
  const { n, d, access } = await loadAnn(c.env, user, c.req.param('id'));
  const input = await body(c, annInput.omit({ type: true }).partial().extend({ version: z.number().int().min(1) }));
  const own = n.created_by === user.id;
  const moderator = access.permissions.has('drone.publish');
  const statusOnly = Object.keys(input).every((k) => ['status', 'version', 'clientId'].includes(k));
  const mayResolve = own || moderator || n.assignee_id === user.id || access.permissions.has('projects.edit');
  requireProjectPerm(access, MEASURE_TYPES.has(n.type) ? 'drone.measure' : 'drone.annotate');
  if (statusOnly ? !mayResolve : !own && !moderator) throw new HttpError(403, 'Only the author or a publisher can change this annotation.');
  if (input.visibility === 'private' && (n.type === 'issue' || !own)) throw new HttpError(400, 'This annotation cannot be made private.');
  if (input.geometry) {
    checkPoints(n.type, input.geometry.points);
    input.result = measurementResult(n.type, input.geometry.points, input.result) as typeof input.result;
  } else if ('result' in input) delete input.result; // results always follow the geometry
  await checkAssignee(c.env.DB, d.project_id, input.assigneeId);
  const map: Record<string, string> = { geometry: 'geometry', camera: 'camera', title: 'title', text: 'text', color: 'color', result: 'result', visibility: 'visibility', status: 'status', assigneeId: 'assignee_id', dueDate: 'due_date' };
  const sets: string[] = [];
  const binds: unknown[] = [];
  for (const [k, col] of Object.entries(map)) {
    if (!(k in input)) continue;
    const v = (input as Record<string, unknown>)[k];
    sets.push(`${col} = ?`);
    binds.push(['geometry', 'camera', 'result'].includes(k) ? (v ? JSON.stringify(v) : null) : v ?? null);
  }
  if (!sets.length) return c.json({ ok: true });
  const r = await c.env.DB.prepare(`UPDATE annotations_3d SET ${sets.join(', ')}, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ? AND version = ? AND deleted_at IS NULL`)
    .bind(...binds, user.id, nowIso(), n.id, input.version)
    .run();
  if (!r.meta.changes) throw new HttpError(409, 'Someone else changed this annotation. Your view has been refreshed.', 'conflict');
  const stmts: D1PreparedStatement[] = [];
  if (n.type === 'issue' && input.status && input.status !== n.status && n.created_by !== user.id)
    stmts.push(notifyStmt(c.env.DB, n.created_by, { type: 'drone.issue', title: `3D issue ${input.status === 'resolved' ? 'resolved' : 'reopened'}`, body: `${user.name} ${input.status === 'resolved' ? 'resolved' : 'reopened'} "${n.title ?? 'issue'}".`, link: `/projects/${d.project_id}/drone/${d.id}?a=${n.id}` }));
  if (input.assigneeId && input.assigneeId !== n.assignee_id && input.assigneeId !== user.id)
    stmts.push(notifyStmt(c.env.DB, input.assigneeId, { type: 'drone.issue', title: `3D issue assigned to you: ${n.title ?? 'Issue'}`, body: (n.text ?? '').slice(0, 200), link: `/projects/${d.project_id}/drone/${d.id}?a=${n.id}` }));
  if (stmts.length) await c.env.DB.batch(stmts);
  const row = await c.env.DB.prepare(`${ANN_SELECT} WHERE n.id = ?`).bind(n.id).first();
  notifyRoom(c, `drone:${d.id}`, { type: 'annotations.changed', id: n.id, clientId: input.clientId });
  return c.json({ item: serializeAnn(row!) });
});

droneRoutes.delete('/annotations/:id', async (c) => {
  const user = c.get('user');
  const { n, d, access } = await loadAnn(c.env, user, c.req.param('id'));
  if (n.created_by !== user.id && !access.permissions.has('drone.publish')) throw new HttpError(403, 'Only the author or a publisher can delete this annotation.');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE annotations_3d SET deleted_at = ?, version = version + 1 WHERE id = ?').bind(nowIso(), n.id),
    auditStmt(c.env.DB, { actorId: user.id, action: 'drone.annotation_delete', entityType: 'annotation_3d', entityId: n.id, projectId: d.project_id, summary: `${user.name} deleted a 3D ${n.type} on "${d.name}"` }),
  ]);
  notifyRoom(c, `drone:${d.id}`, { type: 'annotations.changed', id: n.id, deleted: true, clientId: c.req.query('clientId') });
  return c.json({ ok: true });
});

droneRoutes.get('/annotations/:id/comments', async (c) => {
  const user = c.get('user');
  const { n } = await loadAnn(c.env, user, c.req.param('id'));
  const rows = await c.env.DB.prepare(
    `SELECT c.id, c.body, c.file_id, c.created_at, c.created_by, u.name AS author_name, u.photo_key
       FROM annotation_3d_comments c JOIN users u ON u.id = c.created_by WHERE c.annotation_id = ? AND c.deleted_at IS NULL ORDER BY c.created_at`,
  )
    .bind(n.id)
    .all<{ photo_key: string | null; created_by: string }>();
  return c.json({ items: rows.results.map(({ photo_key, ...r }) => ({ ...r, author_photo: photo_key ? `/api/employees/${r.created_by}/photo` : null })) });
});

droneRoutes.post('/annotations/:id/comments', async (c) => {
  const user = c.get('user');
  const { n, d, access } = await loadAnn(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drone.annotate');
  const input = await body(c, z.object({ body: z.string().trim().min(1).max(4000), fileId: z.string().max(64).nullable().optional(), clientId: z.string().max(64).optional() }));
  if (input.fileId) {
    const f = await c.env.DB.prepare("SELECT uploaded_by, status, project_id FROM files WHERE id = ? AND purpose IN ('attachment','media')").bind(input.fileId).first<{ uploaded_by: string; status: string; project_id: string | null }>();
    if (!f || f.uploaded_by !== user.id || f.status !== 'ready' || f.project_id !== d.project_id) throw new HttpError(400, 'Upload the attachment first.');
  }
  const id = newId('a3c');
  const stmts = [c.env.DB.prepare('INSERT INTO annotation_3d_comments (id, annotation_id, body, file_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, n.id, input.body, input.fileId ?? null, user.id, nowIso())];
  for (const r of new Set([n.created_by, n.assignee_id].filter((x): x is string => !!x && x !== user.id)))
    stmts.push(notifyStmt(c.env.DB, r, { type: 'drone.comment', title: `${user.name} commented on a 3D ${n.type}`, body: input.body.slice(0, 200), link: `/projects/${d.project_id}/drone/${d.id}?a=${n.id}` }));
  await c.env.DB.batch(stmts);
  if (n.visibility === 'shared') notifyRoom(c, `drone:${d.id}`, { type: 'comments.changed', id: n.id, clientId: input.clientId });
  return c.json({ id }, 201);
});

droneRoutes.delete('/comments/:id', async (c) => {
  const user = c.get('user');
  const row = await c.env.DB.prepare('SELECT id, annotation_id, created_by FROM annotation_3d_comments WHERE id = ? AND deleted_at IS NULL').bind(c.req.param('id')).first<{ id: string; annotation_id: string; created_by: string }>();
  if (!row) throw new HttpError(404, 'Comment not found.', 'not_found');
  const { d, access } = await loadAnn(c.env, user, row.annotation_id);
  if (row.created_by !== user.id && !access.permissions.has('drone.publish')) throw new HttpError(403, 'You can only delete your own comments.');
  await c.env.DB.prepare('UPDATE annotation_3d_comments SET deleted_at = ? WHERE id = ?').bind(nowIso(), row.id).run();
  notifyRoom(c, `drone:${d.id}`, { type: 'comments.changed', id: row.annotation_id });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Drawing overlays

const transformInput = z
  .object({ a: z.number().finite(), b: z.number().finite(), tx: z.number().finite(), tz: z.number().finite() })
  .refine((t) => Math.hypot(t.a, t.b) > 1e-9 && Math.hypot(t.a, t.b) < 1000, 'Invalid overlay scale.');
const cropInput = z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]).refine((c) => c[2] > c[0] && c[3] > c[1], 'Invalid crop.');

droneRoutes.get('/datasets/:id/overlays', async (c) => {
  const user = c.get('user');
  const { d, access } = await loadDataset(c.env, user, c.req.param('id'));
  // Overlays show drawings, so they follow drawing visibility too.
  if (!access.permissions.has('drawings.view')) return c.json({ items: [], canManage: false });
  const seePending = access.permissions.has('drawings.upload') || access.permissions.has('drawings.approve_revisions');
  const rows = await c.env.DB.prepare(
    `SELECT o.id, o.name, o.transform, o.crop, o.opacity, o.revision_id, o.created_at, o.updated_at, u.name AS created_by_name,
            r.file_id, r.page_index, r.page_width, r.page_height, r.revision, r.status AS revision_status, s.id AS sheet_id, s.number AS sheet_number, s.title AS sheet_title,
            s.current_revision_id
       FROM drone_overlays o JOIN drawing_revisions r ON r.id = o.revision_id JOIN drawing_sheets s ON s.id = r.sheet_id JOIN users u ON u.id = o.created_by
      WHERE o.dataset_id = ? AND o.deleted_at IS NULL AND s.deleted_at IS NULL AND r.status != 'rejected' ${seePending ? '' : "AND r.status != 'pending'"}
      ORDER BY o.created_at`,
  )
    .bind(d.id)
    .all<Record<string, unknown>>();
  return c.json({
    items: rows.results.map((r) => ({ ...r, transform: JSON.parse(r.transform as string), crop: r.crop ? JSON.parse(r.crop as string) : null })),
    canManage: access.permissions.has('drone.publish'),
  });
});

droneRoutes.post('/datasets/:id/overlays', async (c) => {
  const user = c.get('user');
  const { d, access } = await loadDataset(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'drone.publish');
  requireProjectPerm(access, 'drawings.view');
  const input = await body(c, z.object({ revisionId: z.string().max(64), name: optText(200), transform: transformInput, crop: cropInput.nullable().optional(), opacity: z.number().min(0.05).max(1).optional() }));
  const rev = await c.env.DB.prepare("SELECT r.id FROM drawing_revisions r JOIN drawing_sheets s ON s.id = r.sheet_id WHERE r.id = ? AND r.project_id = ? AND s.deleted_at IS NULL AND r.status IN ('current','superseded')")
    .bind(input.revisionId, d.project_id)
    .first();
  if (!rev) throw new HttpError(400, 'Choose an approved drawing revision from this project.');
  const id = newId('dov');
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO drone_overlays (id, project_id, dataset_id, revision_id, name, transform, crop, opacity, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
      id, d.project_id, d.id, input.revisionId, input.name ?? null, JSON.stringify(input.transform), input.crop ? JSON.stringify(input.crop) : null, input.opacity ?? 0.75, user.id, now, now,
    ),
    auditStmt(c.env.DB, { actorId: user.id, action: 'drone.overlay_create', entityType: 'drone_overlay', entityId: id, projectId: d.project_id, summary: `${user.name} aligned a drawing overlay on "${d.name}"` }),
  ]);
  notifyRoom(c, `drone:${d.id}`, { type: 'overlays.changed' });
  return c.json({ id }, 201);
});

async function loadOverlay(env: Env, user: AuthUser, id: string) {
  const o = await env.DB.prepare('SELECT id, dataset_id FROM drone_overlays WHERE id = ? AND deleted_at IS NULL').bind(id).first<{ id: string; dataset_id: string }>();
  if (!o) throw new HttpError(404, 'Overlay not found.', 'not_found');
  const { d, access } = await loadDataset(env, user, o.dataset_id);
  requireProjectPerm(access, 'drone.publish');
  return { o, d };
}

droneRoutes.patch('/overlays/:id', async (c) => {
  const user = c.get('user');
  const { o, d } = await loadOverlay(c.env, user, c.req.param('id'));
  const input = await body(c, z.object({ name: optText(200), transform: transformInput.optional(), crop: cropInput.nullable().optional(), opacity: z.number().min(0.05).max(1).optional() }));
  const sets: string[] = [];
  const binds: unknown[] = [];
  if ('name' in input) sets.push('name = ?'), binds.push(input.name ?? null);
  if (input.transform) sets.push('transform = ?'), binds.push(JSON.stringify(input.transform));
  if ('crop' in input) sets.push('crop = ?'), binds.push(input.crop ? JSON.stringify(input.crop) : null);
  if (input.opacity !== undefined) sets.push('opacity = ?'), binds.push(input.opacity);
  if (!sets.length) return c.json({ ok: true });
  await c.env.DB.prepare(`UPDATE drone_overlays SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...binds, nowIso(), o.id).run();
  notifyRoom(c, `drone:${d.id}`, { type: 'overlays.changed' });
  return c.json({ ok: true });
});

droneRoutes.delete('/overlays/:id', async (c) => {
  const user = c.get('user');
  const { o, d } = await loadOverlay(c.env, user, c.req.param('id'));
  await c.env.DB.prepare('UPDATE drone_overlays SET deleted_at = ? WHERE id = ?').bind(nowIso(), o.id).run();
  notifyRoom(c, `drone:${d.id}`, { type: 'overlays.changed' });
  return c.json({ ok: true });
});

export async function authorizeDroneRoom(env: Env, user: AuthUser, id: string) {
  await loadDataset(env, user, id);
}

/** Latest published dataset per visible project (dashboard widget). */
export async function latestDroneDatasets(db: D1Database, visSql: string, binds: unknown[]) {
  const r = await db
    .prepare(
      `SELECT d.id, d.name, d.captured_on, d.thumb_file_id, p.id AS project_id, p.name AS project_name
         FROM drone_datasets d JOIN projects p ON p.id = d.project_id
        WHERE d.published = 1 AND d.deleted_at IS NULL AND p.status != 'archived' AND ${visSql}
        ORDER BY COALESCE(d.captured_on, d.created_at) DESC LIMIT 6`,
    )
    .bind(...binds)
    .all();
  return r.results;
}
