import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, login, BASE } from './helpers.mjs';

const PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

async function upload(c, bytes, { purpose, projectId, name }) {
  const qs = new URLSearchParams({ purpose, name, ...(projectId ? { projectId } : {}) });
  return c.req('PUT', `/api/files/upload?${qs}`, bytes, { 'Content-Type': 'application/octet-stream' });
}

test('single upload validates extension and magic bytes', async () => {
  const pm = await login('pm@demo.dgc.local');
  const ok = await upload(pm, PDF, { purpose: 'document', projectId: 'prj_demo_medical', name: 'spec.pdf' });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  assert.equal(ok.data.file.status, 'ready');
  const badExt = await upload(pm, PDF, { purpose: 'document', projectId: 'prj_demo_medical', name: 'evil.exe' });
  assert.equal(badExt.status, 415);
  const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
  const mismatch = await upload(pm, html, { purpose: 'document', projectId: 'prj_demo_medical', name: 'fake.pdf' });
  assert.equal(mismatch.status, 415);
  assert.equal(mismatch.data.code, 'content_mismatch');
});

test('upload permission enforced per project', async () => {
  const sub = await login('sub@demo.dgc.local');
  const r = await upload(sub, PDF, { purpose: 'document', projectId: 'prj_demo_medical', name: 'x.pdf' });
  assert.equal(r.status, 403);
  const r2 = await upload(sub, PDF, { purpose: 'document', projectId: 'prj_demo_warehouse', name: 'x.pdf' });
  assert.equal(r2.status, 404);
});

test('resumable multipart upload: parts, resume listing, completion, range download', async () => {
  const pm = await login('pm@demo.dgc.local');
  const size = 10 * 1024 * 1024 * 2 + 12345; // 3 parts
  const data = new Uint8Array(size);
  data.set(new TextEncoder().encode('%PDF-1.7\n'), 0);
  for (let i = 9; i < size; i++) data[i] = i % 251;
  const create = await pm.post('/api/files/multipart', { purpose: 'drawing', projectId: 'prj_demo_medical', name: 'big-set.pdf', size });
  assert.equal(create.status, 201);
  const { fileId, partSize, totalParts } = create.data;
  assert.equal(totalParts, 3);
  // Upload part 1 and 3, simulate interruption, then resume.
  for (const n of [1, 3]) {
    const chunk = data.subarray((n - 1) * partSize, Math.min(size, n * partSize));
    const r = await pm.req('PUT', `/api/files/multipart/${fileId}/${n}`, chunk, { 'Content-Type': 'application/octet-stream' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  const early = await pm.post(`/api/files/multipart/${fileId}/complete`);
  assert.equal(early.status, 409);
  const status = await pm.get(`/api/files/multipart/${fileId}`);
  assert.deepEqual(status.data.parts.map((p) => p.part_number), [1, 3]);
  const r2 = await pm.req('PUT', `/api/files/multipart/${fileId}/2`, data.subarray(partSize, 2 * partSize), { 'Content-Type': 'application/octet-stream' });
  assert.equal(r2.status, 200);
  const done = await pm.post(`/api/files/multipart/${fileId}/complete`);
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(done.data.file.size, size);
  const range = await pm.get(`/api/files/${fileId}/content`, { Range: 'bytes=0-8' });
  assert.equal(range.status, 206);
  assert.equal(new TextDecoder().decode(range.data), '%PDF-1.7\n');
  assert.equal(range.headers.get('content-range'), `bytes 0-8/${size}`);
  const tail = await pm.get(`/api/files/${fileId}/content`, { Range: `bytes=${size - 5}-` });
  assert.deepEqual([...new Uint8Array(tail.data)], [...data.subarray(size - 5)]);
  // Another user cannot touch someone else's in-progress upload
  const other = await login('super@demo.dgc.local');
  assert.equal((await other.get(`/api/files/multipart/${fileId}`)).status, 404);
});

test('documents: create, version history, approval workflow, notifications', async () => {
  const foreman = await login('foreman@demo.dgc.local');
  const up = await upload(foreman, PDF, { purpose: 'document', projectId: 'prj_demo_medical', name: 'permit.pdf' });
  const created = await foreman.post('/api/documents', {
    projectId: 'prj_demo_medical', title: 'Building permit (Demo)', category: 'permit', fileId: up.data.file.id, expiresOn: '2027-01-15', requestApproval: true,
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.id;
  // file reuse is rejected
  assert.equal((await foreman.post('/api/documents', { projectId: 'prj_demo_medical', title: 'dup', fileId: up.data.file.id })).status, 400);
  // foreman cannot approve
  assert.equal((await foreman.post(`/api/documents/${id}/decision`, { decision: 'approved' })).status, 403);
  const pm = await login('pm@demo.dgc.local');
  const notes = await pm.get('/api/notifications');
  assert.ok(notes.data.items.some((n) => n.title.includes('Building permit (Demo)')));
  const dash = await pm.get('/api/dashboard');
  assert.ok(dash.data.approvals.some((a) => a.kind === 'documents'));
  assert.equal((await pm.post(`/api/documents/${id}/decision`, { decision: 'rejected' })).status, 400); // comment required
  assert.equal((await pm.post(`/api/documents/${id}/decision`, { decision: 'approved', comment: 'OK' })).status, 200);
  // new version resets approval and keeps history
  const up2 = await upload(foreman, PDF, { purpose: 'document', projectId: 'prj_demo_medical', name: 'permit-rev1.pdf' });
  const v2 = await foreman.post(`/api/documents/${id}/versions`, { fileId: up2.data.file.id, notes: 'Revised' });
  assert.equal(v2.data.version, 2);
  const detail = await pm.get(`/api/documents/${id}`);
  assert.equal(detail.data.document.status, 'draft');
  assert.deepEqual(detail.data.versions.map((v) => v.version_number), [2, 1]);
  assert.equal(detail.data.approvals[0].status, 'approved');
  // old version file still downloadable
  const oldFile = detail.data.versions[1].file_id;
  assert.equal((await pm.get(`/api/files/${oldFile}/content`)).status, 200);
});

test('document visibility restricts access, including direct file download', async () => {
  const acct = await login('accounting@demo.dgc.local');
  const up = await upload(acct, PDF, { purpose: 'document', projectId: 'prj_demo_medical', name: 'invoice.pdf' });
  const d = await acct.post('/api/documents', { projectId: 'prj_demo_medical', title: 'Invoice 1001 (Demo)', category: 'invoice', visibility: 'accounting', fileId: up.data.file.id });
  assert.equal(d.status, 201, JSON.stringify(d.data));
  const emp = await login('employee@demo.dgc.local');
  assert.equal((await emp.get(`/api/documents/${d.data.id}`)).status, 404);
  assert.equal((await emp.get(`/api/files/${up.data.file.id}/content`)).status, 404);
  const list = await emp.get('/api/documents?projectId=prj_demo_medical');
  assert.ok(!list.data.items.some((x) => x.id === d.data.id));
  const pm = await login('pm@demo.dgc.local'); // project manager can view budgets
  assert.equal((await pm.get(`/api/documents/${d.data.id}`)).status, 200);
});

test('signed URLs expire-able, work without cookie, and reject tampering', async () => {
  const pm = await login('pm@demo.dgc.local');
  const up = await upload(pm, PDF, { purpose: 'document', projectId: 'prj_demo_medical', name: 'signed.pdf' });
  const s = await pm.post(`/api/files/${up.data.file.id}/signed-url`);
  assert.equal(s.status, 200);
  const res = await fetch(BASE + s.data.url);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /attachment/);
  // Every other final character must fail, including non-canonical encodings of the same bytes.
  const last = s.data.url.slice(-1);
  for (const ch of 'ABCDEFQgw_-'.split('').filter((x) => x !== last)) assert.equal((await fetch(BASE + s.data.url.slice(0, -1) + ch)).status, 403, `final char ${ch}`);
  assert.equal((await fetch(BASE + s.data.url.slice(0, -1))).status, 403, 'truncated signature');
  assert.equal((await fetch(BASE + s.data.url + '!')).status, 403, 'invalid characters');
});

test('company document library and folders', async () => {
  const admin = await login('admin@demo.dgc.local');
  const f = await admin.post('/api/documents/folders', { name: 'Insurance (Demo)' });
  assert.equal(f.status, 201);
  const up = await upload(admin, PDF, { purpose: 'document', name: 'gl-policy.pdf' });
  const d = await admin.post('/api/documents', { title: 'General liability policy (Demo)', category: 'insurance', folderId: f.data.id, fileId: up.data.file.id, visibility: 'managers' });
  assert.equal(d.status, 201);
  const inFolder = await admin.get(`/api/documents?folderId=${f.data.id}`);
  assert.ok(inFolder.data.items.some((x) => x.id === d.data.id));
  assert.equal(inFolder.data.breadcrumbs[0].name, 'Insurance (Demo)');
  assert.equal((await admin.del(`/api/documents/folders/${f.data.id}`)).status, 409);
  const sub = await login('sub@demo.dgc.local');
  assert.equal((await sub.get('/api/documents')).status, 404);
});

test('employee directory hides restricted fields; sensitive view is audited', async () => {
  const emp = await login('employee@demo.dgc.local');
  const list = await emp.get('/api/employees');
  assert.equal(list.status, 200);
  assert.ok(list.data.items.length >= 10);
  const other = await emp.get('/api/employees/usr_demo_foreman');
  assert.equal(other.data.employee.emergency_contact_phone, undefined);
  const self = await emp.get('/api/employees/usr_demo_emp');
  assert.equal(self.data.employee.emergency_contact_phone, '555-0100');
  const sup = await login('super@demo.dgc.local'); // superintendent has safety.view_sensitive but not employees.view_sensitive
  const owner = await login('owner@demo.dgc.local');
  const s = await owner.get('/api/employees/usr_demo_foreman');
  assert.equal(s.data.employee.emergency_contact_phone, '555-0100');
  const audit = await owner.get('/api/admin/audit?q=restricted');
  assert.ok(audit.data.items.length > 0);
  const sub = await login('sub@demo.dgc.local');
  assert.equal((await sub.get('/api/employees')).status, 403);
  void sup;
});

test('employees edit own contact info but not job details; certifications', async () => {
  const emp = await login('employee@demo.dgc.local');
  assert.equal((await emp.req('PATCH', '/api/employees/usr_demo_emp', { mobile: '555-0199' })).status, 200);
  assert.equal((await emp.req('PATCH', '/api/employees/usr_demo_emp', { title: 'CEO' })).status, 403);
  assert.equal((await emp.req('PATCH', '/api/employees/usr_demo_foreman', { mobile: '1' })).status, 403);
  const up = await upload(emp, PDF, { purpose: 'certification', name: 'osha10.pdf' });
  const cert = await emp.post('/api/employees/usr_demo_emp/certifications', { name: 'OSHA 10 (Demo)', expiresOn: '2027-01-01', fileId: up.data.file.id });
  assert.equal(cert.status, 201);
  const other = await login('employee2@demo.dgc.local');
  assert.equal((await other.get(`/api/files/${up.data.file.id}/content`)).status, 404);
  const admin = await login('admin@demo.dgc.local');
  assert.equal((await admin.get(`/api/files/${up.data.file.id}/content`)).status, 200);
});

test('scheduled job sends expiration reminders once', async () => {
  const runJob = () => fetch(BASE + '/cdn-cgi/handler/scheduled?cron=17+11+*+*+*');
  assert.equal((await runJob()).status, 200);
  const emp = await login('employee@demo.dgc.local');
  const n1 = (await emp.get('/api/notifications')).data.items.filter((n) => n.title.includes('OSHA 10 (Demo)')).length;
  assert.ok(n1 >= 1);
  await runJob();
  const n2 = (await emp.get('/api/notifications')).data.items.filter((n) => n.title.includes('OSHA 10 (Demo)')).length;
  assert.equal(n1, n2);
});
