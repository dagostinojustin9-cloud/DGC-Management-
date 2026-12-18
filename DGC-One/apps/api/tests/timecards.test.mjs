import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, login } from './helpers.mjs';
import { splitOvertime } from '../../../packages/shared/src/timecards.ts';

const SQL = async (sql) => {
  const { execFileSync } = await import('node:child_process');
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--local', '--command', sql], { stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
};
// Riverside Medical demo coordinates are stored on the project; a point ~5 km away is "outside".
const clearOpen = (ids) => SQL(`UPDATE time_entries SET deleted_at = datetime('now') WHERE clock_out IS NULL AND deleted_at IS NULL AND user_id IN (${ids.map((i) => `'${i}'`).join(',')})`);

test('overtime split: daily then weekly', () => {
  const e = (id, d, h) => ({ id, work_date: d, clock_in: `${d}T07:00:00Z${id}`, hours: h });
  const weekly = splitOvertime([e('a', '2030-01-07', 10), e('b', '2030-01-08', 10), e('c', '2030-01-09', 10), e('d', '2030-01-10', 10), e('f', '2030-01-11', 6)], { dailyOtHours: 0, weeklyOtHours: 40 });
  assert.deepEqual(weekly.get('d'), { regular: 10, overtime: 0 });
  assert.deepEqual(weekly.get('f'), { regular: 0, overtime: 6 });
  const daily = splitOvertime([e('a', '2030-01-07', 10), e('b', '2030-01-08', 9)], { dailyOtHours: 8, weeklyOtHours: 40 });
  assert.deepEqual(daily.get('a'), { regular: 8, overtime: 2 });
  assert.deepEqual(daily.get('b'), { regular: 8, overtime: 1 });
});

test('clock in with location and cost code, break, switch job, clock out', async () => {
  const emp = await login('employee2@demo.dgc.local');
  await clearOpen(['usr_demo_emp2']);
  const me = await emp.get('/api/workforce/timesheets/me');
  assert.equal(me.status, 200);
  assert.ok(me.data.costCodes.length >= 5);
  assert.ok(me.data.rules.weeklyOtHours > 0);
  assert.equal((await emp.post('/api/workforce/timesheets/clock-in', { projectId: 'prj_demo_medical', costCode: 'NOPE' })).status, 400);
  const p = (await emp.get('/api/projects/prj_demo_medical')).data.project;
  const far = { lat: p.latitude + 0.05, lng: p.longitude, accuracy: 10 };
  const ci = await emp.post('/api/workforce/timesheets/clock-in', { projectId: 'prj_demo_medical', costCode: '03-300', location: far });
  assert.equal(ci.status, 201, JSON.stringify(ci.data));
  assert.equal(ci.data.outside, true);
  assert.ok(ci.data.distance > 4000);
  assert.equal((await emp.post('/api/workforce/timesheets/break', { action: 'end' })).status, 409);
  assert.equal((await emp.post('/api/workforce/timesheets/break', { action: 'start' })).status, 200);
  assert.equal((await emp.post('/api/workforce/timesheets/break', { action: 'start' })).status, 409);
  assert.equal((await emp.post('/api/workforce/timesheets/break', { action: 'end' })).status, 200);
  assert.equal((await emp.post('/api/workforce/timesheets/switch', { projectId: 'prj_demo_medical', costCode: '03-300' })).status, 400, 'same job');
  const sw = await emp.post('/api/workforce/timesheets/switch', { projectId: 'prj_demo_medical', costCode: '06-100', location: { lat: p.latitude, lng: p.longitude } });
  assert.equal(sw.status, 201);
  assert.equal(sw.data.outside, false);
  const open = (await emp.get('/api/workforce/timesheets/me')).data.open;
  assert.equal(open.cost_code, '06-100');
  const co = await emp.post('/api/workforce/timesheets/clock-out', {});
  assert.equal(co.status, 200);
  const after = await emp.get('/api/workforce/timesheets/me');
  const mine = after.data.entries.filter((x) => x.id === ci.data.id || x.id === sw.data.id);
  assert.equal(mine.length, 2);
  assert.ok(mine.every((x) => x.clock_out));
  assert.equal(mine.find((x) => x.id === ci.data.id).clock_in_distance_m > 4000, true);
});

test('crew clock-in by foreman; employees cannot; approvals show flags and overtime; export has OT columns', async () => {
  const fore = await login('foreman@demo.dgc.local');
  const emp = await login('employee@demo.dgc.local');
  await clearOpen(['usr_demo_emp', 'usr_demo_emp2']);
  assert.equal((await emp.get('/api/workforce/timesheets/crew?projectId=prj_demo_medical')).status, 403);
  const crew = await fore.get('/api/workforce/timesheets/crew?projectId=prj_demo_medical');
  assert.equal(crew.status, 200);
  assert.ok(crew.data.items.some((x) => x.id === 'usr_demo_emp'));
  const ci = await fore.post('/api/workforce/timesheets/crew/clock-in', { projectId: 'prj_demo_medical', costCode: '01-100', userIds: ['usr_demo_emp', 'usr_demo_emp2', 'usr_demo_sub'] });
  assert.equal(ci.status, 200);
  assert.deepEqual(ci.data.clockedIn.sort(), ['usr_demo_emp', 'usr_demo_emp2']);
  assert.ok(ci.data.skipped.some((s) => s.userId === 'usr_demo_sub'));
  const again = await fore.post('/api/workforce/timesheets/crew/clock-in', { projectId: 'prj_demo_medical', userIds: ['usr_demo_emp'] });
  assert.equal(again.data.skipped[0].reason, 'Already clocked in');
  const notes = (await emp.get('/api/notifications')).data.items;
  assert.ok(notes.some((n) => /clocked you in/.test(n.title)));
  const out = await fore.post('/api/workforce/timesheets/crew/clock-out', { userIds: ['usr_demo_emp', 'usr_demo_emp2'], breakMinutes: 0 });
  assert.equal(out.data.clockedOut.length, 2);

  const acct = await login('accounting@demo.dgc.local');
  const wk = (await emp.get('/api/workforce/timesheets/me')).data.week;
  const ap = await acct.get(`/api/workforce/timesheets/approvals?week=${wk}&status=all`);
  assert.equal(ap.status, 200);
  const crewEntry = ap.data.items.find((x) => x.user_id === 'usr_demo_emp' && x.entered_by_name);
  assert.ok(crewEntry && crewEntry.flags.includes('crew'));
  assert.ok(ap.data.people.length >= 1 && 'overtime' in ap.data.people[0]);
  const csv = await acct.get(`/api/workforce/timesheets/export?week=${wk}&status=all`);
  const text = new TextDecoder().decode(csv.data);
  assert.match(text.split('\r\n')[0], /Regular,Overtime/);
  const sum = await acct.get(`/api/workforce/timesheets/export?week=${wk}&status=all&format=summary`);
  assert.match(new TextDecoder().decode(sum.data).split('\r\n')[0], /Cost code,Regular hours,Overtime hours/);
});

test('cost codes: admin manages, employees read active list only', async () => {
  const admin = await login('admin@demo.dgc.local');
  const emp = await login('employee@demo.dgc.local');
  assert.equal((await emp.post('/api/workforce/cost-codes', { code: 'X1', name: 'x' })).status, 403);
  const code = 'T' + Date.now().toString().slice(-6);
  const c = await admin.post('/api/workforce/cost-codes', { code, name: 'Test code' });
  assert.equal(c.status, 201);
  assert.equal((await admin.post('/api/workforce/cost-codes', { code, name: 'dup' })).status, 409);
  assert.ok((await emp.get('/api/workforce/cost-codes')).data.items.some((x) => x.code === code));
  assert.equal((await admin.patch(`/api/workforce/cost-codes/${c.data.id}`, { active: false })).status, 200);
  assert.ok(!(await emp.get('/api/workforce/cost-codes')).data.items.some((x) => x.code === code));
});

test('still-clocked-in reminder after 12 hours (once)', async () => {
  const emp = await login('employee2@demo.dgc.local');
  await clearOpen(['usr_demo_emp2']);
  const started = new Date().toISOString();
  const ci = await emp.post('/api/workforce/timesheets/clock-in', { projectId: 'prj_demo_medical' });
  await SQL(`UPDATE time_entries SET clock_in = '${new Date(Date.now() - 13 * 3600_000).toISOString()}' WHERE id = '${ci.data.id}'`);
  const run = () => fetch(BASE + '/cdn-cgi/handler/scheduled?cron=*/30+*+*+*+*');
  await run();
  await run();
  const notes = (await emp.get('/api/notifications')).data.items.filter((n) => n.type === 'timesheet.still_clocked_in' && /13 hours/.test(n.title) && n.created_at >= started);
  assert.equal(notes.length, 1);
  await clearOpen(['usr_demo_emp2']);
});
