/**
 * File uploads.
 *
 * Small files go up in one request (with progress via XHR). Files over 20 MB use
 * resumable multipart upload: each 10 MB part is retried on failure, and the
 * upload id is remembered in localStorage so a page reload or dropped
 * connection resumes from the last part the server confirmed.
 */
import { ApiError, api } from './api';

export type Purpose = 'document' | 'drawing' | 'media' | 'drone' | 'avatar' | 'cover' | 'attachment' | 'certification' | 'ticket';

export interface UploadedFile {
  id: string;
  name: string;
  contentType: string;
  extension: string;
  size: number;
  status: string;
}

export interface UploadOptions {
  purpose: Purpose;
  projectId?: string | null;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

const MULTIPART_THRESHOLD = 20 * 1024 * 1024;
const PARALLEL = 3;

function clientHeader() {
  return (window as unknown as { dgcDesktop?: unknown }).dgcDesktop ? 'desktop' : 'web';
}

function xhrPut(url: string, body: Blob, onProgress?: (loaded: number) => void, signal?: AbortSignal): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-DGC-Client', clientHeader());
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => onProgress?.(e.loaded);
    xhr.onload = () => {
      let json: unknown = null;
      try {
        json = JSON.parse(xhr.responseText);
      } catch {
        /* not json */
      }
      resolve({ status: xhr.status, json });
    };
    xhr.onerror = () => reject(new ApiError(0, 'Network error during upload.', 'network'));
    xhr.onabort = () => reject(new ApiError(0, 'Upload cancelled.', 'aborted'));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(body);
  });
}

function fail(status: number, json: unknown): never {
  const j = json as { error?: string; code?: string } | null;
  throw new ApiError(status, j?.error ?? `Upload failed (${status})`, j?.code);
}

const resumeKey = (f: File, o: UploadOptions) => `dgc-upload:${o.purpose}:${o.projectId ?? ''}:${f.name}:${f.size}:${f.lastModified}`;

async function multipart(file: File, o: UploadOptions): Promise<UploadedFile> {
  const key = resumeKey(file, o);
  let fileId: string | null = null;
  let partSize = 0;
  let done = new Set<number>();
  const saved = localStorage.getItem(key);
  if (saved) {
    try {
      const st = await api<{ fileId: string; partSize: number; parts: { part_number: number }[] }>(`/api/files/multipart/${saved}`);
      fileId = st.fileId;
      partSize = st.partSize;
      done = new Set(st.parts.map((p) => p.part_number));
    } catch {
      localStorage.removeItem(key);
    }
  }
  if (!fileId) {
    const r = await api<{ fileId: string; partSize: number }>('/api/files/multipart', {
      method: 'POST',
      json: { purpose: o.purpose, projectId: o.projectId ?? null, name: file.name, size: file.size },
    });
    fileId = r.fileId;
    partSize = r.partSize;
    localStorage.setItem(key, fileId);
  }
  const total = Math.ceil(file.size / partSize);
  const loaded = new Map<number, number>();
  for (const n of done) loaded.set(n, Math.min(partSize, file.size - (n - 1) * partSize));
  const report = () => o.onProgress?.([...loaded.values()].reduce((a, b) => a + b, 0) / file.size);
  report();

  const queue = Array.from({ length: total }, (_, i) => i + 1).filter((n) => !done.has(n));
  async function worker() {
    while (queue.length) {
      const n = queue.shift()!;
      const blob = file.slice((n - 1) * partSize, Math.min(file.size, n * partSize));
      for (let attempt = 1; ; attempt++) {
        try {
          const r = await xhrPut(`/api/files/multipart/${fileId}/${n}`, blob, (l) => (loaded.set(n, l), report()), o.signal);
          if (r.status >= 200 && r.status < 300) break;
          if (r.status < 500 || attempt >= 4) fail(r.status, r.json);
        } catch (e) {
          if ((e as ApiError).code === 'aborted' || attempt >= 4) throw e;
        }
        await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt));
      }
      loaded.set(n, blob.size);
      report();
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length || 1) }, worker));
  const r = await api<{ file: UploadedFile }>(`/api/files/multipart/${fileId}/complete`, { method: 'POST', json: {} });
  localStorage.removeItem(key);
  return r.file;
}

export async function uploadFile(file: File, o: UploadOptions): Promise<UploadedFile> {
  if (file.size > MULTIPART_THRESHOLD) return multipart(file, o);
  const qs = new URLSearchParams({ purpose: o.purpose, name: file.name });
  if (o.projectId) qs.set('projectId', o.projectId);
  const r = await xhrPut(`/api/files/upload?${qs}`, file, (l) => o.onProgress?.(l / file.size), o.signal);
  if (r.status !== 201) fail(r.status, r.json);
  o.onProgress?.(1);
  return (r.json as { file: UploadedFile }).file;
}

/** Create a JPEG thumbnail (and optional larger preview) in the browser and attach it to an uploaded image. */
export async function attachImagePreviews(fileId: string, source: File, sizes: { thumb: number; preview?: number } = { thumb: 400, preview: 1600 }) {
  if (!/^image\/(jpeg|png|webp)$/.test(source.type)) return;
  const bmp = await createImageBitmap(source).catch(() => null);
  if (!bmp) return;
  async function make(max: number) {
    const scale = Math.min(1, max / Math.max(bmp!.width, bmp!.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp!.width * scale);
    c.height = Math.round(bmp!.height * scale);
    c.getContext('2d')!.drawImage(bmp!, 0, 0, c.width, c.height);
    return new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/jpeg', 0.82));
  }
  const put = async (kind: 'thumb' | 'preview', blob: Blob) => {
    await fetch(`/api/files/${fileId}/derived/${kind}`, { method: 'PUT', body: blob, headers: { 'X-DGC-Client': clientHeader(), 'Content-Type': 'image/jpeg' }, credentials: 'same-origin' });
  };
  await put('thumb', await make(sizes.thumb));
  if (sizes.preview) await put('preview', await make(sizes.preview));
}

export const fileUrl = (id: string, download = false) => `/api/files/${id}/content${download ? '?download=1' : ''}`;
