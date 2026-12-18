import { ALL_PERMISSIONS, DASHBOARD_WIDGETS, type Permission } from '@dgc/shared';
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { auditStmt } from '../lib/audit';
import { requirePerm } from '../lib/authz';
import { hashPassword, randomToken, validatePasswordStrength } from '../lib/crypto';
import { channelProblem, compose, deliveryConfig, sendOne, toE164 } from '../lib/delivery';
import { DEFAULT_SETTINGS, getSettings } from '../lib/settings';
import { HttpError, clampInt, clientIp, newId, nowIso } from '../lib/util';
import { body, optText, z } from '../lib/validate';

export const adminRoutes = new Hono<AppEnv>();

// ---------------------------------------------------------------- Users

adminRoutes.get('/users', async (c) => {
  requirePerm(c.get('user'), 'admin.users');
  const q = (c.req.query('q') ?? '').trim().slice(0, 100);
  const status = c.req.query('status');
  const page = clampInt(c.req.query('page'), 1, 10_000, 1);
  const pageSize = clampInt(c.req.query('pageSize'), 1, 200, 50);
  const where: string[] = [];
  const binds: unknown[] = [];
  if (q) {
    where.push('(u.name LIKE ? OR u.email LIKE ? OR u.title LIKE ?)');
    binds.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (status && ['active', 'inactive', 'invited'].includes(status)) {
    where.push('u.status = ?');
    binds.push(status);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows, total] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT u.id, u.email, u.name, u.title, u.department, u.status, u.mfa_enabled, u.last_login_at, u.is_demo,
              u.role_id, r.name AS role_name, r.key AS role_key, u.subcontractor_id, u.created_at
         FROM users u JOIN roles r ON r.id = u.role_id ${w}
        ORDER BY u.name LIMIT ? OFFSET ?`,
    ).bind(...binds, pageSize, (page - 1) * pageSize),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM users u ${w}`).bind(...binds),
  ]);
  return c.json({ items: rows.results, total: (total.results[0] as { n: number }).n, page, pageSize });
});

const userInput = z.object({
  email: z.string().email().max(254),
  name: z.string().min(1).max(120),
  title: optText(120),
  department: optText(120),
  phone: optText(40),
  roleId: z.string().min(1).max(64),
  subcontractorId: z.string().max(64).nullable().optional(),
});

adminRoutes.post('/users', async (c) => {
  const actor = c.get('user');
  requirePerm(actor, 'admin.users');
  const input = await body(c, userInput.extend({ password: z.string().max(256).optional() }));
  const db = c.env.DB;
  const role = await db.prepare('SELECT id, key FROM roles WHERE id = ?').bind(input.roleId).first<{ id: string; key: string }>();
  if (!role) throw new HttpError(400, 'Unknown role.');
  if ((role.key === 'owner' || role.key === 'administrator') && !actor.permissions.has('admin.roles')) {
    throw new HttpError(403, 'Only users who can manage roles can create administrators.');
  }
  // If no password is supplied, generate a temporary one the admin hands over securely.
  let tempPassword: string | null = null;
  let password = input.password;
  if (!password) {
    tempPassword = `Dgc-${randomToken(9)}`;
    password = tempPassword;
  } else {
    const weak = validatePasswordStrength(password);
    if (weak) throw new HttpError(400, weak);
  }
  const id = newId('usr');
  const exists = await db.prepare('SELECT 1 FROM users WHERE email = ?').bind(input.email.toLowerCase()).first();
  if (exists) throw new HttpError(409, 'An account with that email already exists.');
  await db.batch([
    db
      .prepare(
        `INSERT INTO users (id, email, name, title, department, phone, role_id, subcontractor_id, status, password_hash, must_change_password)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 1)`,
      )
      .bind(
        id,
        input.email.toLowerCase(),
        input.name,
        input.title ?? null,
        input.department ?? null,
        input.phone ?? null,
        input.roleId,
        input.subcontractorId ?? null,
        await hashPassword(password),
      ),
    auditStmt(db, {
      actorId: actor.id,
      action: 'user.create',
      entityType: 'user',
      entityId: id,
      summary: `${actor.name} created account for ${input.name}`,
      details: { email: input.email, roleId: input.roleId },
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ id, temporaryPassword: tempPassword }, 201);
});

adminRoutes.patch('/users/:id', async (c) => {
  const actor = c.get('user');
  requirePerm(actor, 'admin.users');
  const id = c.req.param('id');
  const input = await body(c, userInput.partial().extend({ status: z.enum(['active', 'inactive']).optional() }));
  const db = c.env.DB;
  const existing = await db
    .prepare('SELECT u.id, u.name, r.key AS role_key FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?')
    .bind(id)
    .first<{ id: string; name: string; role_key: string }>();
  if (!existing) throw new HttpError(404, 'User not found.');
  if (id === actor.id && input.status === 'inactive') throw new HttpError(400, 'You cannot deactivate your own account.');
  if (input.roleId) {
    requirePerm(actor, 'admin.roles');
    const role = await db.prepare('SELECT id FROM roles WHERE id = ?').bind(input.roleId).first();
    if (!role) throw new HttpError(400, 'Unknown role.');
  }
  if (existing.role_key === 'owner' && !actor.permissions.has('admin.roles')) {
    throw new HttpError(403, 'Only users who can manage roles can edit the company owner account.');
  }
  const map: Record<string, string> = {
    email: 'email',
    name: 'name',
    title: 'title',
    department: 'department',
    phone: 'phone',
    roleId: 'role_id',
    subcontractorId: 'subcontractor_id',
    status: 'status',
  };
  const sets: string[] = [];
  const binds: unknown[] = [];
  for (const [k, col] of Object.entries(map)) {
    if (k in input) {
      sets.push(`${col} = ?`);
      const v = (input as Record<string, unknown>)[k];
      binds.push(k === 'email' && typeof v === 'string' ? v.toLowerCase() : v ?? null);
    }
  }
  if (!sets.length) return c.json({ ok: true });
  sets.push('updated_at = ?');
  binds.push(nowIso());
  const stmts = [
    db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...binds, id),
    auditStmt(db, {
      actorId: actor.id,
      action: input.status === 'inactive' ? 'user.deactivate' : input.status === 'active' ? 'user.activate' : 'user.update',
      entityType: 'user',
      entityId: id,
      summary:
        input.status === 'inactive'
          ? `${actor.name} deactivated ${existing.name}`
          : input.status === 'active'
            ? `${actor.name} activated ${existing.name}`
            : `${actor.name} updated ${existing.name}'s account`,
      details: input,
      ip: clientIp(c.req.raw),
    }),
  ];
  // Deactivation ends every session immediately.
  if (input.status === 'inactive') {
    stmts.push(db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(nowIso(), id));
  }
  await db.batch(stmts);
  return c.json({ ok: true });
});

adminRoutes.post('/users/:id/reset-password', async (c) => {
  const actor = c.get('user');
  requirePerm(actor, 'admin.users');
  const id = c.req.param('id');
  const db = c.env.DB;
  const u = await db.prepare('SELECT name FROM users WHERE id = ?').bind(id).first<{ name: string }>();
  if (!u) throw new HttpError(404, 'User not found.');
  const temp = `Dgc-${randomToken(9)}`;
  await db.batch([
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, failed_logins = 0, locked_until = NULL WHERE id = ?').bind(await hashPassword(temp), id),
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(nowIso(), id),
    auditStmt(db, {
      actorId: actor.id,
      action: 'user.password_reset',
      entityType: 'user',
      entityId: id,
      summary: `${actor.name} reset the password for ${u.name}`,
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ temporaryPassword: temp });
});

adminRoutes.post('/users/:id/reset-mfa', async (c) => {
  const actor = c.get('user');
  requirePerm(actor, 'admin.users');
  const id = c.req.param('id');
  const db = c.env.DB;
  const u = await db.prepare('SELECT name FROM users WHERE id = ?').bind(id).first<{ name: string }>();
  if (!u) throw new HttpError(404, 'User not found.');
  await db.batch([
    db.prepare('UPDATE users SET mfa_enabled = 0, mfa_secret = NULL WHERE id = ?').bind(id),
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(nowIso(), id),
    auditStmt(db, {
      actorId: actor.id,
      action: 'user.mfa_reset',
      entityType: 'user',
      entityId: id,
      summary: `${actor.name} reset multi-factor authentication for ${u.name}`,
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

adminRoutes.get('/users/:id/permissions', async (c) => {
  requirePerm(c.get('user'), 'admin.roles');
  const id = c.req.param('id');
  const rows = await c.env.DB.prepare('SELECT permission, effect FROM user_permission_overrides WHERE user_id = ?').bind(id).all();
  return c.json({ items: rows.results });
});

adminRoutes.put('/users/:id/permissions', async (c) => {
  const actor = c.get('user');
  requirePerm(actor, 'admin.roles');
  const id = c.req.param('id');
  const { overrides } = await body(
    c,
    z.object({
      overrides: z
        .array(z.object({ permission: z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]]), effect: z.enum(['allow', 'deny']) }))
        .max(ALL_PERMISSIONS.length),
    }),
  );
  const db = c.env.DB;
  const u = await db.prepare('SELECT name FROM users WHERE id = ?').bind(id).first<{ name: string }>();
  if (!u) throw new HttpError(404, 'User not found.');
  await db.batch([
    db.prepare('DELETE FROM user_permission_overrides WHERE user_id = ?').bind(id),
    ...overrides.map((o) =>
      db.prepare('INSERT INTO user_permission_overrides (user_id, permission, effect) VALUES (?, ?, ?)').bind(id, o.permission, o.effect),
    ),
    auditStmt(db, {
      actorId: actor.id,
      action: 'user.permissions_update',
      entityType: 'user',
      entityId: id,
      summary: `${actor.name} changed individual permissions for ${u.name}`,
      details: overrides,
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

adminRoutes.get('/users/:id/sessions', async (c) => {
  requirePerm(c.get('user'), 'admin.users');
  const rows = await c.env.DB.prepare(
    `SELECT substr(id,1,16) AS id, created_at, last_seen_at, ip, user_agent, client FROM sessions
      WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? AND idle_expires_at > ? ORDER BY last_seen_at DESC`,
  )
    .bind(c.req.param('id'), nowIso(), nowIso())
    .all();
  return c.json({ items: rows.results });
});

adminRoutes.post('/users/:id/sessions/revoke', async (c) => {
  const actor = c.get('user');
  requirePerm(actor, 'admin.users');
  const id = c.req.param('id');
  const db = c.env.DB;
  await db.batch([
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(nowIso(), id),
    auditStmt(db, {
      actorId: actor.id,
      action: 'user.sessions_revoke',
      entityType: 'user',
      entityId: id,
      summary: `${actor.name} signed out all sessions for a user`,
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Roles

adminRoutes.get('/roles', async (c) => {
  const user = c.get('user');
  if (!user.permissions.has('admin.roles') && !user.permissions.has('admin.users') && !user.permissions.has('dashboard.configure')) {
    throw new HttpError(403, 'You do not have permission to do that.');
  }
  const [roles, perms, counts] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT id, key, name, description, is_system FROM roles ORDER BY name'),
    c.env.DB.prepare('SELECT role_id, permission FROM role_permissions'),
    c.env.DB.prepare("SELECT role_id, COUNT(*) AS n FROM users WHERE status = 'active' GROUP BY role_id"),
  ]);
  const byRole = new Map<string, string[]>();
  for (const p of perms.results as { role_id: string; permission: string }[]) {
    if (!byRole.has(p.role_id)) byRole.set(p.role_id, []);
    byRole.get(p.role_id)!.push(p.permission);
  }
  const countMap = new Map((counts.results as { role_id: string; n: number }[]).map((r) => [r.role_id, r.n]));
  return c.json({
    items: (roles.results as { id: string }[]).map((r) => ({
      ...r,
      permissions: (byRole.get(r.id) ?? []).sort(),
      userCount: countMap.get(r.id) ?? 0,
    })),
  });
});

adminRoutes.put('/roles/:id/permissions', async (c) => {
  const actor = c.get('user');
  requirePerm(actor, 'admin.roles');
  const id = c.req.param('id');
  const { permissions } = await body(
    c,
    z.object({ permissions: z.array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]])).max(ALL_PERMISSIONS.length) }),
  );
  const db = c.env.DB;
  const role = await db.prepare('SELECT key, name FROM roles WHERE id = ?').bind(id).first<{ key: string; name: string }>();
  if (!role) throw new HttpError(404, 'Role not found.');
  if (role.key === 'owner') throw new HttpError(400, 'The Company Owner role always has every permission.');
  // Prevent an administrator from locking everyone out of role management.
  if (actor.roleId === id && !permissions.includes('admin.roles')) {
    throw new HttpError(400, 'You cannot remove role management from your own role.');
  }
  const unique = Array.from(new Set(permissions));
  await db.batch([
    db.prepare('DELETE FROM role_permissions WHERE role_id = ?').bind(id),
    ...unique.map((p) => db.prepare('INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)').bind(id, p)),
    auditStmt(db, {
      actorId: actor.id,
      action: 'role.permissions_update',
      entityType: 'role',
      entityId: id,
      summary: `${actor.name} updated permissions for the ${role.name} role`,
      details: { count: unique.length },
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Dashboard configuration

adminRoutes.get('/dashboard-config', async (c) => {
  requirePerm(c.get('user'), 'dashboard.configure');
  const rows = await c.env.DB.prepare('SELECT role_id, widget_key, visible FROM dashboard_role_widgets').all();
  return c.json({ widgets: DASHBOARD_WIDGETS, config: rows.results });
});

adminRoutes.put('/dashboard-config/:roleId', async (c) => {
  const actor = c.get('user');
  requirePerm(actor, 'dashboard.configure');
  const roleId = c.req.param('roleId');
  const keys = DASHBOARD_WIDGETS.map((w) => w.key) as [string, ...string[]];
  const { widgets } = await body(c, z.object({ widgets: z.array(z.object({ key: z.enum(keys), visible: z.boolean() })) }));
  const db = c.env.DB;
  const role = await db.prepare('SELECT name FROM roles WHERE id = ?').bind(roleId).first<{ name: string }>();
  if (!role) throw new HttpError(404, 'Role not found.');
  await db.batch([
    db.prepare('DELETE FROM dashboard_role_widgets WHERE role_id = ?').bind(roleId),
    ...widgets.map((w, i) =>
      db.prepare('INSERT INTO dashboard_role_widgets (role_id, widget_key, visible, position) VALUES (?, ?, ?, ?)').bind(roleId, w.key, w.visible ? 1 : 0, i),
    ),
    auditStmt(db, {
      actorId: actor.id,
      action: 'dashboard.configure',
      entityType: 'role',
      entityId: roleId,
      summary: `${actor.name} changed dashboard sections for ${role.name}`,
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Audit & login history

adminRoutes.get('/audit', async (c) => {
  requirePerm(c.get('user'), 'admin.audit');
  const page = clampInt(c.req.query('page'), 1, 100_000, 1);
  const pageSize = clampInt(c.req.query('pageSize'), 1, 200, 50);
  const q = (c.req.query('q') ?? '').trim().slice(0, 100);
  const action = (c.req.query('action') ?? '').trim().slice(0, 60);
  const where: string[] = [];
  const binds: unknown[] = [];
  if (q) {
    where.push('a.summary LIKE ?');
    binds.push(`%${q}%`);
  }
  if (action) {
    where.push('a.action LIKE ?');
    binds.push(`${action}%`);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows, total] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT a.id, a.action, a.entity_type, a.entity_id, a.project_id, a.summary, a.details, a.ip, a.created_at, u.name AS actor_name
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ${w}
        ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
    ).bind(...binds, pageSize, (page - 1) * pageSize),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_log a ${w}`).bind(...binds),
  ]);
  return c.json({ items: rows.results, total: (total.results[0] as { n: number }).n, page, pageSize });
});

adminRoutes.get('/login-history', async (c) => {
  requirePerm(c.get('user'), 'admin.audit');
  const page = clampInt(c.req.query('page'), 1, 100_000, 1);
  const pageSize = clampInt(c.req.query('pageSize'), 1, 200, 50);
  const failedOnly = c.req.query('failed') === '1';
  const w = failedOnly ? 'WHERE l.success = 0' : '';
  const [rows, total] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT l.id, l.email, l.success, l.reason, l.ip, l.user_agent, l.created_at, u.name AS user_name
         FROM login_history l LEFT JOIN users u ON u.id = l.user_id ${w}
        ORDER BY l.created_at DESC LIMIT ? OFFSET ?`,
    ).bind(pageSize, (page - 1) * pageSize),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM login_history l ${w}`),
  ]);
  return c.json({ items: rows.results, total: (total.results[0] as { n: number }).n, page, pageSize });
});

// ---------------------------------------------------------------- Settings

const SETTING_SCHEMAS: Record<string, z.ZodTypeAny> = {
  'company.name': z.string().min(1).max(200),
  'company.short_name': z.string().min(1).max(20),
  'company.address': z.string().max(300),
  'company.phone': z.string().max(40),
  'company.timezone': z.string().max(64).refine((tz) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown time zone'),
  'timecards.daily_ot_hours': z.number().min(0).max(24),
  'timecards.weekly_ot_hours': z.number().min(0).max(168),
  'timecards.geofence_meters': z.number().int().min(50).max(50000),
  'timecards.require_location': z.boolean(),
  'timecards.require_cost_code': z.boolean(),
  'app.public_url': z.string().max(200).refine((u) => u === '' || /^https?:\/\/[^\s/]+(\/.*)?$/.test(u), 'Must be a web address'),
  'notify.email_provider': z.enum(['none', 'resend', 'webhook']),
  'notify.sms_provider': z.enum(['none', 'twilio', 'webhook']),
  'notify.email_from': z.string().max(200),
  'notify.sms_from': z.string().max(40),
  'notify.webhook_url': z.string().max(500).refine((u) => u === '' || /^https?:\/\//.test(u), 'Must be a web address'),
  'notify.include_details': z.boolean(),
  'branding.primary_color': z.string().regex(/^#[0-9a-fA-F]{6}$/),
  'security.mfa_required_roles': z.array(z.string().max(40)).max(20),
  'security.session_idle_minutes': z.number().int().min(15).max(1440),
  'ai.enabled': z.boolean(),
  'ai.allow_external_provider': z.boolean(),
  'ai.provider': z.enum(['openai', 'anthropic', 'openai_compatible']),
  'ai.model': z.string().trim().max(100).regex(/^[A-Za-z0-9._:\-\/]*$/, 'Letters, digits and . _ : - / only'),
  'ai.base_url': z.string().trim().max(300).refine((u) => u === '' || /^https?:\/\/[^\s]+$/.test(u), 'Must be a web address'),
  'ai.daily_limit': z.number().int().min(1).max(1000),
  'weather.enabled': z.boolean(),
};

adminRoutes.get('/settings', async (c) => {
  requirePerm(c.get('user'), 'admin.settings');
  return c.json({ settings: await getSettings(c.env.DB) });
});

adminRoutes.put('/settings', async (c) => {
  const actor = c.get('user');
  requirePerm(actor, 'admin.settings');
  const input = await body(c, z.record(z.string(), z.unknown()));
  const db = c.env.DB;
  const stmts: D1PreparedStatement[] = [];
  for (const [k, v] of Object.entries(input)) {
    const schema = SETTING_SCHEMAS[k];
    if (!schema || !(k in DEFAULT_SETTINGS)) throw new HttpError(400, `Unknown setting: ${k}`);
    const r = schema.safeParse(v);
    if (!r.success) throw new HttpError(400, `Invalid value for ${k}`);
    stmts.push(
      db
        .prepare(
          'INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by',
        )
        .bind(k, JSON.stringify(r.data), nowIso(), actor.id),
    );
  }
  stmts.push(
    auditStmt(db, {
      actorId: actor.id,
      action: 'settings.update',
      entityType: 'settings',
      summary: `${actor.name} updated company settings`,
      details: Object.keys(input),
      ip: clientIp(c.req.raw),
    }),
  );
  await db.batch(stmts);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- System health & storage

adminRoutes.get('/system', async (c) => {
  requirePerm(c.get('user'), 'admin.system');
  const db = c.env.DB;
  const started = Date.now();
  const [users, sessions, projects, audit] = await db.batch([
    db.prepare("SELECT COUNT(*) AS n, SUM(status='active') AS active FROM users"),
    db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE revoked_at IS NULL AND expires_at > ? AND idle_expires_at > ?').bind(nowIso(), nowIso()),
    db.prepare('SELECT COUNT(*) AS n FROM projects'),
    db.prepare('SELECT COUNT(*) AS n FROM audit_log'),
  ]);
  const dbLatencyMs = Date.now() - started;

  // Storage usage: tally objects in R2 by top-level prefix (bounded scan).
  const storage: Record<string, { objects: number; bytes: number }> = {};
  let scanned = 0;
  let truncated = false;
  let cursor: string | undefined;
  let r2ok = true;
  try {
    do {
      const list = await c.env.FILES.list({ cursor, limit: 1000 });
      for (const o of list.objects) {
        const prefix = o.key.split('/')[0] || 'other';
        storage[prefix] ??= { objects: 0, bytes: 0 };
        storage[prefix].objects++;
        storage[prefix].bytes += o.size;
      }
      scanned += list.objects.length;
      cursor = list.truncated ? list.cursor : undefined;
      if (scanned >= 10_000 && cursor) {
        truncated = true;
        break;
      }
    } while (cursor);
  } catch {
    r2ok = false;
  }

  const first = <T>(r: D1Result) => r.results[0] as T;
  return c.json({
    status: r2ok ? 'ok' : 'degraded',
    checkedAt: nowIso(),
    environment: c.env.APP_ENV,
    database: { ok: true, latencyMs: dbLatencyMs },
    objectStorage: { ok: r2ok, scannedObjects: scanned, truncated, byPrefix: storage },
    counts: {
      users: first<{ n: number }>(users).n,
      activeUsers: first<{ active: number }>(users).active ?? 0,
      activeSessions: first<{ n: number }>(sessions).n,
      projects: first<{ n: number }>(projects).n,
      auditEntries: first<{ n: number }>(audit).n,
    },
    configuration: {
      encryptionKey: !!c.env.ENCRYPTION_KEY,
      entraSso: !!(c.env.ENTRA_TENANT_ID && c.env.ENTRA_CLIENT_ID),
      aiProviderKey: !!c.env.AI_PROVIDER_API_KEY,
    },
  });
});

// ---- Email / text delivery ------------------------------------------------------------------

adminRoutes.get('/delivery', async (c) => {
  requirePerm(c.get('user'), 'admin.settings');
  const cfg = await deliveryConfig(c.env);
  const counts = await c.env.DB.prepare(
    "SELECT channel, status, COUNT(*) AS n FROM notification_outbox WHERE created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days') GROUP BY channel, status",
  ).all<{ channel: string; status: string; n: number }>();
  return c.json({
    email: { provider: cfg.emailProvider, problem: channelProblem(c.env, cfg, 'email') },
    sms: { provider: cfg.smsProvider, problem: channelProblem(c.env, cfg, 'sms') },
    secrets: {
      RESEND_API_KEY: !!c.env.RESEND_API_KEY,
      TWILIO_ACCOUNT_SID: !!c.env.TWILIO_ACCOUNT_SID,
      TWILIO_AUTH_TOKEN: !!c.env.TWILIO_AUTH_TOKEN,
      NOTIFY_WEBHOOK_SECRET: !!c.env.NOTIFY_WEBHOOK_SECRET,
      AI_PROVIDER_API_KEY: !!c.env.AI_PROVIDER_API_KEY,
    },
    lastWeek: counts.results,
  });
});

adminRoutes.get('/outbox', async (c) => {
  requirePerm(c.get('user'), 'admin.settings');
  const status = c.req.query('status');
  const where = status && ['sent', 'failed', 'not_configured'].includes(status) ? 'WHERE o.status = ?' : '';
  const stmt = c.env.DB.prepare(
    `SELECT o.id, o.channel, o.to_address, o.subject, o.body, o.status, o.provider, o.error, o.created_at, o.sent_at, u.name AS user_name
       FROM notification_outbox o LEFT JOIN users u ON u.id = o.user_id ${where} ORDER BY o.created_at DESC LIMIT 100`,
  );
  const rows = await (where ? stmt.bind(status) : stmt).all();
  return c.json({ items: rows.results });
});

adminRoutes.post('/delivery/test', async (c) => {
  const actor = c.get('user');
  requirePerm(actor, 'admin.settings');
  const input = await body(c, z.object({ channel: z.enum(['email', 'sms']), to: z.string().trim().max(200).optional() }));
  const me = await c.env.DB.prepare('SELECT email, mobile FROM users WHERE id = ?').bind(actor.id).first<{ email: string; mobile: string | null }>();
  let to: string | null;
  if (input.channel === 'email') {
    to = input.to || me?.email || null;
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new HttpError(400, 'Enter a valid email address.', 'validation');
  } else {
    to = toE164(input.to || me?.mobile);
    if (!to) throw new HttpError(400, 'Enter a valid mobile number.', 'validation');
  }
  const cfg = await deliveryConfig(c.env);
  const msg = compose(cfg, { title: 'Test message from DGC One', body: `Sent by ${actor.name} from Settings.`, link: '/' });
  const r = await sendOne(c.env, cfg, {
    channel: input.channel,
    to,
    subject: input.channel === 'email' ? msg.subject : null,
    body: input.channel === 'email' ? msg.email : msg.sms,
    notificationId: null,
    userId: actor.id,
  });
  await auditStmt(c.env.DB, {
    actorId: actor.id,
    action: 'delivery.test',
    entityType: 'settings',
    summary: `${actor.name} sent a test ${input.channel === 'email' ? 'email' : 'text'} (${r.status})`,
    ip: clientIp(c.req.raw),
  }).run();
  return c.json(r);
});
