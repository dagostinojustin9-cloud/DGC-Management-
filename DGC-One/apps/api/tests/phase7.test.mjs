import { test } from 'node:test';
import assert from 'node:assert/strict';
import { login } from './helpers.mjs';

// Smallest valid PNG (1x1)
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));
async function upload(c, bytes, { purpose, projectId, name }) {
  const qs = new URLSearchParams({ purpose, name, ...(projectId ? { projectId } : {}) });
  return c.req('PUT', `/api/files/upload?${qs}`, bytes, { 'Content-Type': 'application/octet-stream' });
}

test('project conversations: team posts with photos, outsiders blocked, unread and notifications', async () => {
  const pm = await login('pm@demo.dgc.local');
  const sup = await login('super@demo.dgc.local');
  const sub = await login('sub@demo.dgc.local');
  const emp = await login('employee@demo.dgc.local');

  const list = await pm.get('/api/messages/conversations');
  assert.equal(list.status, 200);
  const med = list.data.items.find((x) => x.id === 'cnv_demo_med');
  assert.ok(med && med.kind === 'project');
  // Subcontractor sees the Medical project (assigned) but not Warehouse.
  const subList = (await sub.get('/api/messages/conversations')).data.items;
  assert.ok(subList.some((x) => x.id === 'cnv_demo_med'));
  assert.ok(!subList.some((x) => x.id === 'cnv_demo_wh'));
  assert.equal((await sub.get('/api/messages/conversations/cnv_demo_wh')).status, 404);
  assert.equal((await sub.post('/api/messages/conversations/cnv_demo_wh/messages', { body: 'hi' })).status, 404);
  // Private group: not a member → 404
  assert.equal((await emp.get('/api/messages/conversations/cnv_demo_grp')).status, 404);

  // Photo upload for a project conversation, then send
  const up = await upload(sup, PNG, { purpose: 'attachment', projectId: 'prj_demo_medical', name: 'deck.png' });
  assert.equal(up.status, 201, JSON.stringify(up.data));
  const fid = up.data.id ?? up.data.file?.id;
  assert.equal((await sup.post('/api/messages/conversations/cnv_demo_med/messages', { body: '', fileIds: [] })).status, 400);
  // Start from a clean slate so the new alert is among the most recent (earlier runs leave many).
  await pm.post('/api/notifications/read', {});
  const sent = await sup.post('/api/messages/conversations/cnv_demo_med/messages', { body: 'Level 3 deck photo', fileIds: [fid] });
  assert.equal(sent.status, 201);
  // Someone else's upload cannot be attached
  assert.equal((await pm.post('/api/messages/conversations/cnv_demo_med/messages', { body: 'x', fileIds: [fid] })).status, 400);

  const thread = await pm.get('/api/messages/conversations/cnv_demo_med');
  const msg = thread.data.messages.find((m) => m.id === sent.data.id);
  assert.equal(msg.files.length, 1);
  assert.equal(msg.files[0].isPhoto, true);
  // Team member and assigned sub can read the photo; a user without project access cannot.
  assert.equal((await pm.get(`/api/files/${fid}/content`)).status, 200);
  assert.equal((await sub.get(`/api/files/${fid}/content`)).status, 200);
  const sub2Only = await login('employee2@demo.dgc.local');
  const canSeeWh = (await sub2Only.get('/api/projects/prj_demo_medical')).status === 200;
  if (!canSeeWh) assert.equal((await sub2Only.get(`/api/files/${fid}/content`)).status, 404);

  // PM gets an unread count and a notification; reading clears it.
  const before = (await pm.get('/api/messages/unread')).data.unread;
  assert.ok(before >= 1);
  const notes = (await pm.get('/api/notifications')).data;
  const items = notes.items ?? notes.notifications ?? [];
  assert.ok(items.some((n) => n.link === '/messages/cnv_demo_med'));
  assert.equal((await pm.post('/api/messages/conversations/cnv_demo_med/read')).status, 200);
  const after = (await pm.get('/api/messages/unread')).data.unread;
  assert.ok(after < before);

  // Edit / delete own only
  assert.equal((await pm.patch(`/api/messages/${sent.data.id}`, { body: 'hijack' })).status, 403);
  assert.equal((await sup.patch(`/api/messages/${sent.data.id}`, { body: 'Level 3 deck photo (north side)' })).status, 200);
  assert.equal((await pm.del(`/api/messages/${sent.data.id}`)).status, 403);
  assert.equal((await sup.del(`/api/messages/${sent.data.id}`)).status, 200);
  // Once the message is deleted the photo is no longer shared through it.
  assert.equal((await sub.get(`/api/files/${fid}/content`)).status, 200 /* still visible to sub as a project attachment on an assigned project */);
});

test('direct and group conversations', async () => {
  const pm = await login('pm@demo.dgc.local');
  const sup = await login('super@demo.dgc.local');
  const sub = await login('sub@demo.dgc.local');
  const emp = await login('employee@demo.dgc.local');

  const d1 = await pm.post('/api/messages/conversations', { kind: 'direct', userId: 'usr_demo_foreman' });
  assert.ok([200, 201].includes(d1.status));
  const d2 = await pm.post('/api/messages/conversations', { kind: 'direct', userId: 'usr_demo_foreman' });
  assert.equal(d2.data.id, d1.data.id, 'direct conversation is reused');
  assert.equal((await pm.post('/api/messages/conversations', { kind: 'direct', userId: 'usr_demo_pm' })).status, 400, 'cannot DM yourself');

  // Direct photo with no project
  const up = await upload(pm, PNG, { purpose: 'attachment', name: 'note.png' });
  const fid = up.data.id ?? up.data.file?.id;
  assert.equal((await pm.post(`/api/messages/conversations/${d1.data.id}/messages`, { body: 'see photo', fileIds: [fid] })).status, 201);
  const fore = await login('foreman@demo.dgc.local');
  assert.equal((await fore.get(`/api/files/${fid}/content`)).status, 200);
  assert.equal((await emp.get(`/api/files/${fid}/content`)).status, 404, 'non-member cannot open a DM photo');
  assert.equal((await emp.get(`/api/messages/conversations/${d1.data.id}`)).status, 404);

  // Subcontractor can only message people who share a project with them.
  const people = (await sub.get('/api/messages/people')).data.items.map((p) => p.id);
  assert.ok(people.includes('usr_demo_pm'));
  assert.ok(!people.includes('usr_demo_pm2'), 'pm2 does not share a project with the sub');
  assert.equal((await sub.post('/api/messages/conversations', { kind: 'direct', userId: 'usr_demo_pm2' })).status, 400);

  const g = await sup.post('/api/messages/conversations', { kind: 'group', title: 'Test group', userIds: ['usr_demo_pm', 'usr_demo_foreman'] });
  assert.equal(g.status, 201);
  assert.equal((await pm.patch(`/api/messages/conversations/${g.data.id}`, { title: 'Renamed' })).status, 403);
  assert.equal((await sup.patch(`/api/messages/conversations/${g.data.id}`, { title: 'Renamed' })).status, 200);
  assert.equal((await pm.patch(`/api/messages/conversations/${g.data.id}`, { muted: true })).status, 200);
  assert.equal((await sup.post(`/api/messages/conversations/${g.data.id}/messages`, { body: 'hello' })).status, 201);
  const l = (await pm.get('/api/messages/conversations')).data.items.find((x) => x.id === g.data.id);
  assert.equal(l.title, 'Renamed');
  assert.equal(l.muted, 1);
  // New project topic
  const t = await pm.post('/api/messages/conversations', { kind: 'project', projectId: 'prj_demo_medical', title: 'Curtain wall' });
  assert.equal(t.status, 201);
  assert.equal((await sub.get(`/api/messages/conversations/${t.data.id}`)).status, 200, 'project topics are visible to the project team');
  assert.equal((await sub.post('/api/messages/conversations', { kind: 'project', projectId: 'prj_demo_warehouse', title: 'x' })).status, 404);
});
