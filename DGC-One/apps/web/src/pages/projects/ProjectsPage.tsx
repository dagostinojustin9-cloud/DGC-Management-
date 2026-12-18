import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Plus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { PROJECT_STATUS_LABELS, type ProjectStatus } from '@dgc/shared';
import { get, post } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtMoney } from '../../lib/format';
import { Badge, DemoBadge, Empty, ErrorBox, Loading, PageHeader, Panel, Progress, useToast } from '../../components/ui';
import { ProjectFormModal } from './ProjectForm';

export interface ProjectRow {
  id: string;
  number: string | null;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  status: ProjectStatus;
  progress_percent: number;
  expected_progress: number | null;
  start_date: string | null;
  estimated_completion_date: string | null;
  budget_cents: number | null;
  project_manager_name: string | null;
  superintendent_name: string | null;
  member_count: number;
  is_demo: number;
  cover_photo_url: string | null;
}

export function statusTone(s: string): 'ok' | 'warn' | 'info' | undefined {
  return s === 'active' ? 'ok' : s === 'on_hold' ? 'warn' : s === 'planning' ? 'info' : undefined;
}

export default function ProjectsPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const [q, setQ] = useState(params.get('q') ?? '');
  const { can } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [creating, setCreating] = useState(() => params.get('new') === '1');

  const query = useQuery({
    queryKey: ['projects', status, params.get('q') ?? ''],
    queryFn: () => {
      const s = new URLSearchParams();
      if (status) s.set('status', status);
      if (params.get('q')) s.set('q', params.get('q')!);
      return get<{ items: ProjectRow[] }>(`/api/projects?${s}`);
    },
  });

  const create = useMutation({
    mutationFn: (v: object) => post<{ id: string }>('/api/projects', v),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['projects'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast('Project created');
      nav(`/projects/${r.id}`);
    },
  });

  const update = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };

  return (
    <div className="page">
      <PageHeader
        title="Projects"
        sub="Construction projects you have access to"
        actions={
          can('projects.create') && (
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              <Plus size={16} /> New project
            </button>
          )
        }
      />
      <Panel flush>
        <div className="row row-wrap" style={{ padding: 12, borderBottom: '1px solid var(--border)' }}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              update('q', q.trim());
            }}
            style={{ flex: 1, minWidth: 200, maxWidth: 360 }}
          >
            <input className="input" placeholder="Search by name, job number or address" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search projects" />
          </form>
          <select className="input" style={{ width: 180 }} value={status} onChange={(e) => update('status', e.target.value)} aria-label="Status filter">
            <option value="">All open projects</option>
            <option value="active">Active</option>
            <option value="planning">Planning</option>
            <option value="on_hold">On hold</option>
            <option value="completed">Completed</option>
            <option value="archived">Archived</option>
            <option value="all">Everything incl. archived</option>
          </select>
        </div>
        {query.isLoading && <Loading />}
        {query.error && <div style={{ padding: 12 }}><ErrorBox error={query.error} /></div>}
        {query.data && query.data.items.length === 0 && <Empty icon={<Building2 size={24} />} title="No projects found" />}
        {query.data && query.data.items.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Status</th>
                  <th className="hide-sm">Project manager</th>
                  <th className="hide-sm">Superintendent</th>
                  <th style={{ width: 180 }}>Progress</th>
                  <th className="hide-sm">Completion</th>
                  {can('projects.view_budget') && <th className="hide-sm right">Budget</th>}
                </tr>
              </thead>
              <tbody>
                {query.data.items.map((p) => {
                  const behind = p.status === 'active' && p.expected_progress != null && p.progress_percent + 10 < p.expected_progress;
                  return (
                    <tr key={p.id} className="clickable" onClick={() => nav(`/projects/${p.id}`)}>
                      <td>
                        <div className="row">
                          <span style={{ fontWeight: 500 }}>{p.name}</span>
                          <DemoBadge show={p.is_demo} />
                        </div>
                        <div className="small muted">
                          {[p.number, [p.address, p.city, p.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
                        </div>
                      </td>
                      <td>
                        <Badge tone={statusTone(p.status)}>{PROJECT_STATUS_LABELS[p.status]}</Badge>
                      </td>
                      <td className="hide-sm">{p.project_manager_name ?? '—'}</td>
                      <td className="hide-sm">{p.superintendent_name ?? '—'}</td>
                      <td>
                        <div className="row">
                          <div style={{ flex: 1 }}>
                            <Progress value={p.progress_percent} expected={p.expected_progress} behind={behind} />
                          </div>
                          <span className="small">{Math.round(p.progress_percent)}%</span>
                        </div>
                      </td>
                      <td className="hide-sm nowrap">{fmtDate(p.estimated_completion_date)}</td>
                      {can('projects.view_budget') && <td className="hide-sm right nowrap">{fmtMoney(p.budget_cents)}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {creating && (
        <ProjectFormModal
          title="New project"
          initial={{ name: '', status: 'planning', progressPercent: 0 }}
          onClose={() => setCreating(false)}
          onSubmit={async (v) => {
            await create.mutateAsync(v);
            setCreating(false);
          }}
        />
      )}
    </div>
  );
}
