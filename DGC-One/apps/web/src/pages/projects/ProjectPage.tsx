import { PROJECT_ROLES, PROJECT_STATUS_LABELS, type Permission, type ProjectStatus } from '@dgc/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Pencil, Plus, Sparkles, Trash2, UserPlus } from 'lucide-react';
import { ContactActions } from '../../components/Contact';
import { Suspense, useState } from 'react';
import { Link, NavLink, Route, Routes, useParams } from 'react-router-dom';
import { del, get, patch, post, put } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { fmtDate, fmtMoney, timeAgo } from '../../lib/format';
import { Badge, DemoBadge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Panel, Progress, errMsg, useToast } from '../../components/ui';
import { ProjectFormModal, usePeople } from './ProjectForm';
import { statusTone } from './ProjectsPage';
import { ScheduleTab, type Milestone } from './Schedule';
import { PROJECT_TABS } from './tabs';

export interface ProjectContact {
  id: string;
  name: string;
  company: string | null;
  role: string;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  notes: string | null;
  is_demo: number;
}

export const CONTACT_ROLES: Record<string, string> = {
  owner: "Owner / owner's rep",
  architect: 'Architect',
  engineer: 'Engineer',
  inspector: 'Inspector',
  supplier: 'Supplier',
  consultant: 'Consultant',
  utility: 'Utility',
  other: 'Other',
};

export interface ProjectDetail {
  project: {
    id: string;
    number: string | null;
    name: string;
    description: string | null;
    address: string | null;
    city: string | null;
    state: string | null;
    zip: string | null;
    latitude: number | null;
    longitude: number | null;
    client_name: string | null;
    project_manager_id: string | null;
    superintendent_id: string | null;
    project_manager_name: string | null;
    superintendent_name: string | null;
    start_date: string | null;
    estimated_completion_date: string | null;
    budget_cents: number | null;
    status: ProjectStatus;
    progress_percent: number;
    expected_progress: number | null;
    is_demo: number;
    cover_photo_url: string | null;
    created_at: string;
  };
  members: { id: string; name: string; title: string | null; email: string; phone: string | null; mobile: string | null; project_role: string; company_role: string }[];
  subcontractors: { id: string; company_name: string; trade: string | null; contact_name: string | null; phone: string | null; email: string | null; scope: string | null; start_date: string | null; end_date: string | null }[];
  contacts: ProjectContact[];
  milestones: Milestone[];
  taskCounts: { tasks: number; tasks_done: number | null; tasks_overdue: number | null };
  access: { projectRole: string | null; member: boolean; permissions: Permission[] };
}


function Overview({ data }: { data: ProjectDetail }) {
  const p = data.project;
  const can = (x: Permission) => data.access.permissions.includes(x);
  const activity = useQuery({ queryKey: ['project-activity', p.id], queryFn: () => get<{ items: { id: string; summary: string; created_at: string }[] }>(`/api/projects/${p.id}/activity?limit=10`) });
  const behind = p.status === 'active' && p.expected_progress != null && p.progress_percent + 10 < p.expected_progress;
  return (
    <div className="grid grid-2">
      <Panel title="Project information">
        <dl className="dl">
          <dt>Job number</dt>
          <dd>{p.number ?? '—'}</dd>
          <dt>Client</dt>
          <dd>{p.client_name ?? '—'}</dd>
          <dt>Address</dt>
          <dd>{[p.address, [p.city, p.state].filter(Boolean).join(', '), p.zip].filter(Boolean).join(' ') || '—'}</dd>
          <dt>Project manager</dt>
          <dd>{p.project_manager_name ?? '—'}</dd>
          <dt>Superintendent</dt>
          <dd>{p.superintendent_name ?? '—'}</dd>
          <dt>Start date</dt>
          <dd>{fmtDate(p.start_date)}</dd>
          <dt>Estimated completion</dt>
          <dd>{fmtDate(p.estimated_completion_date)}</dd>
          {can('projects.view_budget') && (
            <>
              <dt>Budget</dt>
              <dd>{fmtMoney(p.budget_cents)}</dd>
            </>
          )}
          <dt>Coordinates</dt>
          <dd>{p.latitude != null && p.longitude != null ? `${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}` : '—'}</dd>
        </dl>
        {p.description && <p style={{ marginTop: 12 }}>{p.description}</p>}
      </Panel>
      <div className="stack">
        <Panel title="Progress">
          <div className="row" style={{ marginBottom: 8 }}>
            <div style={{ flex: 1 }}>
              <Progress value={p.progress_percent} expected={p.expected_progress} behind={behind} />
            </div>
            <strong>{Math.round(p.progress_percent)}%</strong>
          </div>
          <div className="small muted">
            Planned for today: {p.expected_progress ?? '—'}% (linear between start and estimated completion).{' '}
            {behind && <Badge tone="danger">Behind schedule</Badge>}
          </div>
          <div className="grid grid-3" style={{ marginTop: 12, gap: 8 }}>
            <div>
              <div className="small muted">Tasks</div>
              <div style={{ fontSize: 18, fontWeight: 600 }}>{data.taskCounts.tasks}</div>
            </div>
            <div>
              <div className="small muted">Completed</div>
              <div style={{ fontSize: 18, fontWeight: 600 }}>{data.taskCounts.tasks_done ?? 0}</div>
            </div>
            <div>
              <div className="small muted">Overdue</div>
              <div style={{ fontSize: 18, fontWeight: 600, color: data.taskCounts.tasks_overdue ? 'var(--danger)' : undefined }}>{data.taskCounts.tasks_overdue ?? 0}</div>
            </div>
          </div>
          <div style={{ marginTop: 12 }}>
            <Link to="schedule">Open schedule →</Link>
          </div>
        </Panel>
        <Panel title="Recent activity" flush>
          {!activity.data?.items.length ? (
            <Empty title="No activity yet" />
          ) : (
            <ul className="list">
              {activity.data.items.map((a) => (
                <li key={a.id}>
                  <div style={{ flex: 1 }}>
                    <div>{a.summary}</div>
                    <div className="small muted">{timeAgo(a.created_at)}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

function Team({ data }: { data: ProjectDetail }) {
  const p = data.project;
  const canManage = data.access.permissions.includes('projects.manage_members');
  const qc = useQueryClient();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['project', p.id] });
  const setRole = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: string }) => put(`/api/projects/${p.id}/members/${userId}`, { projectRole: role }),
    onSuccess: () => (refresh(), toast('Project role updated')),
    onError: (e) => toast(errMsg(e), true),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => del(`/api/projects/${p.id}/members/${userId}`),
    onSuccess: () => (refresh(), toast('Removed from project')),
    onError: (e) => toast(errMsg(e), true),
  });
  return (
    <div className="stack">
      <Panel
        title={`Assigned employees (${data.members.length})`}
        flush
        actions={
          canManage && (
            <button className="btn btn-sm btn-primary" onClick={() => setAdding(true)}>
              <UserPlus size={14} /> Assign employee
            </button>
          )
        }
      >
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th className="hide-sm">Title</th>
                <th>Contact</th>
                <th>Project role</th>
                {canManage && <th />}
              </tr>
            </thead>
            <tbody>
              {data.members.map((m) => (
                <tr key={m.id}>
                  <td style={{ fontWeight: 500 }}>{m.name}</td>
                  <td className="hide-sm">{m.title ?? '—'}</td>
                  <td>
                    <ContactActions name={m.name} phone={m.phone} mobile={m.mobile} email={m.email} />
                  </td>
                  <td>
                    {canManage ? (
                      <select className="input" style={{ height: 28, width: 170 }} value={m.project_role} onChange={(e) => setRole.mutate({ userId: m.id, role: e.target.value })} aria-label={`Project role for ${m.name}`}>
                        {Object.entries(PROJECT_ROLES).map(([k, l]) => (
                          <option key={k} value={k}>
                            {l}
                          </option>
                        ))}
                      </select>
                    ) : (
                      PROJECT_ROLES[m.project_role as keyof typeof PROJECT_ROLES] ?? m.project_role
                    )}
                  </td>
                  {canManage && (
                    <td className="right">
                      <button className="btn btn-sm btn-ghost btn-icon" aria-label={`Remove ${m.name}`} onClick={() => confirm(`Remove ${m.name} from this project?`) && remove.mutate(m.id)}>
                        <Trash2 size={14} />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <Panel title={`Subcontractors (${data.subcontractors.length})`} flush>
        {!data.subcontractors.length ? (
          <Empty title="No subcontractors assigned" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Company</th>
                  <th>Trade</th>
                  <th className="hide-sm">Scope</th>
                  <th>Contact</th>
                  <th className="hide-sm">On site</th>
                </tr>
              </thead>
              <tbody>
                {data.subcontractors.map((s) => (
                  <tr key={s.id}>
                    <td style={{ fontWeight: 500 }}>{s.company_name}</td>
                    <td>{s.trade ?? '—'}</td>
                    <td className="hide-sm">{s.scope ?? '—'}</td>
                    <td className="small">
                      <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                        <span className="hide-sm">{s.contact_name}</span>
                        <ContactActions name={s.contact_name || s.company_name} phone={s.phone} email={s.email} />
                      </div>
                    </td>
                    <td className="hide-sm small nowrap">
                      {fmtDate(s.start_date)} – {fmtDate(s.end_date)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {data.access.projectRole !== 'subcontractor' && <OutsideContacts data={data} />}
      {adding && <AddMemberModal projectId={p.id} existing={data.members.map((m) => m.id)} onClose={() => setAdding(false)} />}
    </div>
  );
}

function OutsideContacts({ data }: { data: ProjectDetail }) {
  const p = data.project;
  const canEdit = data.access.permissions.includes('projects.edit');
  const [editing, setEditing] = useState<ProjectContact | 'new' | null>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const remove = useMutation({
    mutationFn: (id: string) => del(`/api/projects/${p.id}/contacts/${id}`),
    onSuccess: () => (qc.invalidateQueries({ queryKey: ['project', p.id] }), toast('Contact removed')),
    onError: (e) => toast(errMsg(e), true),
  });
  return (
    <Panel
      title={`Outside contacts (${data.contacts.length})`}
      flush
      actions={canEdit && <button className="btn btn-sm btn-primary" onClick={() => setEditing('new')}><Plus size={14} /> Add contact</button>}
    >
      {!data.contacts.length ? (
        <Empty title="No outside contacts yet">Keep the owner's rep, architect, engineers, inspectors and suppliers here so anyone on the job can call, text or email them in one tap.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th className="hide-sm">Role</th>
                <th>Contact</th>
                <th className="hide-sm">Notes</th>
                {canEdit && <th />}
              </tr>
            </thead>
            <tbody>
              {data.contacts.map((c) => (
                <tr key={c.id}>
                  <td>
                    <div style={{ fontWeight: 500 }}>{c.name}</div>
                    <div className="small muted">{c.company}{c.company ? ' · ' : ''}<span className="show-sm-inline">{CONTACT_ROLES[c.role] ?? c.role}</span></div>
                  </td>
                  <td className="hide-sm">{CONTACT_ROLES[c.role] ?? c.role}</td>
                  <td>
                    <ContactActions name={c.name} phone={c.phone} mobile={c.mobile} email={c.email} />
                  </td>
                  <td className="hide-sm small muted" style={{ maxWidth: 320 }}>{c.notes}</td>
                  {canEdit && (
                    <td className="right nowrap">
                      <button className="btn btn-sm btn-ghost btn-icon" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}><Pencil size={14} /></button>
                      <button className="btn btn-sm btn-ghost btn-icon" aria-label={`Remove ${c.name}`} onClick={() => confirm(`Remove ${c.name} from this project's contacts?`) && remove.mutate(c.id)}><Trash2 size={14} /></button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <ContactModal projectId={p.id} contact={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

function ContactModal({ projectId, contact, onClose }: { projectId: string; contact: ProjectContact | null; onClose: () => void }) {
  const [f, setF] = useState({
    name: contact?.name ?? '',
    company: contact?.company ?? '',
    role: contact?.role ?? 'owner',
    email: contact?.email ?? '',
    phone: contact?.phone ?? '',
    mobile: contact?.mobile ?? '',
    notes: contact?.notes ?? '',
  });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const payload = { ...f, company: f.company || null, email: f.email || null, phone: f.phone || null, mobile: f.mobile || null, notes: f.notes || null };
      if (contact) await patch(`/api/projects/${projectId}/contacts/${contact.id}`, payload);
      else await post(`/api/projects/${projectId}/contacts`, payload);
      qc.invalidateQueries({ queryKey: ['project', projectId] });
      toast(contact ? 'Contact updated' : 'Contact added');
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={contact ? 'Edit contact' : 'Add outside contact'}
      onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!f.name.trim() || busy} onClick={save}>{contact ? 'Save' : 'Add contact'}</button></>}
    >
      <div className="stack" style={{ gap: 12 }}>
        {err && <div className="alert alert-danger">{err}</div>}
        <div className="grid grid-2">
          <Field label="Name"><input className="input" value={f.name} onChange={set('name')} autoFocus /></Field>
          <Field label="Role">
            <select className="input" value={f.role} onChange={set('role')}>
              {Object.entries(CONTACT_ROLES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Field>
          <Field label="Company" full><input className="input" value={f.company} onChange={set('company')} /></Field>
          <Field label="Mobile" hint="Used for call and text"><input className="input" type="tel" value={f.mobile} onChange={set('mobile')} placeholder="(413) 555-0123" /></Field>
          <Field label="Office phone"><input className="input" type="tel" value={f.phone} onChange={set('phone')} placeholder="(413) 555-0100 ext 12" /></Field>
          <Field label="Email" full><input className="input" type="email" value={f.email} onChange={set('email')} /></Field>
          <Field label="Notes" full><textarea className="input" rows={2} value={f.notes} onChange={set('notes')} placeholder="Best time to call, who to copy…" /></Field>
        </div>
      </div>
    </Modal>
  );
}

function AddMemberModal({ projectId, existing, onClose }: { projectId: string; existing: string[]; onClose: () => void }) {
  const people = usePeople();
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState('member');
  const [err, setErr] = useState<string | null>(null);
  const qc = useQueryClient();
  const available = people.data?.items.filter((p) => !existing.includes(p.id)) ?? [];
  return (
    <Modal
      title="Assign employee"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!userId}
            onClick={async () => {
              try {
                await put(`/api/projects/${projectId}/members/${userId}`, { projectRole: role });
                qc.invalidateQueries({ queryKey: ['project', projectId] });
                onClose();
              } catch (e) {
                setErr(errMsg(e));
              }
            }}
          >
            Assign
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        {err && <div className="alert alert-danger">{err}</div>}
        <Field label="Employee">
          <select className="input" value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Select…</option>
            {available.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.title ? ` — ${p.title}` : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Project role" hint="Project roles add permissions inside this project only.">
          <select className="input" value={role} onChange={(e) => setRole(e.target.value)}>
            {Object.entries(PROJECT_ROLES).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </Modal>
  );
}

function ActivityTab({ data }: { data: ProjectDetail }) {
  const q = useQuery({
    queryKey: ['project-activity-full', data.project.id],
    queryFn: () => get<{ items: { id: string; summary: string; created_at: string; actor_name: string | null }[] }>(`/api/projects/${data.project.id}/activity?limit=100`),
  });
  if (q.isLoading) return <Loading />;
  return (
    <Panel title="Project activity" flush>
      {!q.data?.items.length ? (
        <Empty title="No activity yet" />
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th style={{ width: 180 }}>When</th>
              <th>Activity</th>
            </tr>
          </thead>
          <tbody>
            {q.data.items.map((a) => (
              <tr key={a.id}>
                <td className="small muted nowrap">{fmtDate(a.created_at)} · {timeAgo(a.created_at)}</td>
                <td>{a.summary}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  const user = useUser();
  const q = useQuery({ queryKey: ['project', id], queryFn: () => get<ProjectDetail>(`/api/projects/${id}`) });
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  if (q.isLoading) return <Loading />;
  if (q.error) return <div className="page"><ErrorBox error={q.error} /></div>;
  const data = q.data!;
  const p = data.project;
  const can = (x: Permission) => data.access.permissions.includes(x);
  const tabs = PROJECT_TABS.filter((t) => !t.perm || can(t.perm));

  async function archive(archived: boolean) {
    if (archived && !confirm(`Archive ${p.name}? It will be hidden from active lists but nothing is deleted.`)) return;
    try {
      await post(`/api/projects/${p.id}/archive`, { archived });
      qc.invalidateQueries({ queryKey: ['project', id] });
      qc.invalidateQueries({ queryKey: ['projects'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast(archived ? 'Project archived' : 'Project restored');
    } catch (e) {
      toast(errMsg(e), true);
    }
  }

  return (
    <div className="page">
      <PageHeader
        crumbs={<Link to="/projects">Projects</Link>}
        title={
          <span className="row" style={{ display: 'inline-flex' }}>
            {p.name} <DemoBadge show={p.is_demo} />
          </span>
        }
        sub={
          <span className="row row-wrap">
            <Badge tone={statusTone(p.status)}>{PROJECT_STATUS_LABELS[p.status]}</Badge>
            {p.number && <span>{p.number}</span>}
            {p.city && <span>· {[p.city, p.state].filter(Boolean).join(', ')}</span>}
          </span>
        }
        actions={
          <>
            {can('ai.use') && (
              <Link className="btn" to={`/assistant?project=${p.id}`} title="Ask the AI assistant about this project">
                <Sparkles size={15} /> <span className="hide-sm">Ask assistant</span>
              </Link>
            )}
            {can('projects.edit') && (
              <button className="btn" onClick={() => setEditing(true)}>
                <Pencil size={15} /> Edit
              </button>
            )}
            {can('projects.archive') &&
              (p.status === 'archived' ? (
                <button className="btn" onClick={() => archive(false)}>
                  <ArchiveRestore size={15} /> Restore
                </button>
              ) : (
                <button className="btn" onClick={() => archive(true)}>
                  <Archive size={15} /> Archive
                </button>
              ))}
          </>
        }
      />
      <nav className="tabs">
        <NavLink end to="" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
          Overview
        </NavLink>
        <NavLink to="schedule" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
          Schedule
        </NavLink>
        {tabs.map((t) => (
          <NavLink key={t.path} to={t.path} className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
            {t.label}
          </NavLink>
        ))}
        <NavLink to="team" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
          Team &amp; contacts
        </NavLink>
        <NavLink to="activity" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
          Activity
        </NavLink>
      </nav>
      <Routes>
        <Route index element={<Overview data={data} />} />
        <Route path="schedule" element={<ScheduleTab projectId={p.id} milestones={data.milestones} canEdit={can('projects.edit')} userId={user.id} />} />
        <Route path="team" element={<Team data={data} />} />
        <Route path="activity" element={<ActivityTab data={data} />} />
        {tabs.map((t) => (
          <Route key={t.path} path={`${t.path}/*`} element={<Suspense fallback={<Loading />}><t.component data={data} /></Suspense>} />
        ))}
      </Routes>
      {editing && (
        <ProjectFormModal
          title="Edit project"
          initial={{
            number: p.number,
            name: p.name,
            description: p.description,
            address: p.address,
            city: p.city,
            state: p.state,
            zip: p.zip,
            latitude: p.latitude,
            longitude: p.longitude,
            clientName: p.client_name,
            projectManagerId: p.project_manager_id,
            superintendentId: p.superintendent_id,
            startDate: p.start_date,
            estimatedCompletionDate: p.estimated_completion_date,
            budgetCents: p.budget_cents,
            status: p.status === 'archived' ? 'completed' : p.status,
            progressPercent: p.progress_percent,
          }}
          onClose={() => setEditing(false)}
          onSubmit={async (v) => {
            // An archived project keeps its status; restoring is a separate action.
            const { status, ...rest } = v;
            await patch(`/api/projects/${p.id}`, p.status === 'archived' ? rest : { ...rest, status });
            qc.invalidateQueries({ queryKey: ['project', id] });
            qc.invalidateQueries({ queryKey: ['projects'] });
            qc.invalidateQueries({ queryKey: ['dashboard'] });
            toast('Project saved');
            setEditing(false);
          }}
        />
      )}
    </div>
  );
}
