import { INCIDENT_KINDS, INSPECTION_TEMPLATES, SEVERITIES } from '@dgc/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ClipboardCheck, Lock, Megaphone, Plus, Users } from 'lucide-react';
import { useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { get, patch, post } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtDateTime, todayStr } from '../../lib/format';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Panel, errMsg, useToast } from '../../components/ui';
import { usePeople, useProjectOptions } from '../workforce/common';

const SEV_TONE: Record<string, 'info' | 'warn' | 'danger' | undefined> = { low: undefined, medium: 'info', high: 'warn', critical: 'danger' };
const ST_TONE: Record<string, 'ok' | 'warn' | 'danger' | 'info' | undefined> = { open: 'danger', investigating: 'warn', closed: 'ok', done: 'info', verified: 'ok' };
const kindLabel = (k: string) => INCIDENT_KINDS[k as keyof typeof INCIDENT_KINDS] ?? k;
const TREATMENT: Record<string, string> = { none: 'None', first_aid: 'First aid only', medical: 'Medical treatment', lost_time: 'Lost time', fatality: 'Fatality' };

interface Incident {
  id: string; number: number; project_id: string; project_name: string; kind: string; severity: string; occurred_at: string; location: string | null; description: string;
  status: string; reported_by_name: string | null; open_actions?: number; restricted: boolean; immediate_action?: string | null; root_cause?: string | null;
  injured_name?: string | null; injury_details?: string | null; treatment?: string | null; witnesses?: string | null; recordable?: number; closed_by_name?: string | null; closed_at?: string | null;
}
interface Action {
  id: string; project_id: string; project_name?: string; title: string; details: string | null; assignee_id: string | null; assignee_name: string | null; due_date: string | null;
  status: string; completion_note: string | null; source_type: string | null; source_id: string | null;
}
interface Overview {
  incidents: Incident[];
  actions: Action[];
  inspections: { id: string; project_name: string; title: string; inspected_on: string; passed: number; failed: number; inspector_name: string | null }[];
  talks: { id: string; project_name: string; held_on: string; topic: string; presenter_name: string | null; attendee_count: number }[];
  today: string; canView: boolean; canSubmit: boolean; canManage: boolean; canSensitive: boolean;
}

function Overview() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? 'incidents';
  const projectId = sp.get('projectId') ?? '';
  const projects = useProjectOptions();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['safety', projectId], queryFn: () => get<Overview>(`/api/safety${projectId ? `?projectId=${projectId}` : ''}`) });
  const [modal, setModal] = useState<null | 'incident' | 'inspection' | 'talk'>(null);
  const [view, setView] = useState<string | null>(null);
  const d = q.data;
  const tabs: [string, string, number][] = d
    ? [['incidents', 'Incidents & observations', d.incidents.filter((i) => i.status !== 'closed').length], ['actions', 'Corrective actions', d.actions.filter((a) => a.status === 'open').length], ['inspections', 'Inspections', 0], ['talks', 'Toolbox talks', 0]]
    : [];
  return (
    <div className="page">
      <PageHeader
        title="Safety"
        sub={d && !d.canView ? 'You can see the reports you filed and actions assigned to you.' : undefined}
        actions={
          d?.canSubmit && (
            <>
              <button className="btn btn-primary" onClick={() => setModal('incident')}><AlertTriangle size={15} /> Report incident / near miss</button>
              <button className="btn" onClick={() => setModal('inspection')}><ClipboardCheck size={15} /> New inspection</button>
              <button className="btn" onClick={() => setModal('talk')}><Megaphone size={15} /> Toolbox talk</button>
            </>
          )
        }
      />
      <div className="toolbar">
        <nav className="tabs" style={{ marginBottom: 0, flex: 1 }}>
          {tabs.map(([k, label, n]) => (
            <a key={k} href={`?tab=${k}`} className={`tab ${tab === k ? 'active' : ''}`} onClick={(e) => { e.preventDefault(); setSp({ tab: k, ...(projectId ? { projectId } : {}) }); }}>
              {label}{n ? ` (${n})` : ''}
            </a>
          ))}
        </nav>
        <select className="input" style={{ width: 240 }} value={projectId} onChange={(e) => setSp({ tab, ...(e.target.value ? { projectId: e.target.value } : {}) })} aria-label="Project">
          <option value="">All projects</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
      {q.error && <ErrorBox error={q.error} />}
      {!d && !q.error && <Loading />}
      {d && tab === 'incidents' && (
        <Panel flush>
          {!d.incidents.length ? <Empty icon={<AlertTriangle size={22} />} title="No reports" /> : (
            <table className="table">
              <thead><tr><th>#</th><th>Type</th><th>Description</th><th className="hide-sm">Project</th><th className="hide-sm">When</th><th>Status</th></tr></thead>
              <tbody>
                {d.incidents.map((i) => (
                  <tr key={i.id} className="clickable" onClick={() => nav(`/safety/incidents/${i.id}`)}>
                    <td>{i.number}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{kindLabel(i.kind)}<div><Badge tone={SEV_TONE[i.severity]}>{SEVERITIES[i.severity as keyof typeof SEVERITIES]}</Badge></div></td>
                    <td><div className="truncate" style={{ maxWidth: 420 }}>{i.description}</div><div className="small muted">{i.reported_by_name ?? ''}{i.restricted && i.kind === 'incident' ? <> · <Lock size={11} /> restricted details hidden</> : null}</div></td>
                    <td className="hide-sm">{i.project_name}</td>
                    <td className="hide-sm small">{fmtDateTime(i.occurred_at)}</td>
                    <td><Badge tone={ST_TONE[i.status]}>{i.status}</Badge>{i.open_actions ? <div className="small muted">{i.open_actions} open action(s)</div> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      )}
      {d && tab === 'actions' && <ActionList actions={d.actions} today={d.today} canManage={d.canManage} showProject />}
      {d && tab === 'inspections' && (
        <Panel flush>
          {!d.inspections.length ? <Empty icon={<ClipboardCheck size={22} />} title="No inspections" /> : (
            <table className="table">
              <thead><tr><th>Date</th><th>Inspection</th><th className="hide-sm">Project</th><th>Result</th><th className="hide-sm">Inspector</th></tr></thead>
              <tbody>
                {d.inspections.map((x) => (
                  <tr key={x.id} className="clickable" onClick={() => setView(x.id)}>
                    <td>{fmtDate(x.inspected_on)}</td><td>{x.title}</td><td className="hide-sm">{x.project_name}</td>
                    <td>{x.failed ? <Badge tone="danger">{x.failed} failed</Badge> : <Badge tone="ok">All passed</Badge>} <span className="small muted">{x.passed} passed</span></td>
                    <td className="hide-sm">{x.inspector_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      )}
      {d && tab === 'talks' && (
        <Panel flush>
          {!d.talks.length ? <Empty icon={<Users size={22} />} title="No toolbox talks recorded" /> : (
            <table className="table">
              <thead><tr><th>Date</th><th>Topic</th><th className="hide-sm">Project</th><th>Attendees</th><th className="hide-sm">Presenter</th></tr></thead>
              <tbody>
                {d.talks.map((t) => (
                  <tr key={t.id}><td>{fmtDate(t.held_on)}</td><td>{t.topic}</td><td className="hide-sm">{t.project_name}</td><td>{t.attendee_count}</td><td className="hide-sm">{t.presenter_name}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      )}
      {modal === 'incident' && <IncidentModal defaultProject={projectId} onClose={() => setModal(null)} />}
      {modal === 'inspection' && d && <InspectionModal defaultProject={projectId} canAssign={d.canManage} onClose={() => setModal(null)} />}
      {modal === 'talk' && <TalkModal defaultProject={projectId} onClose={() => setModal(null)} />}
      {view && <InspectionView id={view} onClose={() => setView(null)} />}
    </div>
  );
}

function ActionList({ actions, today, canManage, showProject }: { actions: Action[]; today: string; canManage: boolean; showProject?: boolean }) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const act = async (id: string, body: Record<string, unknown>, msg: string) => {
    try {
      await patch(`/api/safety/actions/${id}`, body);
      toast(msg);
      qc.invalidateQueries({ queryKey: ['safety'] });
      qc.invalidateQueries({ queryKey: ['incident'] });
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  return (
    <Panel flush>
      {!actions.length ? <Empty title="No corrective actions" /> : (
        <table className="table">
          <thead><tr><th>Action</th>{showProject && <th className="hide-sm">Project</th>}<th>Assignee</th><th>Due</th><th>Status</th><th /></tr></thead>
          <tbody>
            {actions.map((a) => (
              <tr key={a.id}>
                <td>{a.title}{a.details && <div className="small muted">{a.details}</div>}{a.completion_note && <div className="small">Done: {a.completion_note}</div>}</td>
                {showProject && <td className="hide-sm">{a.project_name}</td>}
                <td>{a.assignee_name ?? <span className="muted">Unassigned</span>}</td>
                <td>{a.due_date ? <span style={{ color: a.status === 'open' && a.due_date < today ? 'var(--danger)' : undefined }}>{fmtDate(a.due_date)}</span> : '—'}</td>
                <td><Badge tone={ST_TONE[a.status]}>{a.status}</Badge></td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {a.status === 'open' && (a.assignee_id === me?.user.id || canManage) && (
                    <button className="btn btn-sm" onClick={() => { const note = prompt('What was done?'); if (note) act(a.id, { status: 'done', note }, 'Marked done'); }}>Mark done</button>
                  )}
                  {a.status === 'done' && canManage && <button className="btn btn-sm" onClick={() => act(a.id, { status: 'verified' }, 'Verified')}>Verify</button>}
                  {a.status !== 'open' && canManage && <button className="btn btn-sm btn-ghost" onClick={() => act(a.id, { status: 'open' }, 'Reopened')}>Reopen</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

function ProjectSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const projects = useProjectOptions();
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose…</option>
      {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  );
}

function localNow() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

function IncidentModal({ defaultProject, onClose }: { defaultProject: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const [f, setF] = useState({ projectId: defaultProject, kind: 'near_miss', severity: 'medium', occurredAt: localNow(), location: '', description: '', immediateAction: '', injuredName: '', injuryDetails: '', treatment: 'first_aid', witnesses: '', anonymous: false });
  const [busy, setBusy] = useState(false);
  const injury = f.kind === 'incident';
  const save = async () => {
    setBusy(true);
    try {
      const r = await post<{ id: string; number: number }>('/api/safety/incidents', {
        projectId: f.projectId, kind: f.kind, severity: f.severity, occurredAt: new Date(f.occurredAt).toISOString(), location: f.location || null, description: f.description,
        immediateAction: f.immediateAction || null, anonymous: !injury && f.anonymous,
        ...(injury ? { injuredName: f.injuredName || null, injuryDetails: f.injuryDetails || null, treatment: f.treatment, witnesses: f.witnesses || null } : {}),
      });
      toast(`Report #${r.number} filed. The project team has been notified.`);
      qc.invalidateQueries({ queryKey: ['safety'] });
      nav(`/safety/incidents/${r.id}`);
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal wide title="Report an incident, near miss or hazard" onClose={onClose} footer={<button className="btn btn-primary" disabled={busy || !f.projectId || f.description.trim().length < 5} onClick={save}>File report</button>}>
      <div className="form-grid">
        <Field label="Project"><ProjectSelect value={f.projectId} onChange={(v) => setF({ ...f, projectId: v })} /></Field>
        <Field label="Type"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(INCIDENT_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Severity"><select className="input" value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}>{Object.entries(SEVERITIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="When"><input className="input" type="datetime-local" value={f.occurredAt} onChange={(e) => setF({ ...f, occurredAt: e.target.value })} /></Field>
        <Field label="Location on site" full><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field>
        <Field label="What happened" full><textarea className="input" rows={4} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <Field label="Immediate action taken" full><textarea className="input" rows={2} value={f.immediateAction} onChange={(e) => setF({ ...f, immediateAction: e.target.value })} /></Field>
        {injury ? (
          <>
            <div className="full small muted"><Lock size={12} /> The following details are restricted to safety staff with access to sensitive information.</div>
            <Field label="Injured person"><input className="input" value={f.injuredName} onChange={(e) => setF({ ...f, injuredName: e.target.value })} /></Field>
            <Field label="Treatment"><select className="input" value={f.treatment} onChange={(e) => setF({ ...f, treatment: e.target.value })}>{Object.entries(TREATMENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Injury details" full><textarea className="input" rows={2} value={f.injuryDetails} onChange={(e) => setF({ ...f, injuryDetails: e.target.value })} /></Field>
            <Field label="Witnesses" full><input className="input" value={f.witnesses} onChange={(e) => setF({ ...f, witnesses: e.target.value })} /></Field>
          </>
        ) : (
          <label className="check full"><input type="checkbox" checked={f.anonymous} onChange={(e) => setF({ ...f, anonymous: e.target.checked })} /> File anonymously (only safety staff with sensitive access can see who filed it)</label>
        )}
      </div>
      <p className="small muted">For emergencies call 911 first. This form records the event for follow-up.</p>
    </Modal>
  );
}

function InspectionModal({ defaultProject, canAssign, onClose }: { defaultProject: string; canAssign: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const people = usePeople(canAssign);
  const [projectId, setProjectId] = useState(defaultProject);
  const [template, setTemplate] = useState(INSPECTION_TEMPLATES[0].key);
  const [date, setDate] = useState(todayStr());
  const tpl = INSPECTION_TEMPLATES.find((t) => t.key === template)!;
  const [items, setItems] = useState(tpl.items.map((label) => ({ label, result: 'pass' as 'pass' | 'fail' | 'na', note: '', assign: '', due: '' })));
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const pick = (k: string) => {
    setTemplate(k);
    setItems(INSPECTION_TEMPLATES.find((t) => t.key === k)!.items.map((label) => ({ label, result: 'pass', note: '', assign: '', due: '' })));
  };
  const upd = (i: number, p: Partial<(typeof items)[number]>) => setItems(items.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const save = async () => {
    setBusy(true);
    try {
      const actions = items
        .map((it, i) => ({ it, i }))
        .filter(({ it }) => it.result === 'fail')
        .map(({ it, i }) => ({ itemIndex: i, title: `Correct: ${it.label}`, assigneeId: canAssign && it.assign ? it.assign : null, dueDate: it.due || null }));
      const r = await post<{ failed: number }>('/api/safety/inspections', { projectId, template, inspectedOn: date, items: items.map(({ label, result, note }) => ({ label, result, note: note || null })), notes: notes || null, actions });
      toast(r.failed ? `Inspection saved with ${r.failed} corrective action(s)` : 'Inspection saved');
      qc.invalidateQueries({ queryKey: ['safety'] });
      onClose();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal wide title="Safety inspection" onClose={onClose} footer={<button className="btn btn-primary" disabled={busy || !projectId} onClick={save}>Save inspection</button>}>
      <div className="form-grid">
        <Field label="Project"><ProjectSelect value={projectId} onChange={setProjectId} /></Field>
        <Field label="Checklist"><select className="input" value={template} onChange={(e) => pick(e.target.value)}>{INSPECTION_TEMPLATES.map((t) => <option key={t.key} value={t.key}>{t.title}</option>)}</select></Field>
        <Field label="Date"><input className="input" type="date" max={todayStr()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      </div>
      <table className="table compact" style={{ marginTop: 12 }}>
        <tbody>
          {items.map((it, i) => (
            <tr key={it.label}>
              <td>
                {it.label}
                {it.result === 'fail' && (
                  <div className="row" style={{ gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                    <input className="input" style={{ flex: 2, minWidth: 180 }} placeholder="What failed (required)" value={it.note} onChange={(e) => upd(i, { note: e.target.value })} />
                    {canAssign && (
                      <select className="input" style={{ flex: 1, minWidth: 140 }} value={it.assign} onChange={(e) => upd(i, { assign: e.target.value })} aria-label="Assign corrective action">
                        <option value="">Unassigned</option>
                        {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    )}
                    <input className="input" type="date" style={{ width: 150 }} value={it.due} onChange={(e) => upd(i, { due: e.target.value })} aria-label="Due date" />
                  </div>
                )}
              </td>
              <td style={{ width: 150 }}>
                <div className="seg">
                  {(['pass', 'fail', 'na'] as const).map((r) => <button key={r} type="button" className={it.result === r ? 'on' : ''} onClick={() => upd(i, { result: r })}>{r === 'na' ? 'N/A' : r[0].toUpperCase() + r.slice(1)}</button>)}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Field label="Notes" full><textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      <p className="small muted">Each failed item creates a corrective action. Checklists are general guidance and do not replace the company safety program.</p>
    </Modal>
  );
}

function InspectionView({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['safety', 'inspection', id], queryFn: () => get<{ inspection: { title: string; project_name: string; inspected_on: string; inspector_name: string; notes: string | null; items: { label: string; result: string; note: string | null }[] } }>(`/api/safety/inspections/${id}`) });
  const x = q.data?.inspection;
  return (
    <Modal wide title={x ? `${x.title} — ${fmtDate(x.inspected_on)}` : 'Inspection'} onClose={onClose}>
      {q.error && <ErrorBox error={q.error} />}
      {x && (
        <>
          <p className="small muted">{x.project_name} · {x.inspector_name}</p>
          <table className="table compact">
            <tbody>
              {x.items.map((it) => (
                <tr key={it.label}><td>{it.label}{it.note && <div className="small">{it.note}</div>}</td><td><Badge tone={it.result === 'pass' ? 'ok' : it.result === 'fail' ? 'danger' : undefined}>{it.result === 'na' ? 'N/A' : it.result}</Badge></td></tr>
              ))}
            </tbody>
          </table>
          {x.notes && <p>{x.notes}</p>}
        </>
      )}
    </Modal>
  );
}

function TalkModal({ defaultProject, onClose }: { defaultProject: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const people = usePeople();
  const [f, setF] = useState({ projectId: defaultProject, heldOn: todayStr(), topic: '', notes: '', others: '' });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const save = async () => {
    const attendees = [...people.filter((p) => sel.has(p.id)).map((p) => ({ userId: p.id, name: p.name })), ...f.others.split('\n').map((s) => s.trim()).filter(Boolean).map((name) => ({ name }))];
    try {
      await post('/api/safety/toolbox', { projectId: f.projectId, heldOn: f.heldOn, topic: f.topic, notes: f.notes || null, attendees });
      toast('Toolbox talk recorded');
      qc.invalidateQueries({ queryKey: ['safety'] });
      onClose();
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  return (
    <Modal wide title="Record a toolbox talk" onClose={onClose} footer={<button className="btn btn-primary" disabled={!f.projectId || !f.topic || (!sel.size && !f.others.trim())} onClick={save}>Save</button>}>
      <div className="form-grid">
        <Field label="Project"><ProjectSelect value={f.projectId} onChange={(v) => setF({ ...f, projectId: v })} /></Field>
        <Field label="Date"><input className="input" type="date" value={f.heldOn} onChange={(e) => setF({ ...f, heldOn: e.target.value })} /></Field>
        <Field label="Topic" full><input className="input" value={f.topic} onChange={(e) => setF({ ...f, topic: e.target.value })} /></Field>
        <Field label="Notes" full><textarea className="input" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <div className="full">
          <div className="small muted" style={{ marginBottom: 4 }}>Employees present</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 4, maxHeight: 180, overflowY: 'auto' }}>
            {people.map((p) => <label key={p.id} className="check"><input type="checkbox" checked={sel.has(p.id)} onChange={() => { const s = new Set(sel); s.has(p.id) ? s.delete(p.id) : s.add(p.id); setSel(s); }} /> {p.name}</label>)}
          </div>
        </div>
        <Field label="Other attendees (one per line, e.g. subcontractor crew)" full><textarea className="input" rows={2} value={f.others} onChange={(e) => setF({ ...f, others: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function IncidentDetail() {
  const { id } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const people = usePeople();
  const q = useQuery({ queryKey: ['incident', id], queryFn: () => get<{ incident: Incident; actions: Action[]; canManage: boolean; canSensitive: boolean }>(`/api/safety/incidents/${id}`) });
  const [rootCause, setRootCause] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [na, setNa] = useState({ title: '', assigneeId: '', dueDate: '' });
  if (q.error) return <div className="page"><ErrorBox error={q.error} /></div>;
  if (!q.data) return <Loading />;
  const { incident: i, actions, canManage } = q.data;
  const rc = rootCause ?? i.root_cause ?? '';
  const update = async (body: Record<string, unknown>, msg: string) => {
    try {
      await patch(`/api/safety/incidents/${i.id}`, body);
      toast(msg);
      qc.invalidateQueries({ queryKey: ['incident', id] });
      qc.invalidateQueries({ queryKey: ['safety'] });
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  const addAction = async () => {
    try {
      await post('/api/safety/actions', { projectId: i.project_id, title: na.title, assigneeId: na.assigneeId || null, dueDate: na.dueDate || null, sourceType: 'incident', sourceId: i.id });
      setNa({ title: '', assigneeId: '', dueDate: '' });
      setAdding(false);
      qc.invalidateQueries({ queryKey: ['incident', id] });
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  return (
    <div className="page">
      <PageHeader
        crumbs={<Link to="/safety">Safety</Link>}
        title={`#${i.number} ${kindLabel(i.kind)}`}
        sub={<><Badge tone={SEV_TONE[i.severity]}>{SEVERITIES[i.severity as keyof typeof SEVERITIES]}</Badge> <Badge tone={ST_TONE[i.status]}>{i.status}</Badge> {i.project_name} · {fmtDateTime(i.occurred_at)}</>}
        actions={canManage && i.status !== 'closed' ? (
          <>
            {i.status === 'open' && <button className="btn" onClick={() => update({ status: 'investigating' }, 'Investigation started')}>Start investigation</button>}
            <button className="btn btn-primary" onClick={() => update({ status: 'closed', rootCause: rc }, 'Report closed')}>Close report</button>
          </>
        ) : canManage ? <button className="btn" onClick={() => update({ status: 'investigating' }, 'Reopened')}>Reopen</button> : undefined}
      />
      <div className="grid grid-2" style={{ marginBottom: 16 }}>
        <Panel title="Report">
          <dl className="dl">
            <dt>Reported by</dt><dd>{i.reported_by_name ?? '—'}</dd>
            <dt>Location</dt><dd>{i.location ?? '—'}</dd>
            <dt>What happened</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{i.description}</dd>
            <dt>Immediate action</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{i.immediate_action ?? '—'}</dd>
            {i.closed_at && <><dt>Closed</dt><dd>{fmtDateTime(i.closed_at)} by {i.closed_by_name}</dd></>}
          </dl>
        </Panel>
        {i.kind === 'incident' && (
          <Panel title={<><Lock size={14} /> Restricted details</>}>
            {i.restricted ? (
              <p className="muted">You do not have access to injury details.</p>
            ) : (
              <dl className="dl">
                <dt>Injured person</dt><dd>{i.injured_name ?? '—'}</dd>
                <dt>Injury</dt><dd>{i.injury_details ?? '—'}</dd>
                <dt>Treatment</dt><dd>{i.treatment ? TREATMENT[i.treatment] : '—'}</dd>
                <dt>Witnesses</dt><dd>{i.witnesses ?? '—'}</dd>
                <dt>OSHA recordable</dt><dd>{q.data.canSensitive && canManage ? <label className="check"><input type="checkbox" checked={!!i.recordable} onChange={(e) => update({ recordable: e.target.checked }, 'Saved')} /> Recordable</label> : i.recordable ? 'Yes' : 'No'}</dd>
              </dl>
            )}
          </Panel>
        )}
        {canManage && (
          <Panel title="Investigation" footer={<button className="btn btn-primary" onClick={() => update({ rootCause: rc }, 'Root cause saved')}>Save root cause</button>}>
            <Field label="Root cause" full><textarea className="input" rows={4} value={rc} onChange={(e) => setRootCause(e.target.value)} /></Field>
          </Panel>
        )}
      </div>
      <h2 className="section-title" style={{ margin: '16px 0 8px' }}>Corrective actions {canManage && <button className="btn btn-sm" onClick={() => setAdding(true)}><Plus size={14} /> Add</button>}</h2>
      {adding && (
        <Panel>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input className="input" style={{ flex: 2, minWidth: 200 }} placeholder="Action" value={na.title} onChange={(e) => setNa({ ...na, title: e.target.value })} />
            <select className="input" style={{ flex: 1, minWidth: 160 }} value={na.assigneeId} onChange={(e) => setNa({ ...na, assigneeId: e.target.value })} aria-label="Assignee"><option value="">Unassigned</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
            <input className="input" type="date" style={{ width: 160 }} value={na.dueDate} onChange={(e) => setNa({ ...na, dueDate: e.target.value })} aria-label="Due date" />
            <button className="btn btn-primary" disabled={!na.title} onClick={addAction}>Add</button>
          </div>
        </Panel>
      )}
      <ActionList actions={actions} today={todayStr()} canManage={canManage} />
    </div>
  );
}

export default function SafetyPage() {
  return (
    <Routes>
      <Route index element={<Overview />} />
      <Route path="incidents/:id" element={<IncidentDetail />} />
    </Routes>
  );
}
