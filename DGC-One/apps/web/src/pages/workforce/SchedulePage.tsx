import { TIME_OFF_TYPES } from '@dgc/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Copy, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { NavLink, Route, Routes, useSearchParams } from 'react-router-dom';
import { del, get, patch, post } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate } from '../../lib/format';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Panel, errMsg, useToast } from '../../components/ui';
import { fmtDay, plusDays, useProjectOptions } from './common';

interface Assignment {
  id: string;
  user_id: string;
  user_name: string;
  project_id: string;
  project_name: string;
  work_date: string;
  start_time: string;
  end_time: string;
  role: string | null;
  notes: string | null;
}
interface Sched {
  from: string;
  to: string;
  today: string;
  mine: boolean;
  items: Assignment[];
  timeOff: { id: string; user_id: string; type: string; start_date: string; end_date: string }[];
  people: { id: string; name: string; title: string | null; department: string | null }[];
  canManage: boolean;
}

function Board() {
  const [sp, setSp] = useSearchParams();
  const from = sp.get('from') ?? '';
  const mineParam = sp.get('mine') === '1';
  const projectId = sp.get('projectId') ?? '';
  const projects = useProjectOptions();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['schedule', from, mineParam, projectId],
    queryFn: () => get<Sched>(`/api/workforce/schedule?${new URLSearchParams({ ...(from ? { from, to: plusDays(from, 6) } : {}), ...(mineParam ? { mine: '1' } : {}), projectId })}`),
    placeholderData: (p) => p,
  });
  const [assign, setAssign] = useState<{ userId?: string; date?: string } | null>(null);
  const [edit, setEdit] = useState<Assignment | null>(null);
  const [showAll, setShowAll] = useState(false);
  const d = q.data;
  const days = useMemo(() => (d ? Array.from({ length: 7 }, (_, i) => plusDays(d.from, i)) : []), [d]);
  const nav = (n: number) => d && setSp({ ...Object.fromEntries(sp), from: plusDays(d.from, n) });
  if (q.error) return <ErrorBox error={q.error} />;
  if (!d) return <Loading />;
  const people = d.mine || showAll ? d.people : d.people.filter((p) => d.items.some((a) => a.user_id === p.id) || (!projectId && d.timeOff.some((t) => t.user_id === p.id)));
  const offOn = (uid: string, day: string) => d.timeOff.find((t) => t.user_id === uid && t.start_date <= day && t.end_date >= day);
  const copyWeek = async () => {
    try {
      const r = await post<{ created: number; skipped: number }>('/api/workforce/schedule/copy-week', { fromWeek: d.from, toWeek: plusDays(d.from, 7), projectId: projectId || undefined });
      toast(`Copied ${r.created} shifts to next week${r.skipped ? ` (${r.skipped} skipped for time off or overlaps)` : ''}`);
      qc.invalidateQueries({ queryKey: ['schedule'] });
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  return (
    <>
      <div className="toolbar">
        <button className="btn btn-icon" aria-label="Previous week" onClick={() => nav(-7)}><ChevronLeft size={16} /></button>
        <strong>{fmtDay(d.from)} – {fmtDay(d.to)}</strong>
        <button className="btn btn-icon" aria-label="Next week" onClick={() => nav(7)}><ChevronRight size={16} /></button>
        {from && <button className="btn btn-sm btn-ghost" onClick={() => setSp(mineParam ? { mine: '1' } : {})}>This week</button>}
        {!d.mine || mineParam ? (
          <label className="check"><input type="checkbox" checked={mineParam} onChange={(e) => setSp({ ...(from ? { from } : {}), ...(e.target.checked ? { mine: '1' } : {}) })} /> Only me</label>
        ) : null}
        {!d.mine && (
          <select className="input" style={{ width: 240 }} value={projectId} onChange={(e) => setSp({ ...(from ? { from } : {}), projectId: e.target.value })} aria-label="Project">
            <option value="">All projects</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        {!d.mine && <label className="check"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show all employees</label>}
        <span style={{ flex: 1 }} />
        {d.canManage && !d.mine && (
          <>
            <button className="btn" onClick={copyWeek} title="Copy this week's shifts to next week"><Copy size={15} /> Copy to next week</button>
            <button className="btn btn-primary" onClick={() => setAssign({})}><Plus size={15} /> Assign crew</button>
          </>
        )}
      </div>
      <Panel flush>
        {!people.length ? (
          <Empty title="No one scheduled this week">{d.canManage && !d.mine ? 'Use Assign crew, or tick "Show all employees" and double-click a day.' : null}</Empty>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="sched-grid" style={{ minWidth: 900 }}>
              <thead>
                <tr>
                  <th className="person">Employee</th>
                  {days.map((day) => <th key={day} className={day === d.today ? 'today' : ''}>{fmtDay(day)}</th>)}
                </tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.id}>
                    <td className="person"><b>{p.name}</b><div className="small muted">{p.title}</div></td>
                    {days.map((day) => {
                      const shifts = d.items.filter((a) => a.user_id === p.id && a.work_date === day);
                      const off = offOn(p.id, day);
                      return (
                        <td key={day} className={day === d.today ? 'today' : ''} onDoubleClick={() => d.canManage && !d.mine && !off && setAssign({ userId: p.id, date: day })}>
                          {off && <span className={`shift off`}>{TIME_OFF_TYPES[off.type as keyof typeof TIME_OFF_TYPES]}</span>}
                          {shifts.map((a) =>
                            d.canManage && !d.mine ? (
                              <button key={a.id} className={`shift ${off ? 'conflict' : ''}`} onClick={() => setEdit(a)} title={a.notes ?? undefined}>
                                <b>{a.start_time}–{a.end_time}</b><br />{a.project_name}{a.role ? <span className="muted"> · {a.role}</span> : null}
                              </button>
                            ) : (
                              <span key={a.id} className="shift"><b>{a.start_time}–{a.end_time}</b><br />{a.project_name}</span>
                            ),
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {d.canManage && !d.mine && <p className="small muted">Double-click an empty day to assign someone. Shifts on approved time off are outlined in red.</p>}
      {assign && <AssignModal init={assign} days={days} people={d.people} onClose={() => setAssign(null)} />}
      {edit && <EditShift a={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function AssignModal({ init, days, people, onClose }: { init: { userId?: string; date?: string }; days: string[]; people: Sched['people']; onClose: () => void }) {
  const projects = useProjectOptions();
  const qc = useQueryClient();
  const toast = useToast();
  const [userIds, setUserIds] = useState<Set<string>>(new Set(init.userId ? [init.userId] : []));
  const [dates, setDates] = useState<Set<string>>(new Set(init.date ? [init.date] : days.slice(0, 5)));
  const [f, setF] = useState({ projectId: '', startTime: '07:00', endTime: '15:30', role: '', notes: '' });
  const [busy, setBusy] = useState(false);
  const flip = (s: Set<string>, v: string, set: (x: Set<string>) => void) => {
    const n = new Set(s);
    n.has(v) ? n.delete(v) : n.add(v);
    set(n);
  };
  const save = async () => {
    setBusy(true);
    try {
      const r = await post<{ created: number; skipped: { userId: string; date: string; reason: string }[] }>('/api/workforce/schedule', { userIds: [...userIds], dates: [...dates], ...f, role: f.role || null, notes: f.notes || null });
      toast(`${r.created} shift${r.created === 1 ? '' : 's'} created${r.skipped.length ? `; ${r.skipped.length} skipped (${[...new Set(r.skipped.map((s) => s.reason.split(' ')[0] === 'Already' ? 'overlap' : 'time off'))].join(', ')})` : ''}`);
      qc.invalidateQueries({ queryKey: ['schedule'] });
      onClose();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal wide title="Assign crew" onClose={onClose} footer={<button className="btn btn-primary" disabled={busy || !f.projectId || !userIds.size || !dates.size} onClick={save}>Assign {userIds.size * dates.size || ''} shifts</button>}>
      <div className="form-grid">
        <Field label="Project" full>
          <select className="input" value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}>
            <option value="">Choose…</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <Field label="Start"><input className="input" type="time" value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} /></Field>
        <Field label="End"><input className="input" type="time" value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} /></Field>
        <Field label="Role"><input className="input" value={f.role} placeholder="e.g. Operator" onChange={(e) => setF({ ...f, role: e.target.value })} /></Field>
        <Field label="Notes"><input className="input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <div className="full">
          <div className="small muted" style={{ marginBottom: 4 }}>Days</div>
          <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
            {days.map((day) => <label key={day} className="check"><input type="checkbox" checked={dates.has(day)} onChange={() => flip(dates, day, setDates)} /> {fmtDay(day)}</label>)}
          </div>
        </div>
        <div className="full">
          <div className="small muted" style={{ marginBottom: 4 }}>People</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
            {people.map((p) => <label key={p.id} className="check"><input type="checkbox" checked={userIds.has(p.id)} onChange={() => flip(userIds, p.id, setUserIds)} /> {p.name}</label>)}
          </div>
        </div>
      </div>
      <p className="small muted">People on approved time off, or already scheduled at an overlapping time, are skipped.</p>
    </Modal>
  );
}

function EditShift({ a, onClose }: { a: Assignment; onClose: () => void }) {
  const projects = useProjectOptions();
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ projectId: a.project_id, workDate: a.work_date, startTime: a.start_time, endTime: a.end_time, role: a.role ?? '', notes: a.notes ?? '' });
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg);
      qc.invalidateQueries({ queryKey: ['schedule'] });
      onClose();
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  return (
    <Modal
      title={`Shift — ${a.user_name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-danger" onClick={() => run(() => del(`/api/workforce/schedule/${a.id}`), 'Shift removed')}>Remove</button>
          <button className="btn btn-primary" onClick={() => run(() => patch(`/api/workforce/schedule/${a.id}`, { ...f, role: f.role || null, notes: f.notes || null }), 'Shift updated')}>Save</button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Project" full><select className="input" value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Date"><input className="input" type="date" value={f.workDate} onChange={(e) => setF({ ...f, workDate: e.target.value })} /></Field>
        <Field label="Role"><input className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} /></Field>
        <Field label="Start"><input className="input" type="time" value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} /></Field>
        <Field label="End"><input className="input" type="time" value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} /></Field>
        <Field label="Notes" full><input className="input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

interface TimeOff {
  id: string;
  user_id: string;
  user_name: string;
  type: string;
  start_date: string;
  end_date: string;
  hours: number | null;
  reason: string | null;
  status: string;
  decided_by_name: string | null;
  decision_note: string | null;
}
const TO_TONE: Record<string, 'ok' | 'warn' | 'danger' | undefined> = { pending: 'warn', approved: 'ok', denied: 'danger', cancelled: undefined };

function TimeOffPage() {
  const { me, can } = useAuth();
  const manager = can('schedule.manage');
  const [scope, setScope] = useState<'mine' | 'team'>(manager ? 'team' : 'mine');
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['time-off', scope], queryFn: () => get<{ items: TimeOff[] }>(`/api/workforce/time-off?scope=${scope}`) });
  const [asking, setAsking] = useState(false);
  const decide = async (id: string, status: string) => {
    const note = status === 'denied' ? prompt('Reason for denying (sent to the employee):') : null;
    if (status === 'denied' && !note) return;
    try {
      const r = await patch<{ conflicts: { work_date: string; project_name: string }[] }>(`/api/workforce/time-off/${id}`, { status, note });
      toast(r.conflicts?.length ? `Approved. ${r.conflicts.length} scheduled shift(s) fall on those days — reassign them on the schedule.` : `Request ${status}`);
      qc.invalidateQueries({ queryKey: ['time-off'] });
      qc.invalidateQueries({ queryKey: ['schedule'] });
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  return (
    <>
      <div className="toolbar">
        {manager && (
          <div className="seg">
            <button className={scope === 'team' ? 'on' : ''} onClick={() => setScope('team')}>Team requests</button>
            <button className={scope === 'mine' ? 'on' : ''} onClick={() => setScope('mine')}>My requests</button>
          </div>
        )}
        <span style={{ flex: 1 }} />
        <button className="btn btn-primary" onClick={() => setAsking(true)}><Plus size={15} /> Request time off</button>
      </div>
      {q.error && <ErrorBox error={q.error} />}
      {q.data && (
        <Panel flush>
          {!q.data.items.length ? <Empty title="No time off requests" /> : (
            <table className="table">
              <thead><tr>{scope === 'team' && <th>Employee</th>}<th>Type</th><th>Dates</th><th className="hide-sm">Reason</th><th>Status</th><th /></tr></thead>
              <tbody>
                {q.data.items.map((t) => (
                  <tr key={t.id}>
                    {scope === 'team' && <td>{t.user_name}</td>}
                    <td>{TIME_OFF_TYPES[t.type as keyof typeof TIME_OFF_TYPES]}</td>
                    <td>{fmtDate(t.start_date)}{t.end_date !== t.start_date ? ` – ${fmtDate(t.end_date)}` : ''}{t.hours ? <span className="small muted"> · {t.hours} h</span> : null}</td>
                    <td className="hide-sm small">{t.reason}</td>
                    <td><Badge tone={TO_TONE[t.status]}>{t.status}</Badge>{t.decided_by_name && <div className="small muted">{t.decided_by_name}{t.decision_note ? `: ${t.decision_note}` : ''}</div>}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {manager && t.status === 'pending' && t.user_id !== me?.user.id && (
                        <>
                          <button className="btn btn-sm" onClick={() => decide(t.id, 'approved')}>Approve</button>{' '}
                          <button className="btn btn-sm btn-ghost" onClick={() => decide(t.id, 'denied')}>Deny</button>
                        </>
                      )}
                      {t.user_id === me?.user.id && (t.status === 'pending' || t.status === 'approved') && <button className="btn btn-sm btn-ghost" onClick={() => decide(t.id, 'cancelled')}>Cancel</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      )}
      {asking && <RequestModal onClose={() => setAsking(false)} />}
    </>
  );
}

function RequestModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ type: 'vacation', startDate: '', endDate: '', hours: '', reason: '' });
  const save = async () => {
    try {
      await post('/api/workforce/time-off', { ...f, endDate: f.endDate || f.startDate, hours: f.hours ? Number(f.hours) : null, reason: f.reason || null });
      toast('Request sent to your managers');
      qc.invalidateQueries({ queryKey: ['time-off'] });
      onClose();
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  return (
    <Modal title="Request time off" onClose={onClose} footer={<button className="btn btn-primary" disabled={!f.startDate} onClick={save}>Send request</button>}>
      <div className="form-grid">
        <Field label="Type" full><select className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{Object.entries(TIME_OFF_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="First day"><input className="input" type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></Field>
        <Field label="Last day"><input className="input" type="date" value={f.endDate} min={f.startDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></Field>
        <Field label="Hours (optional)"><input className="input" type="number" value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} /></Field>
        <Field label="Reason (optional)" full><input className="input" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

export default function SchedulePage() {
  return (
    <div className="page">
      <PageHeader title="Crew Schedule" />
      <nav className="tabs">
        <NavLink end to="/schedule" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>Schedule</NavLink>
        <NavLink to="/schedule/time-off" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>Time off</NavLink>
      </nav>
      <Routes>
        <Route index element={<Board />} />
        <Route path="time-off" element={<TimeOffPage />} />
      </Routes>
    </div>
  );
}
