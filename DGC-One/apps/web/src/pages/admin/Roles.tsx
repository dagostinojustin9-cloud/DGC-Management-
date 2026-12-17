import { ALL_PERMISSIONS, PERMISSIONS, PERMISSION_GROUPS, type Permission } from '@dgc/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { put } from '../../lib/api';
import { Badge, Loading, Panel, errMsg, useToast } from '../../components/ui';
import { useRoles } from './Users';

export function RolesPage() {
  const roles = useRoles();
  const [selected, setSelected] = useState<string | null>(null);
  const [perms, setPerms] = useState<Set<Permission>>(new Set());
  const [dirty, setDirty] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const role = roles.data?.items.find((r) => r.id === selected) ?? roles.data?.items[0];
  useEffect(() => {
    if (role) {
      setPerms(new Set(role.permissions));
      setDirty(false);
    }
  }, [role?.id, roles.data]);
  if (roles.isLoading || !role) return <Loading />;
  const locked = role.key === 'owner';
  const toggle = (p: Permission) => {
    const n = new Set(perms);
    if (n.has(p)) n.delete(p);
    else n.add(p);
    setPerms(n);
    setDirty(true);
  };
  async function save() {
    try {
      await put(`/api/admin/roles/${role!.id}/permissions`, { permissions: [...perms] });
      await qc.invalidateQueries({ queryKey: ['roles'] });
      qc.invalidateQueries({ queryKey: ['me'] });
      toast(`Permissions for ${role!.name} saved`);
    } catch (e) {
      toast(errMsg(e), true);
    }
  }
  return (
    <div className="grid" style={{ gridTemplateColumns: 'minmax(220px, 280px) 1fr' }}>
      <Panel title="Roles" flush>
        <ul className="list">
          {roles.data!.items.map((r) => (
            <li key={r.id} className="link" onClick={() => setSelected(r.id)} style={{ background: r.id === role.id ? 'var(--brand-tint)' : undefined }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 500 }}>{r.name}</div>
                <div className="small muted">{r.permissions.length} permissions</div>
              </div>
              <Badge>{r.userCount}</Badge>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel
        title={role.name}
        flush
        actions={
          !locked && (
            <button className="btn btn-sm btn-primary" disabled={!dirty} onClick={save}>
              Save changes
            </button>
          )
        }
      >
        <div style={{ padding: '10px 14px' }} className="small muted">
          {role.description} {locked && 'The Company Owner role always has every permission and cannot be changed.'} Permissions are enforced by the server for every request.
        </div>
        {PERMISSION_GROUPS.map((g) => (
          <div key={g.label}>
            <div className="nav-section" style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>{g.label}</div>
            <div style={{ padding: '4px 14px 10px', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 6 }}>
              {ALL_PERMISSIONS.filter((p) => g.prefix.some((x) => p.startsWith(x))).map((p) => (
                <label key={p} className="checkbox" title={p}>
                  <input type="checkbox" checked={perms.has(p)} disabled={locked} onChange={() => toggle(p)} />
                  {PERMISSIONS[p]}
                </label>
              ))}
            </div>
          </div>
        ))}
      </Panel>
    </div>
  );
}
