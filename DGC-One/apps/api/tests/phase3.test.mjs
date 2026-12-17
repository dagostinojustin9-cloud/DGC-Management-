import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { login, BASE } from './helpers.mjs';

const P = 'prj_demo_medical';
const PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const rnd = () => Math.random().toString(36).slice(2, 7).toUpperCase();

async function uploadDrawing(c) {
  const qs = new URLSearchParams({ purpose: 'drawing', projectId: P, name: 'test-set.pdf' });
  const r = await c.req('PUT', `/api/files/upload?${qs}`, PDF, { 'Content-Type': 'application/octet-stream' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.file.id;
}

const createdSheets = new Set();
after(async () => {
  // Leave the demo project as it was: remove sheets these tests created.
  const pm = await login('pm@demo.dgc.local');
  for (const id of createdSheets) await pm.del(`/api/drawings/sheets/${id}`);
});

async function publish(c, numbers, extra = {}) {
  const fileId = await uploadDrawing(c);
  const r = await c.post(`/api/drawings/projects/${P}/publish`, {
    fileId,
    revision: extra.revision ?? '0',
    makeCurrent: extra.makeCurrent ?? false,
    pages: numbers.map((n, i) => ({ pageIndex: i, number: n, title: `Test sheet ${n}`, width: 2592, height: 1728 })),
  });
  for (const x of r.data?.created ?? []) createdSheets.add(x.sheetId);
  return r;
}

const rect = (x = 100, y = 100) => ({ type: 'rect', geometry: { points: [[x, y], [x + 200, y + 120]] }, style: { color: '#c0392b', width: 2 } });

test('drawing index and sheet access follow project membership and permissions', async () => {
  const pm = await login('pm@demo.dgc.local');
  const idx = await pm.get(`/api/drawings/projects/${P}`);
  assert.equal(idx.status, 200);
  assert.ok(idx.data.sheets.some((s) => s.number === 'A-101'));
  assert.equal(idx.data.permissions.approveRevisions, true);
  // A subcontractor not on the warehouse project cannot even learn it exists.
  const sub = await login('sub@demo.dgc.local');
  const other = await sub.get('/api/drawings/projects/prj_demo_warehouse');
  assert.equal(other.status, 404);
});

test('pending revisions are hidden from view-only users until approved', async () => {
  const pm = await login('pm@demo.dgc.local');
  const num = `T-${rnd()}`;
  const pub = await publish(pm, [num]);
  assert.equal(pub.status, 201, JSON.stringify(pub.data));
  assert.equal(pub.data.status, 'pending');
  const { sheetId, revisionId } = pub.data.created[0];

  const sub = await login('sub@demo.dgc.local');
  const subIdx = await sub.get(`/api/drawings/projects/${P}`);
  assert.equal(subIdx.data.permissions.upload, false);
  assert.ok(!subIdx.data.sheets.some((s) => s.id === sheetId), 'pending-only sheet must not be listed');
  assert.equal((await sub.get(`/api/drawings/sheets/${sheetId}`)).status, 404);
  assert.equal((await sub.get(`/api/drawings/revisions/${revisionId}/markups`)).status, 404);

  // Rejection needs a reason; approval makes it visible.
  assert.equal((await pm.post(`/api/drawings/revisions/${revisionId}/decision`, { decision: 'reject' })).status, 400);
  assert.equal((await sub.post(`/api/drawings/revisions/${revisionId}/decision`, { decision: 'approve' })).status, 404);
  const ok = await pm.post(`/api/drawings/revisions/${revisionId}/decision`, { decision: 'approve' });
  assert.equal(ok.status, 200);
  assert.equal((await pm.post(`/api/drawings/revisions/${revisionId}/decision`, { decision: 'approve' })).status, 409);
  assert.equal((await sub.get(`/api/drawings/sheets/${sheetId}`)).status, 200);
});

test('only users with drawings.upload can publish; duplicate sheet numbers rejected', async () => {
  const sub = await login('sub@demo.dgc.local');
  const qs = new URLSearchParams({ purpose: 'drawing', projectId: P, name: 'x.pdf' });
  const up = await sub.req('PUT', `/api/files/upload?${qs}`, PDF, { 'Content-Type': 'application/octet-stream' });
  assert.equal(up.status, 403);
  const pm = await login('pm@demo.dgc.local');
  const dup = await publish(pm, ['D-1', 'd-1']);
  assert.equal(dup.status, 400);
});

test('markups persist across sessions/devices with exact geometry', async () => {
  const pm = await login('pm@demo.dgc.local');
  const created = await pm.post('/api/drawings/revisions/rev_demo_s101_0/markups', { ...rect(321.5, 222.25), text: null });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.item.id;
  // A completely separate session (another device) sees the same markup.
  const pm2 = await login('pm@demo.dgc.local');
  const list = await pm2.get('/api/drawings/revisions/rev_demo_s101_0/markups');
  const m = list.data.items.find((x) => x.id === id);
  assert.ok(m);
  assert.deepEqual(m.geometry.points, [[321.5, 222.25], [521.5, 342.25]]);
  assert.equal(m.style.color, '#c0392b');
  // Another project member sees shared markups too.
  const sup = await login('super@demo.dgc.local');
  assert.ok((await sup.get('/api/drawings/revisions/rev_demo_s101_0/markups')).data.items.some((x) => x.id === id));
  await pm.del(`/api/drawings/markups/${id}`);
});

test('private markups are only visible to their author', async () => {
  const pm = await login('pm@demo.dgc.local');
  const sup = await login('super@demo.dgc.local');
  const r = await pm.post('/api/drawings/revisions/rev_demo_s101_0/markups', { ...rect(), visibility: 'private' });
  assert.equal(r.status, 201);
  const id = r.data.item.id;
  assert.ok((await pm.get('/api/drawings/revisions/rev_demo_s101_0/markups')).data.items.some((x) => x.id === id));
  assert.ok(!(await sup.get('/api/drawings/revisions/rev_demo_s101_0/markups')).data.items.some((x) => x.id === id));
  assert.equal((await sup.patch(`/api/drawings/markups/${id}`, { version: 1, text: 'x' })).status, 404);
  assert.equal((await sup.get(`/api/drawings/markups/${id}/comments`)).status, 404);
  // Issues can never be private.
  const issue = await pm.post('/api/drawings/revisions/rev_demo_s101_0/markups', { type: 'issue', geometry: { points: [[50, 50]] }, text: 'x', visibility: 'private' });
  assert.equal(issue.status, 400);
  await pm.del(`/api/drawings/markups/${id}`);
});

test('concurrent edits: stale version gets 409 instead of overwriting', async () => {
  const pm = await login('pm@demo.dgc.local');
  const r = await pm.post('/api/drawings/revisions/rev_demo_s101_0/markups', rect());
  const id = r.data.item.id;
  const a = await pm.patch(`/api/drawings/markups/${id}`, { version: 1, geometry: { points: [[10, 10], [20, 20]] } });
  assert.equal(a.status, 200);
  assert.equal(a.data.item.version, 2);
  const b = await pm.patch(`/api/drawings/markups/${id}`, { version: 1, geometry: { points: [[30, 30], [40, 40]] } });
  assert.equal(b.status, 409);
  const now = (await pm.get('/api/drawings/revisions/rev_demo_s101_0/markups')).data.items.find((x) => x.id === id);
  assert.deepEqual(now.geometry.points, [[10, 10], [20, 20]]);
  await pm.del(`/api/drawings/markups/${id}`);
});

test('authors and markup approvers edit; others may not; approved markups lock', async () => {
  const pm = await login('pm@demo.dgc.local');
  const sub = await login('sub@demo.dgc.local');
  const subIdx = await sub.get(`/api/drawings/projects/${P}`);
  const r = await pm.post('/api/drawings/revisions/rev_demo_s101_0/markups', rect());
  const id = r.data.item.id;
  if (subIdx.data.permissions.markup) {
    assert.equal((await sub.patch(`/api/drawings/markups/${id}`, { version: 1, text: 'hijack' })).status, 403);
    assert.equal((await sub.del(`/api/drawings/markups/${id}`)).status, 403);
    // but may comment
    assert.equal((await sub.post(`/api/drawings/markups/${id}/comments`, { body: 'Noted.' })).status, 201);
  } else {
    assert.equal((await sub.patch(`/api/drawings/markups/${id}`, { version: 1, text: 'hijack' })).status, 403);
  }
  assert.equal((await sub.post(`/api/drawings/markups/${id}/approve`, { approved: true })).status, 403);
  assert.equal((await pm.post(`/api/drawings/markups/${id}/approve`, { approved: true })).status, 200);
  const comments = await pm.get(`/api/drawings/markups/${id}/comments`);
  assert.equal(comments.status, 200);
  await pm.del(`/api/drawings/markups/${id}`);

  // A foreman's own markup becomes read-only to the foreman once approved as official.
  const fm = await login('foreman@demo.dgc.local');
  const own = await fm.post('/api/drawings/revisions/rev_demo_s101_0/markups', rect(600, 600));
  assert.equal(own.status, 201, JSON.stringify(own.data));
  const oid = own.data.item.id;
  assert.equal((await fm.patch(`/api/drawings/markups/${oid}`, { version: 1, style: { color: '#1f5fbf' } })).status, 200);
  assert.equal((await pm.post(`/api/drawings/markups/${oid}/approve`, { approved: true })).status, 200);
  const locked = await fm.patch(`/api/drawings/markups/${oid}`, { version: 3, style: { color: '#c0392b' } });
  assert.equal(locked.status, 403);
  assert.equal((await fm.del(`/api/drawings/markups/${oid}`)).status, 403);
  assert.equal((await pm.del(`/api/drawings/markups/${oid}`)).status, 200);
});

test('markup input validation: bounds, style, type', async () => {
  const pm = await login('pm@demo.dgc.local');
  const url = '/api/drawings/revisions/rev_demo_s101_0/markups';
  assert.equal((await pm.post(url, { type: 'rect', geometry: { points: [[0, 0], [99999, 99999]] } })).status, 400);
  assert.equal((await pm.post(url, { ...rect(), style: { color: 'red;background:url(x)' } })).status, 400);
  assert.equal((await pm.post(url, { ...rect(), style: { onload: 'x' } })).status, 400);
  assert.equal((await pm.post(url, { ...rect(), type: 'script' })).status, 400);
  assert.equal((await pm.post(url, { ...rect(), assigneeId: 'usr_demo_sub_nonexistent' })).status, 400);
});

test('approving a new revision carries open markups forward', async () => {
  const pm = await login('pm@demo.dgc.local');
  const num = `C-${rnd()}`;
  const v0 = await publish(pm, [num], { makeCurrent: true });
  assert.equal(v0.data.status, 'current');
  const rev0 = v0.data.created[0].revisionId;
  const issue = await pm.post(`/api/drawings/revisions/${rev0}/markups`, { type: 'issue', geometry: { points: [[400, 300]] }, text: 'Carry me' });
  const closed = await pm.post(`/api/drawings/revisions/${rev0}/markups`, { type: 'issue', geometry: { points: [[500, 300]] }, text: 'Resolved one' });
  await pm.patch(`/api/drawings/markups/${closed.data.item.id}`, { version: 1, status: 'resolved' });
  const v1 = await publish(pm, [num], { revision: '1' });
  assert.equal(v1.data.created[0].sheetId, v0.data.created[0].sheetId, 'same sheet number = new revision of the same sheet');
  const rev1 = v1.data.created[0].revisionId;
  const dec = await pm.post(`/api/drawings/revisions/${rev1}/decision`, { decision: 'approve', carryForward: true });
  assert.equal(dec.status, 200);
  assert.equal(dec.data.carried, 1);
  const list = await pm.get(`/api/drawings/revisions/${rev1}/markups`);
  const carried = list.data.items.find((m) => m.carried_from === issue.data.item.id);
  assert.ok(carried);
  assert.deepEqual(carried.geometry.points, [[400, 300]]);
  const sheet = await pm.get(`/api/drawings/sheets/${v0.data.created[0].sheetId}`);
  assert.equal(sheet.data.sheet.current_revision_id, rev1);
  assert.equal(sheet.data.revisions.find((r) => r.id === rev0).status, 'superseded');
  // Project issue list only shows issues on current revisions
  const issues = await pm.get(`/api/drawings/projects/${P}/issues`);
  assert.ok(issues.data.items.some((i) => i.id === carried.id));
  assert.ok(!issues.data.items.some((i) => i.id === issue.data.item.id));
});

test('scale calibration is saved per revision', async () => {
  const pm = await login('pm@demo.dgc.local');
  const r = await pm.put('/api/drawings/revisions/rev_demo_s101_0/scale', { unitsPerPoint: 1 / 9, unit: 'ft', label: '1/8" = 1\'-0"' });
  assert.equal(r.status, 200);
  const s = await pm.get('/api/drawings/sheets/sht_demo_s101');
  const rev = s.data.revisions.find((x) => x.id === 'rev_demo_s101_0');
  assert.ok(Math.abs(rev.scale_units_per_point - 1 / 9) < 1e-9);
});

function wsHandshake(path, headers) {
  return new Promise((resolve) => {
    const u = new URL(BASE + path);
    const req = http.request({
      host: u.hostname,
      port: u.port,
      path: u.pathname,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers },
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.end();
  });
}

test('collaboration WebSocket requires auth, same origin and sheet access', async () => {
  const pm = await login('pm@demo.dgc.local');
  const cookie = pm.cookieHeader();
  assert.equal(await wsHandshake('/api/collab/sheet:sht_demo_a101', { Origin: BASE }), 401);
  assert.equal(await wsHandshake('/api/collab/sheet:sht_demo_a101', { Origin: 'https://evil.example', Cookie: cookie }), 403);
  assert.equal(await wsHandshake('/api/collab/sheet:sht_missing', { Origin: BASE, Cookie: cookie }), 404);
  assert.equal(await wsHandshake('/api/collab/bogus:x', { Origin: BASE, Cookie: cookie }), 404);
  assert.equal(await wsHandshake('/api/collab/sheet:sht_demo_a101', { Origin: BASE, Cookie: cookie }), 101);
});
