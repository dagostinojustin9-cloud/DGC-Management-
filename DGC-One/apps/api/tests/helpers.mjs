// Test helpers: a tiny cookie-aware client for the local API (wrangler dev on :8787).
export const BASE = process.env.API_BASE ?? 'http://localhost:8787';
export const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'DemoPass!2026';

export class Client {
  constructor() { this.cookies = new Map(); }
  cookieHeader() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(method, path, body, extraHeaders = {}) {
    const headers = { 'X-DGC-Client': 'test', Origin: BASE, ...extraHeaders };
    if (this.cookies.size) headers.Cookie = this.cookieHeader();
    if (body !== undefined && !(body instanceof Uint8Array) && !(body instanceof ArrayBuffer)) headers['Content-Type'] = 'application/json';
    const res = await fetch(BASE + path, {
      method, headers, redirect: 'manual',
      body: body === undefined ? undefined : body instanceof Uint8Array || body instanceof ArrayBuffer ? body : JSON.stringify(body),
    });
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const [pair] = sc.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i), v = pair.slice(i + 1);
      if (!v || /Max-Age=0/i.test(sc) || /expires=Thu, 01 Jan 1970/i.test(sc)) this.cookies.delete(k); else this.cookies.set(k, v);
    }
    const ct = res.headers.get('content-type') ?? '';
    const data = ct.includes('json') ? await res.json() : await res.arrayBuffer();
    return { status: res.status, data, headers: res.headers };
  }
  get(p, h) { return this.req('GET', p, undefined, h); }
  post(p, b, h) { return this.req('POST', p, b ?? {}, h); }
  patch(p, b) { return this.req('PATCH', p, b); }
  put(p, b) { return this.req('PUT', p, b); }
  del(p) { return this.req('DELETE', p); }
}

export async function login(email, password = DEMO_PASSWORD) {
  const c = new Client();
  const r = await c.post('/api/auth/login', { email, password });
  if (r.status !== 200) throw new Error(`login ${email} failed: ${r.status} ${JSON.stringify(r.data)}`);
  return c;
}
