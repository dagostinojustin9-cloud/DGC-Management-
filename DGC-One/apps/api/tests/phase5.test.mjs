import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { login } from './helpers.mjs';

const DS = 'dds_demo_s2';
const createdAnn = new Set();
const createdOverlays = new Set();
after(async () => {
  const pm = await login('pm@demo.dgc.local');
  for (const id of createdAnn) await pm.del(`/api/drone/annotations/${id}`);
  for (const id of createdOverlays) await pm.del(`/api/drone/overlays/${id}`);
});

async function measure(c, body) {
  const r = await c.post(`/api/drone/datasets/${DS}/annotations`, body);
  if (r.status === 201) createdAnn.add(r.data.item.id);
  return r;
}

test('distance, path, area and elevation results are computed by the server from the points', async () => {
  const emp = await login('employee@demo.dgc.local');
  // A 3-4-5 triangle with 12 m of rise: 3D length 13.
  const d = await measure(emp, { type: 'distance', geometry: { points: [[0, 0, 0], [3, 12, 4]] }, result: { length: 999 } });
  assert.equal(d.status, 201, JSON.stringify(d.data));
  assert.equal(d.data.item.result.length, 13, 'client-supplied result is ignored');
  assert.equal(d.data.item.result.horizontal, 5);
  assert.equal(d.data.item.result.rise, 12);

  const pl = await measure(emp, { type: 'polyline', geometry: { points: [[0, 0, 0], [10, 0, 0], [10, 0, 10]] } });
  assert.equal(pl.data.item.result.length, 20);
  assert.equal(pl.data.item.result.segments, 2);

  const a = await measure(emp, { type: 'area', geometry: { points: [[0, 1, 0], [20, 1, 0], [20, 1, 10], [0, 1, 10]] } });
  assert.equal(a.data.item.result.area, 200);
  assert.equal(a.data.item.result.perimeter, 60);

  const e = await measure(emp, { type: 'elevation', geometry: { points: [[5, 3.25, 5]] } });
  assert.equal(e.data.item.result.elevation, 3.25);

  // Moving a measurement recomputes its result.
  const moved = await emp.patch(`/api/drone/annotations/${d.data.item.id}`, { geometry: { points: [[0, 0, 0], [6, 0, 8]] }, version: d.data.item.version });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal(moved.data.item.result.length, 10);
  // A result cannot be edited on its own.
  const forged = await emp.patch(`/api/drone/annotations/${d.data.item.id}`, { result: { length: 1 }, version: moved.data.item.version });
  assert.equal(forged.status, 200);
  const list = await emp.get(`/api/drone/datasets/${DS}/annotations`);
  assert.equal(list.data.items.find((x) => x.id === d.data.item.id).result.length, 10);
});

test('measurement geometry and volume results are validated', async () => {
  const emp = await login('employee@demo.dgc.local');
  assert.equal((await measure(emp, { type: 'distance', geometry: { points: [[0, 0, 0]] } })).status, 400);
  assert.equal((await measure(emp, { type: 'distance', geometry: { points: [[0, 0, 0], [1, 1, 1], [2, 2, 2]] } })).status, 400);
  assert.equal((await measure(emp, { type: 'area', geometry: { points: [[0, 0, 0], [1, 0, 1]] } })).status, 400);
  assert.equal((await measure(emp, { type: 'pin', geometry: { points: [[0, 0, 0], [1, 0, 1]] } })).status, 400);
  const poly = [[0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10]];
  assert.equal((await measure(emp, { type: 'volume', geometry: { points: poly } })).status, 400, 'volume needs browser-computed figures');
  assert.equal((await measure(emp, { type: 'volume', geometry: { points: poly }, result: { cut: -5, fill: 1, baseElevation: 0, baseMode: 'average', cellSize: 0.5 } })).status, 400);
  const v = await measure(emp, { type: 'volume', geometry: { points: poly }, result: { cut: 2.5, fill: 120.25, baseElevation: 1.2, baseMode: 'average', cellSize: 0.5 } });
  assert.equal(v.status, 201, JSON.stringify(v.data));
  assert.equal(v.data.item.result.area, 100);
  assert.equal(v.data.item.result.net, 117.75);
  assert.equal(v.data.item.result.computedBy, 'browser');
  // View-only users cannot measure.
  const sub = await login('sub@demo.dgc.local');
  assert.equal((await measure(sub, { type: 'elevation', geometry: { points: [[1, 1, 1]] } })).status, 403);
});

test('drawing overlays: visible with drawings access, managed by publishers, validated', async () => {
  const emp = await login('employee@demo.dgc.local');
  const list = await emp.get(`/api/drone/datasets/${DS}/overlays`);
  assert.equal(list.status, 200);
  const demo = list.data.items.find((o) => o.id === 'dov_demo_2');
  assert.ok(demo, 'demo overlay listed');
  assert.equal(demo.sheet_number, 'S-101');
  assert.ok(Math.abs(demo.transform.a - 0.3048 / 9) < 1e-9);
  assert.equal(list.data.canManage, false);
  const body = { revisionId: 'rev_demo_s101_0', transform: { a: 0.03, b: 0, tx: 50, tz: 40 }, crop: [0, 0, 2000, 1500], opacity: 0.6 };
  assert.equal((await emp.post(`/api/drone/datasets/${DS}/overlays`, body)).status, 403);
  assert.equal((await emp.patch('/api/drone/overlays/dov_demo_2', { opacity: 0.2 })).status, 403);

  const pm = await login('pm@demo.dgc.local');
  assert.equal((await pm.post(`/api/drone/datasets/${DS}/overlays`, { ...body, transform: { a: 0, b: 0, tx: 0, tz: 0 } })).status, 400);
  assert.equal((await pm.post(`/api/drone/datasets/${DS}/overlays`, { ...body, crop: [10, 10, 5, 5] })).status, 400);
  // Pending revisions cannot be overlaid.
  assert.equal((await pm.post(`/api/drone/datasets/${DS}/overlays`, { ...body, revisionId: 'rev_demo_a201_1' })).status, 400);
  assert.equal((await pm.post(`/api/drone/datasets/${DS}/overlays`, { ...body, revisionId: 'rev_missing' })).status, 400);
  const ok = await pm.post(`/api/drone/datasets/${DS}/overlays`, body);
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  createdOverlays.add(ok.data.id);
  assert.equal((await pm.patch(`/api/drone/overlays/${ok.data.id}`, { transform: { a: 0.02, b: 0.01, tx: 1, tz: 2 }, opacity: 0.9 })).status, 200);
  const again = await emp.get(`/api/drone/datasets/${DS}/overlays`);
  const mine = again.data.items.find((o) => o.id === ok.data.id);
  assert.deepEqual(mine.transform, { a: 0.02, b: 0.01, tx: 1, tz: 2 });
  assert.equal(mine.opacity, 0.9);
  assert.equal((await pm.del(`/api/drone/overlays/${ok.data.id}`)).status, 200);
  createdOverlays.delete(ok.data.id);
  assert.ok(!(await emp.get(`/api/drone/datasets/${DS}/overlays`)).data.items.some((o) => o.id === ok.data.id));
});
