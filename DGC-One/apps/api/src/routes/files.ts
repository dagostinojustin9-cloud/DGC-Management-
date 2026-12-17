import { Hono } from 'hono';
import type { AppEnv, Env } from '../env';
import { has, projectAccess } from '../lib/authz';
import {
  ALLOWED_EXT,
  CONTENT_TYPES,
  MAX_SIZE,
  PURPOSES,
  assertCanReadFile,
  contentMatches,
  extOf,
  safeName,
  serveObject,
  signFileUrl,
  storageKey,
  verifyFileToken,
  type FilePurpose,
  type FileRow,
} from '../lib/files';
import { loadAuthUser } from '../lib/authz';
import { HttpError, clientIp, newId, nowIso } from '../lib/util';
import { body, z } from '../lib/validate';

/**
 * File storage API.
 *
 * - Small files (<= 90 MB): PUT /api/files/upload — single streamed request.
 * - Large files: multipart (create → upload parts → complete). Parts are
 *   recorded in D1 so an interrupted upload can resume from the last good part.
 * - Every file lives in a PRIVATE R2 bucket and is only served through the
 *   Worker after an authorization check, or via a short-lived signed URL.
 */
export const fileRoutes = new Hono<AppEnv>();

const PART_SIZE = 10 * 1024 * 1024; // R2 requires >= 5 MiB for all parts but the last
const SINGLE_MAX = 90 * 1024 * 1024;

const UPLOAD_PERM: Record<FilePurpose, Parameters<typeof has>[1] | null> = {
  document: 'documents.upload',
  drawing: 'drawings.upload',
  media: 'media.upload',
  drone: 'drone.upload',
  avatar: null, // own avatar always; others need employees.manage (checked where used)
  cover: 'projects.edit',
  attachment: null, // any signed-in user may attach to things they can comment on
  certification: null,
  ticket: 'it.submit',
};

async function checkUpload(env: Env, user: AppEnv['Variables']['user'], purpose: FilePurpose, projectId: string | null) {
  const perm = UPLOAD_PERM[purpose];
  if (projectId) {
    const access = await projectAccess(env.DB, user, projectId);
    if (perm && !access.permissions.has(perm)) throw new HttpError(403, 'You do not have permission to upload here.', 'forbidden');
  } else if (perm && !has(user, perm)) {
    throw new HttpError(403, 'You do not have permission to upload here.', 'forbidden');
  }
}

function validateName(purpose: FilePurpose, name: string, size: number) {
  const ext = extOf(name);
  if (!ALLOWED_EXT[purpose].includes(ext)) {
    throw new HttpError(415, `.${ext || '?'} files are not accepted here. Allowed: ${ALLOWED_EXT[purpose].join(', ')}`, 'file_type');
  }
  if (size > MAX_SIZE[purpose]) throw new HttpError(413, 'File is too large.', 'too_large');
  return ext;
}

async function verifyContent(env: Env, f: { id: string; storage_key: string; extension: string }) {
  const head = await env.FILES.get(f.storage_key, { range: { offset: 0, length: 2048 } });
  if (!head) throw new HttpError(500, 'Uploaded content is missing.');
  const bytes = new Uint8Array(await head.arrayBuffer());
  if (!contentMatches(f.extension, bytes)) {
    await env.FILES.delete(f.storage_key);
    await env.DB.prepare("UPDATE files SET status = 'failed' WHERE id = ?").bind(f.id).run();
    throw new HttpError(415, `The file content does not match its .${f.extension} extension and was rejected.`, 'content_mismatch');
  }
}

/** Optional malware scanning hand-off (see docs/SECURITY.md). */
async function requestScan(env: Env, ctx: ExecutionContext | undefined, fileId: string, uploaderId: string) {
  const hook = (env as Env & { MALWARE_SCAN_WEBHOOK?: string }).MALWARE_SCAN_WEBHOOK;
  if (!hook) return;
  await env.DB.prepare("UPDATE files SET scan_status = 'pending' WHERE id = ?").bind(fileId).run();
  const { url } = await signFileUrl(env, fileId, uploaderId, 3600);
  const p = fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileId, downloadPath: url }) }).catch(() => undefined);
  if (ctx) ctx.waitUntil(p);
}

function publicFile(f: FileRow) {
  return {
    id: f.id,
    name: f.original_name,
    contentType: f.content_type,
    extension: f.extension,
    size: f.size_bytes,
    status: f.status,
    scanStatus: f.scan_status,
    purpose: f.purpose,
    projectId: f.project_id,
    createdAt: f.created_at,
    hasThumb: !!f.thumb_key,
    hasPreview: !!f.preview_key,
  };
}

const purposeSchema = z.enum(PURPOSES as [FilePurpose, ...FilePurpose[]]);

// ------------------------------------------------------------------ Single upload

fileRoutes.put('/upload', async (c) => {
  const user = c.get('user');
  const purpose = purposeSchema.parse(c.req.query('purpose'));
  const projectId = c.req.query('projectId') || null;
  const name = safeName(c.req.query('name') ?? '');
  const len = parseInt(c.req.header('Content-Length') ?? '0', 10);
  if (!len) throw new HttpError(411, 'Content-Length is required.');
  if (len > SINGLE_MAX) throw new HttpError(413, 'Use multipart upload for files over 90 MB.');
  const ext = validateName(purpose, name, len);
  await checkUpload(c.env, user, purpose, projectId);
  const id = newId('fil');
  const key = storageKey(purpose, projectId, id, ext);
  const contentType = CONTENT_TYPES[ext] ?? 'application/octet-stream';
  await c.env.DB.prepare(
    `INSERT INTO files (id, storage_key, project_id, purpose, original_name, content_type, extension, size_bytes, status, uploaded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?)`,
  )
    .bind(id, key, projectId, purpose, name, contentType, ext, len, user.id, nowIso())
    .run();
  if (!c.req.raw.body) throw new HttpError(400, 'Empty upload.');
  const obj = await c.env.FILES.put(key, c.req.raw.body, {
    httpMetadata: { contentType },
    customMetadata: { fileId: id, uploadedBy: user.id, originalName: name },
  });
  await verifyContent(c.env, { id, storage_key: key, extension: ext });
  await c.env.DB.prepare("UPDATE files SET status = 'ready', size_bytes = ?, completed_at = ? WHERE id = ?").bind(obj?.size ?? len, nowIso(), id).run();
  await requestScan(c.env, c.executionCtx as ExecutionContext, id, user.id);
  const row = await c.env.DB.prepare('SELECT * FROM files WHERE id = ?').bind(id).first<FileRow>();
  return c.json({ file: publicFile(row!) }, 201);
});

// ------------------------------------------------------------------ Multipart (resumable)

fileRoutes.post('/multipart', async (c) => {
  const user = c.get('user');
  const input = await body(
    c,
    z.object({ purpose: purposeSchema, projectId: z.string().max(64).nullable().optional(), name: z.string().min(1).max(300), size: z.number().int().positive() }),
  );
  const name = safeName(input.name);
  const ext = validateName(input.purpose, name, input.size);
  const projectId = input.projectId ?? null;
  await checkUpload(c.env, user, input.purpose, projectId);
  const id = newId('fil');
  const key = storageKey(input.purpose, projectId, id, ext);
  const contentType = CONTENT_TYPES[ext] ?? 'application/octet-stream';
  const mpu = await c.env.FILES.createMultipartUpload(key, {
    httpMetadata: { contentType },
    customMetadata: { fileId: id, uploadedBy: user.id, originalName: name },
  });
  await c.env.DB.prepare(
    `INSERT INTO files (id, storage_key, project_id, purpose, original_name, content_type, extension, size_bytes, status, multipart_upload_id, part_size, uploaded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?, ?)`,
  )
    .bind(id, key, projectId, input.purpose, name, contentType, ext, input.size, mpu.uploadId, PART_SIZE, user.id, nowIso())
    .run();
  return c.json({ fileId: id, partSize: PART_SIZE, totalParts: Math.ceil(input.size / PART_SIZE) }, 201);
});

async function ownUpload(c: { env: Env }, userId: string, fileId: string) {
  const f = await c.env.DB.prepare('SELECT * FROM files WHERE id = ?').bind(fileId).first<FileRow>();
  if (!f || f.uploaded_by !== userId) throw new HttpError(404, 'Upload not found.');
  if (f.status !== 'uploading' || !f.multipart_upload_id) throw new HttpError(409, 'This upload is already finished.');
  return f;
}

fileRoutes.get('/multipart/:id', async (c) => {
  const f = await ownUpload(c, c.get('user').id, c.req.param('id'));
  const parts = await c.env.DB.prepare('SELECT part_number, size_bytes FROM upload_parts WHERE file_id = ? ORDER BY part_number').bind(f.id).all();
  return c.json({ fileId: f.id, partSize: f.part_size, size: f.size_bytes, parts: parts.results });
});

fileRoutes.put('/multipart/:id/:part', async (c) => {
  const f = await ownUpload(c, c.get('user').id, c.req.param('id'));
  const part = parseInt(c.req.param('part'), 10);
  const total = Math.ceil(f.size_bytes / (f.part_size ?? PART_SIZE));
  if (!Number.isInteger(part) || part < 1 || part > total) throw new HttpError(400, 'Invalid part number.');
  const len = parseInt(c.req.header('Content-Length') ?? '0', 10);
  const expected = part < total ? f.part_size! : f.size_bytes - (total - 1) * f.part_size!;
  if (len !== expected) throw new HttpError(400, `Part ${part} must be exactly ${expected} bytes.`);
  if (!c.req.raw.body) throw new HttpError(400, 'Empty part.');
  const mpu = c.env.FILES.resumeMultipartUpload(f.storage_key, f.multipart_upload_id!);
  const uploaded = await mpu.uploadPart(part, c.req.raw.body);
  await c.env.DB.prepare(
    'INSERT INTO upload_parts (file_id, part_number, etag, size_bytes) VALUES (?, ?, ?, ?) ON CONFLICT(file_id, part_number) DO UPDATE SET etag = excluded.etag, size_bytes = excluded.size_bytes',
  )
    .bind(f.id, part, uploaded.etag, len)
    .run();
  return c.json({ part, etag: uploaded.etag });
});

fileRoutes.post('/multipart/:id/complete', async (c) => {
  const user = c.get('user');
  const f = await ownUpload(c, user.id, c.req.param('id'));
  const parts = await c.env.DB.prepare('SELECT part_number, etag, size_bytes FROM upload_parts WHERE file_id = ? ORDER BY part_number')
    .bind(f.id)
    .all<{ part_number: number; etag: string; size_bytes: number }>();
  const total = Math.ceil(f.size_bytes / (f.part_size ?? PART_SIZE));
  if (parts.results.length !== total) throw new HttpError(409, `Upload incomplete: ${parts.results.length} of ${total} parts received.`, 'incomplete');
  const mpu = c.env.FILES.resumeMultipartUpload(f.storage_key, f.multipart_upload_id!);
  const obj = await mpu.complete(parts.results.map((p) => ({ partNumber: p.part_number, etag: p.etag })));
  await verifyContent(c.env, f);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE files SET status = 'ready', size_bytes = ?, completed_at = ?, multipart_upload_id = NULL WHERE id = ?").bind(obj.size, nowIso(), f.id),
    c.env.DB.prepare('DELETE FROM upload_parts WHERE file_id = ?').bind(f.id),
  ]);
  await requestScan(c.env, c.executionCtx as ExecutionContext, f.id, user.id);
  const row = await c.env.DB.prepare('SELECT * FROM files WHERE id = ?').bind(f.id).first<FileRow>();
  return c.json({ file: publicFile(row!) });
});

fileRoutes.delete('/multipart/:id', async (c) => {
  const f = await ownUpload(c, c.get('user').id, c.req.param('id'));
  try {
    await c.env.FILES.resumeMultipartUpload(f.storage_key, f.multipart_upload_id!).abort();
  } catch {
    /* already gone */
  }
  await c.env.DB.prepare("UPDATE files SET status = 'failed' WHERE id = ?").bind(f.id).run();
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ Derived previews

/** Store a client-generated thumbnail or preview next to (never instead of) the original. */
fileRoutes.put('/:id/derived/:kind', async (c) => {
  const user = c.get('user');
  const kind = c.req.param('kind');
  if (kind !== 'thumb' && kind !== 'preview') throw new HttpError(400, 'Unknown derivative.');
  const f = await c.env.DB.prepare('SELECT * FROM files WHERE id = ?').bind(c.req.param('id')).first<FileRow>();
  if (!f || f.uploaded_by !== user.id) throw new HttpError(404, 'File not found.');
  const len = parseInt(c.req.header('Content-Length') ?? '0', 10);
  if (!len || len > 8 * 1024 * 1024) throw new HttpError(413, 'Preview too large.');
  const buf = new Uint8Array(await c.req.arrayBuffer());
  if (!contentMatches('jpg', buf) && !contentMatches('png', buf) && !contentMatches('webp', buf)) throw new HttpError(415, 'Preview must be an image.');
  const key = `derived/${f.id}/${kind}`;
  await c.env.FILES.put(key, buf, { httpMetadata: { contentType: c.req.header('Content-Type') ?? 'image/jpeg' } });
  await c.env.DB.prepare(`UPDATE files SET ${kind === 'thumb' ? 'thumb_key' : 'preview_key'} = ? WHERE id = ?`).bind(key, f.id).run();
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ Reading

async function loadFile(env: Env, id: string) {
  const f = await env.DB.prepare('SELECT * FROM files WHERE id = ?').bind(id).first<FileRow>();
  if (!f) throw new HttpError(404, 'File not found.', 'not_found');
  return f;
}

async function logAccess(env: Env, fileId: string, userId: string, action: string, req: Request) {
  await env.DB.prepare('INSERT INTO file_access_log (id, file_id, user_id, action, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(newId('fal'), fileId, userId, action, clientIp(req), nowIso())
    .run();
}

fileRoutes.get('/:id', async (c) => {
  const f = await loadFile(c.env, c.req.param('id'));
  await assertCanReadFile(c.env, c.get('user'), f);
  return c.json({ file: publicFile(f) });
});

fileRoutes.get('/:id/content', async (c) => {
  const user = c.get('user');
  const f = await loadFile(c.env, c.req.param('id'));
  await assertCanReadFile(c.env, user, f);
  const download = c.req.query('download') === '1';
  // Only log whole-file reads (range requests from viewers would flood the log).
  if (!c.req.header('Range')) await logAccess(c.env, f.id, user.id, download ? 'download' : 'view', c.req.raw);
  return serveObject(c.env, f.storage_key, c.req.raw, {
    filename: f.original_name,
    contentType: f.content_type,
    disposition: download ? 'attachment' : 'inline',
    cacheSeconds: 3600,
  });
});

fileRoutes.get('/:id/thumb', async (c) => {
  const f = await loadFile(c.env, c.req.param('id'));
  await assertCanReadFile(c.env, c.get('user'), f);
  const key = c.req.query('size') === 'preview' ? f.preview_key ?? f.thumb_key : f.thumb_key;
  if (!key) throw new HttpError(404, 'No preview available.');
  return serveObject(c.env, key, c.req.raw, { filename: `${f.id}.jpg`, contentType: 'image/jpeg', disposition: 'inline', cacheSeconds: 86400 });
});

/** Issue a short-lived signed download URL (e.g. for the desktop app's "open with" or sharing a link with a colleague who is signed in). */
fileRoutes.post('/:id/signed-url', async (c) => {
  const user = c.get('user');
  const f = await loadFile(c.env, c.req.param('id'));
  await assertCanReadFile(c.env, user, f);
  const r = await signFileUrl(c.env, f.id, user.id, 300, c.req.query('inline') === '1' ? 'inline' : 'attachment');
  await logAccess(c.env, f.id, user.id, 'signed_url', c.req.raw);
  return c.json(r);
});

// ------------------------------------------------------------------ Signed download (no cookie needed)

export const signedFileRoutes = new Hono<AppEnv>();
signedFileRoutes.get('/:token', async (c) => {
  const t = await verifyFileToken(c.env, c.req.param('token'));
  if (!t) throw new HttpError(403, 'This download link has expired. Request a new one from DGC One.', 'expired');
  // Re-check that the issuing user is still active and still authorized.
  const user = await loadAuthUser(c.env.DB, t.userId);
  if (!user) throw new HttpError(403, 'This download link is no longer valid.', 'expired');
  const f = await loadFile(c.env, t.fileId);
  await assertCanReadFile(c.env, user, f);
  if (!c.req.header('Range')) await logAccess(c.env, f.id, user.id, 'download', c.req.raw);
  return serveObject(c.env, f.storage_key, c.req.raw, { filename: f.original_name, contentType: f.content_type, disposition: t.disposition });
});

/** Callback for the external malware scanner (authenticated with a shared secret). */
signedFileRoutes.post('/scan-result', async (c) => {
  const secret = (c.env as Env & { MALWARE_SCAN_SECRET?: string }).MALWARE_SCAN_SECRET;
  if (!secret || c.req.header('Authorization') !== `Bearer ${secret}`) throw new HttpError(401, 'Unauthorized');
  const { fileId, result } = await body(c, z.object({ fileId: z.string().max(64), result: z.enum(['clean', 'infected', 'error']) }));
  await c.env.DB.prepare(`UPDATE files SET scan_status = ?, status = CASE WHEN ? = 'infected' THEN 'quarantined' ELSE status END WHERE id = ?`)
    .bind(result, result, fileId)
    .run();
  return c.json({ ok: true });
});
