/**
 * API client. All requests go to the same origin (/api), carry the session cookie,
 * and send X-DGC-Client (required by the server's CSRF check).
 */
export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

const clientKind = (): string => ((window as unknown as { dgcDesktop?: unknown }).dgcDesktop ? 'desktop' : 'web');

type Listener = (e: ApiError) => void;
const authListeners = new Set<Listener>();
export function onAuthError(l: Listener) {
  authListeners.add(l);
  return () => {
    authListeners.delete(l);
  };
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-DGC-Client', clientKind());
  let bodyInit = init.body;
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    bodyInit = JSON.stringify(init.json);
  }
  let res: Response;
  try {
    res = await fetch(path, { ...init, body: bodyInit, headers, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'Cannot reach the DGC One server. Check your internet connection.', 'network');
  }
  const ct = res.headers.get('content-type') ?? '';
  const data = ct.includes('application/json') ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    const err = new ApiError(res.status, (data && data.error) || `Request failed (${res.status})`, data?.code);
    if (res.status === 401 || (res.status === 403 && err.code === 'mfa_enrollment_required')) authListeners.forEach((l) => l(err));
    throw err;
  }
  return (data ?? (undefined as unknown)) as T;
}

export const get = <T,>(p: string) => api<T>(p);
export const post = <T,>(p: string, json?: unknown) => api<T>(p, { method: 'POST', json: json ?? {} });
export const patch = <T,>(p: string, json: unknown) => api<T>(p, { method: 'PATCH', json });
export const put = <T,>(p: string, json: unknown) => api<T>(p, { method: 'PUT', json });
export const del = <T,>(p: string) => api<T>(p, { method: 'DELETE' });
