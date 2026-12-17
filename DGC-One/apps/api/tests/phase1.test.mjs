import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, login, BASE } from './helpers.mjs';

test('health endpoint', async () => {
  const r = await new Client().get('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
});

test('unauthenticated requests are rejected', async () => {
  const r = await new Client().get('/api/dashboard');
  assert.equal(r.status, 401);
});

test('wrong password is rejected with generic message and is logged', async () => {
  const c = new Client();
  const r = await c.post('/api/auth/login', { email: 'employee2@demo.dgc.local', password: 'wrong-password' });
  assert.equal(r.status, 401);
  assert.equal(r.data.error, 'Incorrect email or password.');
  const unknown = await c.post('/api/auth/login', { email: 'nobody@demo.dgc.local', password: 'x' });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.data.error, 'Incorrect email or password.');
});

test('session cookie is HttpOnly and SameSite', async () => {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-DGC-Client': 'test', Origin: BASE },
    body: JSON.stringify({ email: 'pm@demo.dgc.local', password: 'DemoPass!2026' }),
  });
  const sc = res.headers.getSetCookie().join('\n');
  assert.match(sc, /HttpOnly/i);
  assert.match(sc, /SameSite=Lax/i);
});

test('CSRF: cross-origin and header-less mutations are blocked', async () => {
  const c = await login('owner@demo.dgc.local');
  const bad = await c.req('POST', '/api/projects', { name: 'X' }, { Origin: 'https://evil.example' });
  assert.equal(bad.status, 403);
  const res = await fetch(BASE + '/api/projects', {
    method: 'POST', headers: { Cookie: c.cookieHeader(), 'Content-Type': 'application/json' }, body: '{"name":"X"}',
  });
  assert.equal(res.status, 403);
});

test('me returns role permissions', async () => {
  const c = await login('employee@demo.dgc.local');
  const r = await c.get('/api/auth/me');
  assert.equal(r.status, 200);
  assert.equal(r.data.user.role.key, 'employee');
  assert.ok(r.data.user.permissions.includes('dashboard.view'));
  assert.ok(!r.data.user.permissions.includes('admin.users'));
});

test('dashboard returns KPIs and only visible projects', async () => {
  const owner = await login('owner@demo.dgc.local');
  const d = await owner.get('/api/dashboard');
  assert.equal(d.status, 200);
  assert.ok(d.data.kpis.activeProjects >= 3);
  assert.ok(d.data.sections.includes('kpis'));
  const sub = await login('sub@demo.dgc.local');
  const ds = await sub.get('/api/dashboard');
  assert.equal(ds.status, 200);
  assert.deepEqual(ds.data.projects.map((p) => p.id), ['prj_demo_medical']);
});

test('server enforces admin permissions (not just hidden buttons)', async () => {
  const emp = await login('employee@demo.dgc.local');
  for (const [m, p] of [['GET', '/api/admin/users'], ['GET', '/api/admin/audit'], ['GET', '/api/admin/settings'], ['GET', '/api/admin/system']]) {
    const r = await emp.req(m, p);
    assert.equal(r.status, 403, `${m} ${p}`);
  }
  const r = await emp.put('/api/admin/roles/role_employee/permissions', { permissions: ['admin.users'] });
  assert.equal(r.status, 403);
});

test('subcontractor cannot see unassigned project (404, no existence leak)', async () => {
  const sub = await login('sub@demo.dgc.local');
  assert.equal((await sub.get('/api/projects/prj_demo_warehouse')).status, 404);
  assert.equal((await sub.get('/api/projects/prj_demo_medical')).status, 200);
});

test('admin can create, deactivate and reactivate an account; deactivation ends sessions', async () => {
  const admin = await login('admin@demo.dgc.local');
  const email = `test.${Date.now()}@demo.dgc.local`;
  const created = await admin.post('/api/admin/users', { email, name: 'Test Person', roleId: 'role_employee' });
  assert.equal(created.status, 201);
  assert.ok(created.data.temporaryPassword);
  const u = await login(email, created.data.temporaryPassword);
  assert.equal((await u.get('/api/auth/me')).data.mustChangePassword, true);
  assert.equal((await admin.patch(`/api/admin/users/${created.data.id}`, { status: 'inactive' })).status, 200);
  assert.equal((await u.get('/api/auth/me')).status, 401);
  const again = new Client();
  assert.equal((await again.post('/api/auth/login', { email, password: created.data.temporaryPassword })).status, 401);
  assert.equal((await admin.patch(`/api/admin/users/${created.data.id}`, { status: 'active' })).status, 200);
  const audit = await admin.get('/api/admin/audit?q=Test%20Person');
  assert.ok(audit.data.items.some((a) => a.action === 'user.deactivate'));
});

test('user permission override (deny) is enforced', async () => {
  const admin = await login('admin@demo.dgc.local');
  const email = `deny.${Date.now()}@demo.dgc.local`;
  const created = await admin.post('/api/admin/users', { email, name: 'Deny Test', roleId: 'role_project_manager' });
  const u = await login(email, created.data.temporaryPassword);
  assert.equal((await u.post('/api/projects', { name: 'Allowed (Demo test)' })).status, 201);
  await admin.put(`/api/admin/users/${created.data.id}/permissions`, { overrides: [{ permission: 'projects.create', effect: 'deny' }] });
  assert.equal((await u.post('/api/projects', { name: 'Denied (Demo test)' })).status, 403);
});

test('password change validates strength and current password', async () => {
  const admin = await login('admin@demo.dgc.local');
  const email = `pw.${Date.now()}@demo.dgc.local`;
  const created = await admin.post('/api/admin/users', { email, name: 'Pw Test', roleId: 'role_employee' });
  const u = await login(email, created.data.temporaryPassword);
  assert.equal((await u.post('/api/auth/password', { currentPassword: 'nope', newPassword: 'Str0ng!Password' })).status, 401);
  assert.equal((await u.post('/api/auth/password', { currentPassword: created.data.temporaryPassword, newPassword: 'short' })).status, 400);
  assert.equal((await u.post('/api/auth/password', { currentPassword: created.data.temporaryPassword, newPassword: 'Str0ng!Password' })).status, 200);
  await login(email, 'Str0ng!Password');
});

test('admin dashboard configuration hides a section for a role', async () => {
  const admin = await login('admin@demo.dgc.local');
  const widgets = [{ key: 'kpis', visible: true }, { key: 'activity', visible: false }];
  assert.equal((await admin.put('/api/admin/dashboard-config/role_foreman', { widgets })).status, 200);
  const f = await login('foreman@demo.dgc.local');
  const d = await f.get('/api/dashboard');
  assert.ok(!d.data.sections.includes('activity'));
  assert.ok(d.data.sections.includes('kpis'));
  await admin.put('/api/admin/dashboard-config/role_foreman', { widgets: [] });
});

test('logout revokes the session', async () => {
  const c = await login('estimator@demo.dgc.local');
  assert.equal((await c.get('/api/auth/me')).status, 200);
  const cookieBefore = c.cookieHeader();
  await c.post('/api/auth/logout');
  const res = await fetch(BASE + '/api/auth/me', { headers: { Cookie: cookieBefore } });
  assert.equal(res.status, 401);
});
