import { test } from 'node:test';
import assert from 'node:assert/strict';
import { login } from './helpers.mjs';

test('equipment: list, subcontractor blocked, check-out/in, inspection tag-out, reservation conflict', async () => {
  const emp = await login('employee@demo.dgc.local');
  const sub = await login('sub@demo.dgc.local');
  const admin = await login('admin@demo.dgc.local');
  const l = await emp.get('/api/equipment');
  assert.equal(l.status, 200);
  assert.ok(l.data.items.some((e) => e.asset_tag === 'EX-014'));
  assert.equal(l.data.canManage, false);
  assert.equal((await sub.get('/api/equipment')).status, 403);
  assert.equal((await emp.post('/api/equipment', { assetTag: 'X-1', name: 'x', category: 'tool' })).status, 403);
  const c = await admin.post('/api/equipment', { assetTag: 'TEST-' + Date.now(), name: 'Test plate compactor', category: 'tool', hours: 10 });
  assert.equal(c.status, 201);
  const id = c.data.id;
  assert.equal((await emp.post(`/api/equipment/${id}/check-out`, { projectId: 'prj_demo_medical', hours: 9 })).status, 400, 'meter cannot go down');
  assert.equal((await emp.post(`/api/equipment/${id}/check-out`, { projectId: 'prj_demo_medical', hours: 11 })).status, 200);
  assert.equal((await emp.post(`/api/equipment/${id}/check-out`, {})).status, 409);
  const emp2 = await login('employee2@demo.dgc.local');
  assert.equal((await emp2.post(`/api/equipment/${id}/check-in`, {})).status, 403);
  assert.equal((await emp.post(`/api/equipment/${id}/check-in`, { hours: 12 })).status, 200);
  const insp = await emp.post(`/api/equipment/${id}/inspection`, { checklist: [{ label: 'Guards', ok: false }], notes: 'Guard cracked', tagOut: true });
  assert.equal(insp.data.taggedOut, true);
  const d = await emp.get(`/api/equipment/${id}`);
  assert.equal(d.data.equipment.status, 'out_of_service');
  assert.equal(d.data.equipment.hours, 12);
  const r1 = await admin.post(`/api/equipment/${id}/reservations`, { projectId: 'prj_demo_medical', startDate: '2030-01-01', endDate: '2030-01-05' });
  assert.equal(r1.data.status, 'approved');
  assert.equal((await emp.post(`/api/equipment/${id}/reservations`, { projectId: 'prj_demo_medical', startDate: '2030-01-04', endDate: '2030-01-06' })).status, 409);
  assert.equal((await admin.del(`/api/equipment/${id}`)).status, 200);
});

test('schedule, time off and timesheets', async () => {
  const emp = await login('employee@demo.dgc.local');
  const sup = await login('super@demo.dgc.local');
  const acct = await login('accounting@demo.dgc.local');
  assert.equal((await emp.post('/api/workforce/schedule', { userIds: ['usr_demo_emp'], projectId: 'prj_demo_medical', dates: ['2030-02-04'], startTime: '07:00', endTime: '15:00' })).status, 403);
  for (const it of (await sup.get('/api/workforce/schedule?from=2030-02-04&to=2030-02-10')).data.items) await sup.del(`/api/workforce/schedule/${it.id}`);
  const a = await sup.post('/api/workforce/schedule', { userIds: ['usr_demo_emp'], projectId: 'prj_demo_medical', dates: ['2030-02-04', '2030-02-05'], startTime: '07:00', endTime: '15:00' });
  assert.equal(a.data.created, 2);
  const b = await sup.post('/api/workforce/schedule', { userIds: ['usr_demo_emp'], projectId: 'prj_demo_medical', dates: ['2030-02-04'], startTime: '14:00', endTime: '18:00' });
  assert.equal(b.data.created, 0);
  assert.equal(b.data.skipped.length, 1);
  const mine = await emp.get('/api/workforce/schedule?from=2030-02-04&to=2030-02-10&mine=1');
  assert.equal(mine.data.mine, true);
  assert.equal(mine.data.items.length, 2);
  for (const it of mine.data.items) assert.equal((await sup.del(`/api/workforce/schedule/${it.id}`)).status, 200);

  const t = await emp.post('/api/workforce/time-off', { type: 'personal', startDate: '2030-03-01', endDate: '2030-03-01' });
  assert.equal(t.status, 201);
  assert.equal((await emp.patch(`/api/workforce/time-off/${t.data.id}`, { status: 'approved' })).status, 403);
  assert.equal((await sup.patch(`/api/workforce/time-off/${t.data.id}`, { status: 'approved' })).status, 200);
  assert.equal((await emp.patch(`/api/workforce/time-off/${t.data.id}`, { status: 'cancelled' })).status, 200);

  // Timesheets: manual entry, overlap, submit, lock, approval rules.
  const me = await emp.get('/api/workforce/timesheets/me');
  const day = me.data.today;
  const e = await emp.post('/api/workforce/timesheets/entries', { workDate: day, startTime: '00:10', endTime: '00:50', breakMinutes: 0, projectId: 'prj_demo_medical' });
  assert.equal(e.status, 201, JSON.stringify(e.data));
  assert.ok(Math.abs(e.data.hours - 0.67) < 0.01);
  assert.equal((await emp.post('/api/workforce/timesheets/entries', { workDate: day, startTime: '00:30', endTime: '01:00' })).status, 409);
  assert.equal((await emp.post('/api/workforce/timesheets/entries', { workDate: '2099-01-01', startTime: '07:00', endTime: '08:00' })).status, 400);
  assert.equal((await emp.post('/api/workforce/timesheets/submit', { week: day })).status, 200);
  assert.equal((await emp.del(`/api/workforce/timesheets/entries/${e.data.id}`)).status, 409);
  assert.equal((await emp.get('/api/workforce/timesheets/approvals')).status, 403);
  assert.equal((await acct.post('/api/workforce/timesheets/decide', { entryIds: [e.data.id], action: 'reject' })).status, 400);
  assert.equal((await acct.post('/api/workforce/timesheets/decide', { entryIds: [e.data.id], action: 'reject', reason: 'Wrong project' })).status, 200);
  assert.equal((await emp.del(`/api/workforce/timesheets/entries/${e.data.id}`)).status, 200);
  const csv = await acct.req('GET', '/api/workforce/timesheets/export?status=all');
  assert.equal(csv.status, 200);
  assert.match(new TextDecoder().decode(csv.data), /^Employee,/);
  // Clock in/out
  assert.equal((await emp.post('/api/workforce/timesheets/clock-in', { projectId: 'prj_demo_medical' })).status, 201);
  assert.equal((await emp.post('/api/workforce/timesheets/clock-in', {})).status, 409);
  const out = await emp.post('/api/workforce/timesheets/clock-out', {});
  assert.equal(out.status, 200);
  assert.equal((await emp.del(`/api/workforce/timesheets/entries/${out.data.id}`)).status, 200);
});

test('daily reports: create, versioned save, submit, approval separation, subcontractor visibility', async () => {
  const foreman = await login('foreman@demo.dgc.local');
  const sup = await login('super@demo.dgc.local');
  const sub = await login('sub@demo.dgc.local');
  const list = await sub.get('/api/daily-reports/projects/prj_demo_medical');
  assert.ok(list.data.items.length > 0);
  assert.ok(list.data.items.every((r) => r.status === 'approved'));
  const date = '2026-01-05';
  const c = await foreman.post('/api/daily-reports/projects/prj_demo_medical', { reportDate: date });
  assert.ok([200, 201].includes(c.status));
  const id = c.data.id;
  const r = await foreman.get(`/api/daily-reports/${id}`);
  const save = { version: r.data.report.version, workSummary: 'Test work', labor: [{ userId: 'usr_demo_emp', name: 'Drew', workers: 1, hours: 8 }], equipment: [], photos: [] };
  const s = await foreman.put(`/api/daily-reports/${id}`, save);
  assert.equal(s.status, 200);
  assert.equal((await sup.put(`/api/daily-reports/${id}`, save)).status, 409, 'stale version');
  assert.equal((await foreman.put(`/api/daily-reports/${id}`, { ...save, version: s.data.version, photos: [{ fileId: 'fil_nope' }] })).status, 400);
  assert.equal((await foreman.post(`/api/daily-reports/${id}/submit`)).status, 200);
  assert.equal((await sub.get(`/api/daily-reports/${id}`)).status, 404);
  assert.equal((await foreman.post(`/api/daily-reports/${id}/decide`, { action: 'approve' })).status, 403);
  assert.equal((await sup.post(`/api/daily-reports/${id}/decide`, { action: 'approve' })).status, 200);
  const done = await sup.get(`/api/daily-reports/${id}`);
  assert.equal(done.data.report.status, 'approved');
  assert.equal(done.data.labor.length, 1);
  assert.equal((await sup.post(`/api/daily-reports/${id}/decide`, { action: 'reopen', reason: 'test cleanup' })).status, 200);
  assert.equal((await sup.del(`/api/daily-reports/${id}`)).status, 200);
});

test('safety: sensitive fields redacted, anonymous reporter hidden, action workflow', async () => {
  const emp = await login('employee@demo.dgc.local');
  const sup = await login('super@demo.dgc.local');
  const sub = await login('sub@demo.dgc.local');
  const o = await emp.get('/api/safety');
  const inj = o.data.incidents.find((i) => i.id === 'sic_demo_2');
  assert.equal(inj.injured_name, undefined);
  assert.equal(inj.restricted, true);
  const s = await sup.get('/api/safety');
  assert.equal(s.data.incidents.find((i) => i.id === 'sic_demo_2').injured_name, 'Drew Sullivan (Demo)');
  const so = await sub.get('/api/safety');
  assert.equal(so.status, 200);
  assert.equal(so.data.incidents.length, 0);
  // Anonymous near miss by the employee: the reporter sees it; others see "Anonymous".
  const pm = await login('pm@demo.dgc.local');
  const nm = (await pm.get('/api/safety/incidents/sic_demo_1')).data.incident;
  assert.equal(nm.reported_by_name, 'Anonymous');
  assert.equal(nm.reported_by, null);
  assert.equal((await emp.post('/api/safety/incidents', { projectId: 'prj_demo_medical', kind: 'incident', severity: 'low', occurredAt: new Date().toISOString(), description: 'Test injury', anonymous: true })).status, 400);
  const x = await emp.post('/api/safety/incidents', { projectId: 'prj_demo_medical', kind: 'hazard', severity: 'low', occurredAt: new Date().toISOString(), description: 'Test hazard report' });
  assert.equal(x.status, 201);
  assert.equal((await emp.post('/api/safety/actions', { projectId: 'prj_demo_medical', title: 'x' })).status, 403);
  assert.equal((await sup.post('/api/safety/actions', { projectId: 'prj_demo_medical', title: 'Fix it', assigneeId: 'usr_demo_emp', sourceType: 'incident', sourceId: x.data.id })).status, 201);
  assert.equal((await sup.patch(`/api/safety/incidents/${x.data.id}`, { status: 'closed', rootCause: 'test' })).status, 409, 'open action blocks close');
  const act = (await emp.get('/api/safety')).data.actions.find((a) => a.source_id === x.data.id);
  assert.equal((await emp.patch(`/api/safety/actions/${act.id}`, { status: 'done' })).status, 400);
  assert.equal((await emp.patch(`/api/safety/actions/${act.id}`, { status: 'done', note: 'done' })).status, 200);
  assert.equal((await emp.patch(`/api/safety/actions/${act.id}`, { status: 'verified' })).status, 403);
  assert.equal((await sup.patch(`/api/safety/actions/${act.id}`, { status: 'verified' })).status, 200);
  assert.equal((await sup.patch(`/api/safety/incidents/${x.data.id}`, { status: 'closed', rootCause: 'test' })).status, 200);
  const insp = await emp.post('/api/safety/inspections', { projectId: 'prj_demo_medical', template: 'site_walk', inspectedOn: '2026-01-02', items: [{ label: 'A', result: 'fail' }] });
  assert.equal(insp.status, 400);
});

test('dashboard shows phase 6 sections', async () => {
  const sup = await login('super@demo.dgc.local');
  const d = await sup.get('/api/dashboard');
  for (const k of ['crew_today', 'equipment', 'safety', 'daily_reports']) assert.ok(d.data.sections.includes(k), k);
  assert.ok(d.data.equipment.attention.length > 0);
  assert.ok(d.data.dailyReports.length > 0);
});
