import { DASHBOARD_WIDGETS, PERMISSIONS } from '@dgc/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useEffect, useState } from 'react';
import { get, put } from '../../lib/api';
import { Badge, Loading, Panel, errMsg, useToast } from '../../components/ui';
import { useRoles } from './Users';

interface Cfg {
  role_id: string;
  widget_key: string;
  visible: number;
}

export function DashboardConfigPage() {
  const roles = useRoles();
  const cfg = useQuery({ queryKey: ['dash-config'], queryFn: () => get<{ config: Cfg[] }>('/api/admin/dashboard-config') });
  const [roleId, setRoleId] = useState('');
  const [items, setItems] = useState<{ key: string; visible: boolean }[]>([]);
  const qc = useQueryClient();
  const toast = useToast();
  const role = roles.data?.items.find((r) => r.id === roleId) ?? roles.data?.items[0];

  useEffect(() => {
    if (!role || !cfg.data) return;
    const rows = cfg.data.config.filter((c) => c.role_id === role.id);
    const pos = new Map(rows.map((r, i) => [r.widget_key, i]));
    const list = DASHBOARD_WIDGETS.filter((w) => w.available).map((w) => ({ key: w.key, visible: rows.find((r) => r.widget_key === w.key)?.visible !== 0 }));
    list.sort((a, b) => (pos.get(a.key) ?? 999) - (pos.get(b.key) ?? 999));
    setItems(list);
  }, [role?.id, cfg.data]);

  if (!role || !cfg.data) return <Loading />;
  const move = (i: number, d: number) => {
    const n = [...items];
    const [x] = n.splice(i, 1);
    n.splice(i + d, 0, x);
    setItems(n);
  };
  async function save() {
    try {
      await put(`/api/admin/dashboard-config/${role!.id}`, { widgets: items });
      qc.invalidateQueries({ queryKey: ['dash-config'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast(`Dashboard saved for ${role!.name}`);
    } catch (e) {
      toast(errMsg(e), true);
    }
  }
  const upcoming = DASHBOARD_WIDGETS.filter((w) => !w.available);
  return (
    <div className="stack">
      <Panel
        title="Dashboard sections by role"
        actions={
          <div className="row">
            <select className="input" style={{ width: 220, height: 28 }} value={role.id} onChange={(e) => setRoleId(e.target.value)} aria-label="Role">
              {roles.data!.items.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <button className="btn btn-sm btn-primary" onClick={save}>
              Save
            </button>
          </div>
        }
        flush
      >
        <p className="small muted" style={{ padding: '10px 14px', margin: 0 }}>
          Choose which sections people with this role see and in what order. A section is still hidden if the person lacks the permission it needs.
        </p>
        <table className="table">
          <thead>
            <tr>
              <th style={{ width: 70 }}>Show</th>
              <th>Section</th>
              <th className="hide-sm">Requires</th>
              <th style={{ width: 90 }}>Order</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it, i) => {
              const w = DASHBOARD_WIDGETS.find((x) => x.key === it.key)!;
              const hasPerm = role.permissions.includes(w.permission);
              return (
                <tr key={it.key}>
                  <td>
                    <input type="checkbox" checked={it.visible} onChange={() => setItems(items.map((x) => (x.key === it.key ? { ...x, visible: !x.visible } : x)))} aria-label={`Show ${w.title}`} />
                  </td>
                  <td>{w.title}</td>
                  <td className="hide-sm small">
                    {PERMISSIONS[w.permission]} {!hasPerm && <Badge tone="warn">Role lacks this</Badge>}
                  </td>
                  <td>
                    <button className="btn btn-sm btn-ghost btn-icon" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">
                      <ArrowUp size={14} />
                    </button>
                    <button className="btn btn-sm btn-ghost btn-icon" disabled={i === items.length - 1} onClick={() => move(i, 1)} aria-label="Move down">
                      <ArrowDown size={14} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Panel>
      {upcoming.length > 0 && (
        <Panel title="Sections not yet available">
          <p className="small muted">These sections will appear here once their modules are completed:</p>
          <div className="row row-wrap">
            {upcoming.map((w) => (
              <Badge key={w.key}>
                {w.title} · Phase {w.phase}
              </Badge>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}
