import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { login, BASE } from './helpers.mjs';

const P = 'prj_demo_medical';
// Smallest buffer that passes the server's glTF magic-byte check.
const GLB = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);

const created = new Set();
after(async () => {
  const pm = await login('pm@demo.dgc.local');
  for (const id of created) await pm.del(`/api/drone/datasets/${id}`);
});

async function upload(c, name, bytes) {
  const qs = new URLSearchParams({ purpose: 'drone', projectId: P, name });
  const r = await c.req('PUT', `/api/files/upload?${qs}`, bytes, { 'Content-Type': 'application/octet-stream' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.file.id;
}

async function newDataset(c, name = 'Test flight') {
  const r = await c.post(`/api/drone/projects/${P}`, { name, capturedOn: '2026-06-01' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  created.add(r.data.id);
  return r.data.id;
}

const pin = (extra = {}) => ({ type: 'pin', geometry: { points: [[10, 2.5, 20]], normal: [0, 1, 0] }, camera: { position: [40, 30, 50], target: [10, 2.5, 20] }, title: 'Test pin', ...extra });

test('demo datasets are listed for project members; other projects stay hidden', async () => {
  const pm = await login('pm@demo.dgc.local');
  const r = await pm.get(`/api/drone/projects/${P}`);
  assert.equal(r.status, 200);
  const names = r.data.items.map((d) => d.id);
  assert.ok(names.includes('dds_demo_s1') && names.includes('dds_demo_s2'));
  assert.deepEqual(r.data.permissions, { upload: true, publish: true, annotate: true, measure: true });
  const d = await pm.get('/api/drone/datasets/dds_demo_s2');
  assert.equal(d.status, 200);
  assert.ok(d.data.assets.some((a) => a.kind === 'model' && a.extension === 'glb'));
  assert.ok(d.data.assets.some((a) => a.kind === 'orthophoto'));
  const sub = await login('sub@demo.dgc.local');
  assert.equal((await sub.get(`/api/drone/projects/${P}`)).status, 200);
  assert.equal((await sub.get('/api/drone/projects/prj_demo_warehouse')).status, 404);
});

test('unpublished datasets and their files are hidden from viewers until published', async () => {
  const op = await login('drone@demo.dgc.local');
  const id = await newDataset(op, 'Unpublished test flight');
  const fileId = await upload(op, 'test-model.glb', GLB);
  const add = await op.post(`/api/drone/datasets/${id}/assets`, { items: [{ fileId, kind: 'model', metadata: { up: 'y' } }] });
  assert.equal(add.status, 201, JSON.stringify(add.data));
  assert.equal(add.data.status, 'ready');

  const emp = await login('employee@demo.dgc.local');
  const list = await emp.get(`/api/drone/projects/${P}`);
  assert.ok(!list.data.items.some((d) => d.id === id));
  assert.equal((await emp.get(`/api/drone/datasets/${id}`)).status, 404);
  assert.notEqual((await emp.req('GET', `/api/files/${fileId}/content`)).status, 200);
  // Employees cannot create datasets or publish.
  assert.equal((await emp.post(`/api/drone/projects/${P}`, { name: 'x' })).status, 403);

  assert.equal((await op.post(`/api/drone/datasets/${id}/publish`, { published: true })).status, 200);
  assert.ok((await emp.get(`/api/drone/projects/${P}`)).data.items.some((d) => d.id === id));
  assert.equal((await emp.get(`/api/drone/datasets/${id}`)).status, 200);
  assert.equal((await emp.req('GET', `/api/files/${fileId}/content`)).status, 200);
});

test('raw photos alone mark a dataset as awaiting processing and it cannot be published', async () => {
  const op = await login('drone@demo.dgc.local');
  const id = await newDataset(op, 'Raw photo test flight');
  const fileId = await upload(op, 'DJI_0001.JPG', JPG);
  const add = await op.post(`/api/drone/datasets/${id}/assets`, { items: [{ fileId }] });
  assert.equal(add.status, 201, JSON.stringify(add.data));
  assert.equal(add.data.status, 'awaiting_processing');
  const pub = await op.post(`/api/drone/datasets/${id}/publish`, { published: true });
  assert.equal(pub.status, 409);
  // Someone else's upload cannot be attached.
  const pm = await login('pm@demo.dgc.local');
  assert.equal((await pm.post(`/api/drone/datasets/${id}/assets`, { items: [{ fileId }] })).status, 400);
});

test('3D annotations persist across sessions and respect visibility', async () => {
  const emp = await login('employee@demo.dgc.local');
  const shared = await emp.post('/api/drone/datasets/dds_demo_s2/annotations', pin({ title: 'Persist me' }));
  assert.equal(shared.status, 201, JSON.stringify(shared.data));
  const priv = await emp.post('/api/drone/datasets/dds_demo_s2/annotations', pin({ title: 'Private note', visibility: 'private' }));
  assert.equal(priv.status, 201);

  // New session (as if after a refresh or on another device).
  const emp2 = await login('employee@demo.dgc.local');
  const mine = await emp2.get('/api/drone/datasets/dds_demo_s2/annotations');
  const got = mine.data.items.find((a) => a.id === shared.data.item.id);
  assert.ok(got, 'shared annotation persisted');
  assert.deepEqual(got.geometry.points[0], [10, 2.5, 20]);
  assert.deepEqual(got.camera.target, [10, 2.5, 20]);
  assert.ok(mine.data.items.some((a) => a.id === priv.data.item.id));

  const pm = await login('pm@demo.dgc.local');
  const theirs = await pm.get('/api/drone/datasets/dds_demo_s2/annotations');
  assert.ok(theirs.data.items.some((a) => a.id === shared.data.item.id));
  assert.ok(!theirs.data.items.some((a) => a.id === priv.data.item.id), 'private notes stay private');
  assert.equal((await pm.get(`/api/drone/annotations/${priv.data.item.id}/comments`)).status, 404);

  for (const a of [shared, priv]) assert.equal((await emp.del(`/api/drone/annotations/${a.data.item.id}`)).status, 200);
});

test('annotation edit rights, concurrency and validation', async () => {
  const pm = await login('pm@demo.dgc.local');
  const emp = await login('employee@demo.dgc.local');
  const sub = await login('sub@demo.dgc.local');

  // View-only subcontractor cannot annotate.
  assert.equal((await sub.post('/api/drone/datasets/dds_demo_s2/annotations', pin())).status, 403);
  // Issues are always shared; geometry is validated.
  assert.equal((await pm.post('/api/drone/datasets/dds_demo_s2/annotations', pin({ type: 'issue', visibility: 'private' }))).status, 400);
  assert.equal((await pm.post('/api/drone/datasets/dds_demo_s2/annotations', pin({ geometry: { points: [[1, 2]] } }))).status, 400);
  assert.equal((await pm.post('/api/drone/datasets/dds_demo_s2/annotations', pin({ geometry: { points: [] } }))).status, 400);

  const issue = await pm.post('/api/drone/datasets/dds_demo_s2/annotations', pin({ type: 'issue', title: 'Test issue', assigneeId: 'usr_demo_emp' }));
  assert.equal(issue.status, 201, JSON.stringify(issue.data));
  const a = issue.data.item;

  // The assignee may resolve but not rewrite someone else's issue.
  assert.equal((await emp.patch(`/api/drone/annotations/${a.id}`, { title: 'Hijacked', version: a.version })).status, 403);
  const res = await emp.patch(`/api/drone/annotations/${a.id}`, { status: 'resolved', version: a.version });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.item.status, 'resolved');
  // Stale version → conflict.
  const stale = await pm.patch(`/api/drone/annotations/${a.id}`, { title: 'Late edit', version: a.version });
  assert.equal(stale.status, 409);
  const ok = await pm.patch(`/api/drone/annotations/${a.id}`, { title: 'Current edit', version: res.data.item.version });
  assert.equal(ok.status, 200);

  // Comments: anyone who can annotate; view-only cannot; others cannot delete yours.
  const c = await emp.post(`/api/drone/annotations/${a.id}/comments`, { body: 'Pump installed.' });
  assert.equal(c.status, 201);
  assert.equal((await sub.post(`/api/drone/annotations/${a.id}/comments`, { body: 'x' })).status, 403);
  const list = await sub.get(`/api/drone/annotations/${a.id}/comments`);
  assert.equal(list.status, 200);
  assert.ok(list.data.items.some((x) => x.body === 'Pump installed.'));
  const foreman = await login('foreman@demo.dgc.local');
  assert.equal((await foreman.del(`/api/drone/comments/${c.data.id}`)).status, 403);
  // The issue author was notified about the comment.
  const notes = await pm.get('/api/notifications');
  assert.ok(notes.data.items.some((n) => n.link?.includes(a.id)), 'notification links to the annotation');

  assert.equal((await emp.del(`/api/drone/annotations/${a.id}`)).status, 403);
  assert.equal((await pm.del(`/api/drone/annotations/${a.id}`)).status, 200);
});

test('dashboard lists the latest published drone maps', async () => {
  const pm = await login('pm@demo.dgc.local');
  const d = await pm.get('/api/dashboard');
  assert.ok(d.data.sections.includes('drone_uploads'));
  assert.ok(d.data.droneDatasets.some((x) => x.id === 'dds_demo_s2'));
  // Unpublished datasets never appear on the dashboard.
  assert.ok(d.data.droneDatasets.every((x) => x.name !== 'Raw photo test flight'));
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

test('drone collaboration room requires dataset access', async () => {
  const op = await login('drone@demo.dgc.local');
  const hidden = await newDataset(op, 'Room test flight');
  const emp = await login('employee@demo.dgc.local');
  const cookie = emp.cookieHeader();
  assert.equal(await wsHandshake('/api/collab/drone:dds_demo_s2', { Origin: BASE }), 401);
  assert.equal(await wsHandshake('/api/collab/drone:dds_demo_s2', { Origin: 'https://evil.example', Cookie: cookie }), 403);
  assert.equal(await wsHandshake(`/api/collab/drone:${hidden}`, { Origin: BASE, Cookie: cookie }), 404);
  assert.equal(await wsHandshake('/api/collab/drone:dds_demo_s2', { Origin: BASE, Cookie: cookie }), 101);
});
