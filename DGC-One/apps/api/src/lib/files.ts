import type { Permission } from '@dgc/shared';
import type { AuthUser, Env } from '../env';
import { has, projectAccess } from './authz';
import { b64url } from './crypto';
import { HttpError } from './util';

export type FilePurpose =
  | 'document'
  | 'drawing'
  | 'media'
  | 'drone'
  | 'avatar'
  | 'cover'
  | 'attachment'
  | 'certification'
  | 'ticket';

export const PURPOSES: FilePurpose[] = ['document', 'drawing', 'media', 'drone', 'avatar', 'cover', 'attachment', 'certification', 'ticket'];

/** Allowed file extensions per upload purpose. Anything else is rejected. */
export const ALLOWED_EXT: Record<FilePurpose, string[]> = {
  document: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'rtf', 'jpg', 'jpeg', 'png', 'tif', 'tiff', 'dwg', 'dxf', 'zip', 'msg', 'eml'],
  drawing: ['pdf', 'jpg', 'jpeg', 'png'], // images are generated sheet thumbnails
  media: ['jpg', 'jpeg', 'png', 'webp', 'heic', 'mp4', 'mov', 'm4v'],
  drone: ['glb', 'gltf', 'bin', 'obj', 'mtl', 'zip', 'las', 'laz', 'tif', 'tiff', 'jpg', 'jpeg', 'png', 'json', 'b3dm', 'pnts', 'ply', 'txt', 'csv'],
  avatar: ['jpg', 'jpeg', 'png', 'webp'],
  cover: ['jpg', 'jpeg', 'png', 'webp'],
  attachment: ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'heic', 'mp4', 'mov', 'txt', 'docx', 'xlsx'],
  certification: ['pdf', 'jpg', 'jpeg', 'png', 'heic'],
  ticket: ['png', 'jpg', 'jpeg', 'webp', 'pdf', 'txt', 'log'],
};

/** Max size per purpose (bytes). Large 3D/point-cloud data uses multipart upload. */
export const MAX_SIZE: Record<FilePurpose, number> = {
  document: 500 * 2 ** 20,
  drawing: 500 * 2 ** 20,
  media: 2 * 2 ** 30,
  drone: 50 * 2 ** 30,
  avatar: 10 * 2 ** 20,
  cover: 25 * 2 ** 20,
  attachment: 500 * 2 ** 20,
  certification: 50 * 2 ** 20,
  ticket: 50 * 2 ** 20,
};

export const CONTENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  bin: 'application/octet-stream',
  obj: 'text/plain',
  mtl: 'text/plain',
  json: 'application/json',
  las: 'application/vnd.las',
  laz: 'application/vnd.laszip',
  b3dm: 'application/octet-stream',
  pnts: 'application/octet-stream',
  ply: 'application/octet-stream',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  log: 'text/plain',
  csv: 'text/csv',
  rtf: 'application/rtf',
  dwg: 'application/acad',
  dxf: 'application/dxf',
  msg: 'application/vnd.ms-outlook',
  eml: 'message/rfc822',
};

export function extOf(name: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name);
  return m ? m[1].toLowerCase() : '';
}

export function safeName(name: string): string {
  // Keep a readable original name for display/downloads; strip paths and control characters.
  const base = name.split(/[\\/]/).pop() ?? 'file';
  return base.replace(/[\u0000-\u001f\u007f"<>|]/g, '_').slice(0, 200) || 'file';
}

const startsWith = (b: Uint8Array, sig: number[], offset = 0) => sig.every((v, i) => b[offset + i] === v);
const ascii = (b: Uint8Array, s: string, offset = 0) => startsWith(b, [...s].map((c) => c.charCodeAt(0)), offset);
const looksText = (b: Uint8Array) => !b.subarray(0, 512).includes(0);

/**
 * Verify that the file content matches its extension using magic bytes, so a
 * renamed executable or HTML file cannot be stored as a "PDF".
 */
export function contentMatches(ext: string, b: Uint8Array): boolean {
  switch (ext) {
    case 'pdf':
      return ascii(b, '%PDF-') || (b.length > 1024 && new TextDecoder().decode(b.subarray(0, 1024)).includes('%PDF-'));
    case 'png':
      return startsWith(b, [0x89, 0x50, 0x4e, 0x47]);
    case 'jpg':
    case 'jpeg':
      return startsWith(b, [0xff, 0xd8, 0xff]);
    case 'webp':
      return ascii(b, 'RIFF') && ascii(b, 'WEBP', 8);
    case 'heic':
    case 'mp4':
    case 'm4v':
    case 'mov':
      return ascii(b, 'ftyp', 4) || ascii(b, 'moov', 4) || ascii(b, 'wide', 4) || ascii(b, 'mdat', 4) || ascii(b, 'free', 4);
    case 'tif':
    case 'tiff':
      return startsWith(b, [0x49, 0x49, 0x2a, 0x00]) || startsWith(b, [0x4d, 0x4d, 0x00, 0x2a]) || startsWith(b, [0x49, 0x49, 0x2b, 0x00]) || startsWith(b, [0x4d, 0x4d, 0x00, 0x2b]);
    case 'glb':
      return ascii(b, 'glTF');
    case 'las':
    case 'laz':
      return ascii(b, 'LASF');
    case 'b3dm':
      return ascii(b, 'b3dm');
    case 'pnts':
      return ascii(b, 'pnts');
    case 'ply':
      return ascii(b, 'ply');
    case 'zip':
    case 'docx':
    case 'xlsx':
    case 'pptx':
      return startsWith(b, [0x50, 0x4b, 0x03, 0x04]) || startsWith(b, [0x50, 0x4b, 0x05, 0x06]);
    case 'doc':
    case 'xls':
    case 'ppt':
    case 'msg':
      return startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    case 'dwg':
      return ascii(b, 'AC10');
    case 'rtf':
      return ascii(b, '{\\rtf');
    case 'bin':
      return true; // glTF external buffers have no signature; only accepted for drone datasets.
    case 'gltf':
    case 'json': {
      if (!looksText(b)) return false;
      const t = new TextDecoder().decode(b.subarray(0, 64)).trimStart();
      return t.startsWith('{') || t.startsWith('[');
    }
    case 'obj':
    case 'mtl':
    case 'txt':
    case 'log':
    case 'csv':
    case 'dxf':
    case 'eml': {
      if (!looksText(b)) return false;
      const t = new TextDecoder().decode(b.subarray(0, 256)).trimStart().toLowerCase();
      // Refuse markup that browsers might render as a page.
      return !t.startsWith('<!doctype') && !t.startsWith('<html') && !t.startsWith('<script') && !t.startsWith('<svg');
    }
    default:
      return false;
  }
}

export interface FileRow {
  id: string;
  storage_key: string;
  project_id: string | null;
  purpose: FilePurpose;
  original_name: string;
  content_type: string;
  extension: string;
  size_bytes: number;
  status: string;
  scan_status: string;
  uploaded_by: string | null;
  preview_key: string | null;
  thumb_key: string | null;
  multipart_upload_id: string | null;
  part_size: number | null;
  created_at: string;
}

export function storageKey(purpose: FilePurpose, projectId: string | null, id: string, ext: string) {
  return `${purpose}/${projectId ?? 'company'}/${id}${ext ? `.${ext}` : ''}`;
}

const PURPOSE_VIEW_PERM: Partial<Record<FilePurpose, Permission>> = {
  document: 'documents.view',
  drawing: 'drawings.view',
  media: 'media.view',
  drone: 'drone.view',
};

/**
 * Extra per-purpose checks contributed by modules (e.g. document visibility,
 * certification privacy). Return true to allow, false to deny, undefined to
 * fall through to the default project/permission rule.
 */
type Checker = (env: Env, user: AuthUser, f: FileRow) => Promise<boolean | undefined>;
const checkers: Partial<Record<FilePurpose, Checker[]>> = {};
/** Several modules may register checkers for one purpose; the first definite answer wins. */
export function registerFileChecker(p: FilePurpose, c: Checker) {
  (checkers[p] ??= []).push(c);
}

/** Authorize reading a file. Throws 404 so file existence is not leaked. */
export async function assertCanReadFile(env: Env, user: AuthUser, f: FileRow): Promise<void> {
  if (f.status === 'quarantined' || f.scan_status === 'infected') throw new HttpError(403, 'This file was blocked by malware scanning.', 'quarantined');
  if (f.uploaded_by === user.id) return;
  if (f.status !== 'ready') throw new HttpError(404, 'File not found.', 'not_found');
  for (const extra of checkers[f.purpose] ?? []) {
    const r = await extra(env, user, f);
    if (r === true) return;
    if (r === false) throw new HttpError(404, 'File not found.', 'not_found');
  }
  if (f.purpose === 'avatar') return;
  if (f.project_id) {
    const access = await projectAccess(env.DB, user, f.project_id);
    const perm = PURPOSE_VIEW_PERM[f.purpose];
    if (perm && !access.permissions.has(perm)) throw new HttpError(404, 'File not found.', 'not_found');
    return;
  }
  const perm = PURPOSE_VIEW_PERM[f.purpose];
  if (perm && has(user, perm) && !user.isSubcontractor) return;
  throw new HttpError(404, 'File not found.', 'not_found');
}

// ---------------------------------------------------------------- Signed URLs

async function hmacKey(env: Env): Promise<CryptoKey> {
  const secret = env.ENCRYPTION_KEY;
  if (!secret) throw new HttpError(500, 'Server encryption key is not configured.');
  return crypto.subtle.importKey('raw', new TextEncoder().encode(`file-url:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

/** Create a short-lived URL (default 5 minutes) that lets the holder download one file. */
export async function signFileUrl(env: Env, fileId: string, userId: string, ttlSeconds = 300, disposition: 'inline' | 'attachment' = 'attachment') {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${fileId}.${userId}.${exp}.${disposition[0]}`;
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), new TextEncoder().encode(payload)));
  return { url: `/api/files/s/${payload}.${b64url(sig)}`, expiresAt: new Date(exp * 1000).toISOString() };
}

export async function verifyFileToken(env: Env, token: string): Promise<{ fileId: string; userId: string; disposition: 'inline' | 'attachment' } | null> {
  const parts = token.split('.');
  if (parts.length !== 5) return null;
  const [fileId, userId, expStr, disp, sigB64] = parts;
  const exp = parseInt(expStr, 10);
  if (!Number.isFinite(exp) || exp < Date.now() / 1000) return null;
  // HMAC-SHA256 is 32 bytes = 43 base64url characters. Only the canonical encoding is accepted
  // (the last character carries 4 bits, so non-canonical variants would otherwise decode equally).
  if (!/^[A-Za-z0-9_-]{43}$/.test(sigB64)) return null;
  let sig: Uint8Array;
  try {
    sig = Uint8Array.from(atob(sigB64.replace(/-/g, '+').replace(/_/g, '/') + '='), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  if (b64url(sig) !== sigB64) return null;
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(env), sig, new TextEncoder().encode(`${fileId}.${userId}.${expStr}.${disp}`));
  return ok ? { fileId, userId, disposition: disp === 'i' ? 'inline' : 'attachment' } : null;
}

/** Stream an R2 object with Range support (needed by PDF.js and large 3D/point-cloud loaders). */
export async function serveObject(
  env: Env,
  key: string,
  req: Request,
  opts: { filename: string; contentType: string; disposition: 'inline' | 'attachment'; cacheSeconds?: number },
): Promise<Response> {
  const rangeHeader = req.headers.get('Range');
  let range: R2Range | undefined;
  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (m) {
      if (m[1] === '' && m[2] !== '') range = { suffix: parseInt(m[2], 10) };
      else if (m[1] !== '') range = m[2] === '' ? { offset: parseInt(m[1], 10) } : { offset: parseInt(m[1], 10), length: parseInt(m[2], 10) - parseInt(m[1], 10) + 1 };
    }
  }
  const obj = await env.FILES.get(key, range ? { range } : undefined);
  if (!obj) throw new HttpError(404, 'File content not found.', 'not_found');
  const headers = new Headers();
  headers.set('Content-Type', opts.contentType);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('X-Content-Type-Options', 'nosniff');
  // Never let an uploaded file run as a page on our origin.
  // (PDFs are exempt so the browser's built-in viewer can display them.)
  if (opts.contentType !== 'application/pdf') {
    headers.set('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'");
  } else {
    headers.set('Content-Security-Policy', "frame-ancestors 'self'");
  }
  headers.set('X-Frame-Options', 'SAMEORIGIN');
  headers.set('Cache-Control', `private, max-age=${opts.cacheSeconds ?? 300}`);
  headers.set('ETag', obj.httpEtag);
  const encoded = encodeURIComponent(opts.filename);
  headers.set('Content-Disposition', `${opts.disposition}; filename="${opts.filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encoded}`);
  if (range && 'range' in obj && obj.range) {
    const r = obj.range as { offset?: number; length?: number; suffix?: number };
    const size = obj.size;
    const start = r.suffix !== undefined ? size - r.suffix : r.offset ?? 0;
    const len = r.suffix !== undefined ? r.suffix : r.length ?? size - start;
    headers.set('Content-Range', `bytes ${start}-${start + len - 1}/${size}`);
    headers.set('Content-Length', String(len));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set('Content-Length', String(obj.size));
  return new Response(obj.body, { status: 200, headers });
}
