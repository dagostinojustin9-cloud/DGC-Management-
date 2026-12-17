import { ALL_PERMISSIONS, PERMISSIONS, PERMISSION_GROUPS, type Permission } from '@dgc/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { get, patch, post, put } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDateTime } from '../../lib/format';
import { Badge, DemoBadge, Empty, Field, Loading, Modal, Panel, errMsg, useToast } from '../../components/ui';

export interface Role {
  id: string;
  key: string;
  name: string;
  description: string;
  is_system: number;
  permissions: Permission[];
  userCount: number;
}
interface UserRow {
  id: string;
  email: string;
  name: string;
  title: string | null;
  department: string | null;
  status: string;
  mfa_enabled: number;
  last_login_at: string | null;
  role_id: string;
  role_name: string;
  is_demo: number;
}

export function useRoles() {
  return useQuery({ queryKey: ['roles'], queryFn: () => get<{ items: Role[] }>('/api/admin/roles') });
}

function TempPasswordNotice({ email, password, onClose }: { email: string; password: string; onClose: () => void }) {
  return (
    <Modal title="Temporary password" onClose={onClose} footer={<button className="btn btn-primary" onClick={onClose}>Done</button>}>
      <p>
        Give this temporary password to the employee through a secure channel (in person or by phone). They must choose a new password the first time they sign in.
      </p>
      <dl className="dl">
        <dt>Email</dt>
        <dd>{email}</dd>
        <dt>Temporary password</dt>
        <dd>
          <code style={{ userSelect: 'all', fontSize: 15 }}>{password}</code>
        </dd>
      </dl>
      <p className="small muted" style={{ marginTop: 12 }}>
        This password is shown only once and is not stored in readable form.
      </p>
    </Modal>
  );
}

function UserModal({ user, roles, onClose }: { user: UserRow | null; roles: Role[]; onClose: (temp?: { email: string; password: string }) => void }) {
  const isNew = !user;
  const [v, setV] = useState({
    email: user?.email ?? '',
    name: user?.name ?? '',
    title: user?.title ?? '',
    department: user?.department ?? '',
    roleId: user?.role_id ?? roles.find((r) => r.key === 'employee')?.id ?? '',
  });
  const [err, setErr] = useState<string | null>(null);
  const { can } = useAuth();
  const qc = useQueryClient();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      if (isNew) {
        const r = await post<{ id: string; temporaryPassword: string | null }>('/api/admin/users', v);
        qc.invalidateQueries({ queryKey: ['admin-users'] });
        onClose(r.temporaryPassword ? { email: v.email, password: r.temporaryPassword } : undefined);
      } else {
        const payload: Record<string, unknown> = { email: v.email, name: v.name, title: v.title, department: v.department };
        if (v.roleId !== user!.role_id) payload.roleId = v.roleId;
        await patch(`/api/admin/users/${user!.id}`, payload);
        qc.invalidateQueries({ queryKey: ['admin-users'] });
        onClose();
      }
    } catch (e2) {
      setErr(errMsg(e2));
    }
  }
  const s = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <Modal
      title={isNew ? 'Create account' : `Edit ${user!.name}`}
      onClose={() => onClose()}
      footer={
        <>
          <button className="btn" onClick={() => onClose()}>
            Cancel
          </button>
          <button className="btn btn-primary" form="user-form">
            {isNew ? 'Create account' : 'Save'}
          </button>
        </>
      }
    >
      <form id="user-form" onSubmit={submit} className="form-grid">
        {err && <div className="alert alert-danger full">{err}</div>}
        <Field label="Full name" full>
          <input className="input" required value={v.name} onChange={s('name')} maxLength={120} />
        </Field>
        <Field label="Email" full>
          <input className="input" type="email" required value={v.email} onChange={s('email')} />
        </Field>
        <Field label="Job title">
          <input className="input" value={v.title} onChange={s('title')} />
        </Field>
        <Field label="Department">
          <input className="input" value={v.department} onChange={s('department')} />
        </Field>
        <Field label="Role" full hint={!can('admin.roles') && !isNew ? 'Changing roles requires the “Edit role and user permissions” permission.' : undefined}>
          <select className="input" value={v.roleId} onChange={s('roleId')} disabled={!isNew && !can('admin.roles')}>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </Field>
        {isNew && <p className="small muted full">A temporary password will be generated. The employee must change it at first sign-in.</p>}
      </form>
    </Modal>
  );
}

function OverridesModal({ user, roles, onClose }: { user: UserRow; roles: Role[]; onClose: () => void }) {
  const q = useQuery({ queryKey: ['overrides', user.id], queryFn: () => get<{ items: { permission: Permission; effect: 'allow' | 'deny' }[] }>(`/api/admin/users/${user.id}/permissions`) });
  const [state, setState] = useState<Record<string, 'allow' | 'deny' | ''> | null>(null);
  const toast = useToast();
  const role = roles.find((r) => r.id === user.role_id);
  const current = state ?? Object.fromEntries((q.data?.items ?? []).map((o) => [o.permission, o.effect]));
  async function save() {
    try {
      const overrides = Object.entries(current)
        .filter(([, e]) => e)
        .map(([permission, effect]) => ({ permission, effect }));
      await put(`/api/admin/users/${user.id}/permissions`, { overrides });
      toast('Individual permissions saved');
      onClose();
    } catch (e) {
      toast(errMsg(e), true);
    }
  }
  return (
    <Modal
      wide
      title={`Individual permissions — ${user.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save}>
            Save
          </button>
        </>
      }
    >
      {q.isLoading ? (
        <Loading />
      ) : (
        <>
          <p className="small muted">
            Role: <strong>{role?.name}</strong>. Use “Allow” or “Deny” to override the role for this person only. “Role default” follows the role.
          </p>
          <div style={{ maxHeight: '55vh', overflowY: 'auto' }}>
            {PERMISSION_GROUPS.map((g) => (
              <div key={g.label} style={{ marginBottom: 12 }}>
                <h3 style={{ margin: '8px 0' }}>{g.label}</h3>
                <table className="table">
                  <tbody>
                    {ALL_PERMISSIONS.filter((p) => g.prefix.some((x) => p.startsWith(x))).map((p) => {
                      const inRole = role?.permissions.includes(p);
                      return (
                        <tr key={p}>
                          <td>
                            {PERMISSIONS[p]}
                            <div className="small muted mono">{p}</div>
                          </td>
                          <td className="nowrap">{inRole ? <Badge tone="ok">Role: yes</Badge> : <Badge>Role: no</Badge>}</td>
                          <td style={{ width: 150 }}>
                            <select
                              className="input"
                              style={{ height: 28 }}
                              value={current[p] ?? ''}
                              onChange={(e) => setState({ ...current, [p]: e.target.value as 'allow' | 'deny' | '' })}
                              aria-label={`Override for ${p}`}
                            >
                              <option value="">Role default</option>
                              <option value="allow">Allow</option>
                              <option value="deny">Deny</option>
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

export function UsersPage() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const users = useQuery({
    queryKey: ['admin-users', search, status],
    queryFn: () => get<{ items: UserRow[]; total: number }>(`/api/admin/users?pageSize=200&q=${encodeURIComponent(search)}&status=${status}`),
  });
  const roles = useRoles();
  const { can, me } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<UserRow | null | undefined>(undefined);
  const [overrides, setOverrides] = useState<UserRow | null>(null);
  const [temp, setTemp] = useState<{ email: string; password: string } | null>(null);

  async function act(u: UserRow, action: 'deactivate' | 'activate' | 'reset' | 'mfa' | 'signout') {
    const confirmText: Record<string, string> = {
      deactivate: `Deactivate ${u.name}? They will be signed out immediately.`,
      reset: `Reset the password for ${u.name}? A temporary password will be generated and they will be signed out.`,
      mfa: `Reset two-step verification for ${u.name}? They will need to set it up again.`,
      signout: `Sign ${u.name} out of every device?`,
    };
    if (confirmText[action] && !confirm(confirmText[action])) return;
    try {
      if (action === 'deactivate' || action === 'activate') await patch(`/api/admin/users/${u.id}`, { status: action === 'deactivate' ? 'inactive' : 'active' });
      if (action === 'reset') {
        const r = await post<{ temporaryPassword: string }>(`/api/admin/users/${u.id}/reset-password`);
        setTemp({ email: u.email, password: r.temporaryPassword });
      }
      if (action === 'mfa') await post(`/api/admin/users/${u.id}/reset-mfa`);
      if (action === 'signout') await post(`/api/admin/users/${u.id}/sessions/revoke`);
      qc.invalidateQueries({ queryKey: ['admin-users'] });
      if (action !== 'reset') toast('Done');
    } catch (e) {
      toast(errMsg(e), true);
    }
  }

  return (
    <Panel
      title={`Accounts${users.data ? ` (${users.data.total})` : ''}`}
      flush
      actions={
        <button className="btn btn-sm btn-primary" onClick={() => setEditing(null)} disabled={!roles.data}>
          <Plus size={14} /> Create account
        </button>
      }
    >
      <div className="row row-wrap" style={{ padding: 12, borderBottom: '1px solid var(--border)' }}>
        <form onSubmit={(e) => (e.preventDefault(), setSearch(q))} style={{ flex: 1, maxWidth: 340 }}>
          <input className="input" placeholder="Search name, email or title" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search accounts" />
        </form>
        <select className="input" style={{ width: 160 }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
        </select>
      </div>
      {users.isLoading && <Loading />}
      {users.data && !users.data.items.length && <Empty title="No accounts match" />}
      {users.data && users.data.items.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Role</th>
                <th>Status</th>
                <th className="hide-sm">2-step</th>
                <th className="hide-sm">Last sign-in</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.data.items.map((u) => (
                <tr key={u.id}>
                  <td>
                    <div className="row">
                      <span style={{ fontWeight: 500 }}>{u.name}</span>
                      <DemoBadge show={u.is_demo} />
                    </div>
                    <div className="small muted">
                      {u.email}
                      {u.title && ` · ${u.title}`}
                    </div>
                  </td>
                  <td>{u.role_name}</td>
                  <td>{u.status === 'active' ? <Badge tone="ok">Active</Badge> : <Badge>Inactive</Badge>}</td>
                  <td className="hide-sm">{u.mfa_enabled ? <Badge tone="ok">On</Badge> : <span className="muted small">Off</span>}</td>
                  <td className="hide-sm small nowrap">{fmtDateTime(u.last_login_at)}</td>
                  <td className="right">
                    <select
                      className="input"
                      style={{ height: 28, width: 150 }}
                      value=""
                      aria-label={`Actions for ${u.name}`}
                      onChange={(e) => {
                        const a = e.target.value;
                        e.target.value = '';
                        if (a === 'edit') setEditing(u);
                        else if (a === 'perms') setOverrides(u);
                        else if (a) act(u, a as 'deactivate');
                      }}
                    >
                      <option value="">Actions…</option>
                      <option value="edit">Edit details</option>
                      {can('admin.roles') && <option value="perms">Individual permissions</option>}
                      <option value="reset">Reset password</option>
                      {u.mfa_enabled ? <option value="mfa">Reset 2-step verification</option> : null}
                      <option value="signout">Sign out everywhere</option>
                      {u.id !== me?.user.id && (u.status === 'active' ? <option value="deactivate">Deactivate</option> : <option value="activate">Activate</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing !== undefined && roles.data && (
        <UserModal
          user={editing}
          roles={roles.data.items}
          onClose={(t) => {
            setEditing(undefined);
            if (t) setTemp(t);
          }}
        />
      )}
      {overrides && roles.data && <OverridesModal user={overrides} roles={roles.data.items} onClose={() => setOverrides(null)} />}
      {temp && <TempPasswordNotice {...temp} onClose={() => setTemp(null)} />}
      <div className="small muted row" style={{ padding: 12, borderTop: '1px solid var(--border)' }}>
        <KeyRound size={14} /> Passwords are stored only as salted PBKDF2 hashes. Administrators can reset a password but can never see it.
      </div>
    </Panel>
  );
}
