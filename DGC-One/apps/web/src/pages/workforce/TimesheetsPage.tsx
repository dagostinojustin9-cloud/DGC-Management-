import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Clock, Download, Plus, Send } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Route, Routes, useSearchParams } from 'react-router-dom';
import { del, get, patch, post } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Panel, errMsg, useToast } from '../../components/ui';
import { fmtDay, fmtHours, fmtTime, plusDays, useProjectOptions } from './common';

interface Entry {
  id: string;
  project_id: string | null;
  project_name: string | null;
  work_date: string;
  clock_in: string;
  clock_out: string | null;
  break_minutes: number;
  hours: number | null;
  cost_code: string | null;
  notes: string | null;
  source: string;
  status: string;
  reject_reason: string | null;
  approved_by_name?: string | null;
}
interface Mine {
  week: string;
  today: string;
  timeZone: string;
  entries: Entry[];
  open: Entry | null;
  scheduledToday: { project_id: string; project_name: string; start_time: string; end_time: string }[];
}

const TONE: Record<string, 'ok' | 'warn' | 'danger' | 'info' | undefined> = { draft: undefined, submitted: 'info', approved: 'ok', rejected: 'danger' };
export const EntryStatus = ({ s }: { s: string }) => <Badge tone={TONE[s]}>{s[0].toUpperCase() + s.slice(1)}</Badge>;

function Tabs() {
  const { can } = useAuth();
  if (!can('timesheets.approve')) return null;
  return (
    <nav className="tabs">
      <NavLink end to="/timesheets" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>My time</NavLink>
      <NavLink to="/timesheets/approvals" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>Approvals</NavLink>
    </nav>
  );
}

function useElapsed(since: string | null) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!since) return;
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [since]);
  if (!since) return '';
  const m = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

function MyTime() {
  const [sp, setSp] = useSearchParams();
  const week = sp.get('week') ?? '';
  const qc = useQueryClient();
  const toast = useToast();
  const projects = useProjectOptions();
  const q = useQuery({ queryKey: ['timesheet', week], queryFn: () => get<Mine>(`/api/workforce/timesheets/me${week ? `?week=${week}` : ''}`) });
  const [projectId, setProjectId] = useState('');
  const [breakMin, setBreak] = useState('30');
  const [editing, setEditing] = useState<Entry | 'new' | null>(null);
  const elapsed = useElapsed(q.data?.open?.clock_in ?? null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['timesheet'] });
  useEffect(() => {
    if (!projectId && q.data?.scheduledToday[0]) setProjectId(q.data.scheduledToday[0].project_id);
  }, [q.data, projectId]);
  // Suggest the usual 30-minute unpaid break only for shifts of six hours or more.
  const openSince = q.data?.open?.clock_in;
  useEffect(() => {
    if (openSince) setBreak(Date.now() - Date.parse(openSince) >= 6 * 3600_000 ? '30' : '0');
  }, [openSince]);
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg);
      refresh();
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  const d = q.data;
  const byDay = useMemo(() => {
    const m = new Map<string, Entry[]>();
    if (d) for (let i = 0; i < 7; i++) m.set(plusDays(d.week, i), []);
    for (const e of d?.entries ?? []) m.get(e.work_date)?.push(e);
    return m;
  }, [d]);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!d) return <Loading />;
  const total = d.entries.reduce((s, e) => s + (e.hours ?? 0), 0);
  const unsubmitted = d.entries.filter((e) => (e.status === 'draft' || e.status === 'rejected') && e.clock_out).length;
  return (
    <>
      <Panel>
        <div className="clock-card">
          <Clock size={28} />
          {d.open ? (
            <>
              <div>
                <div className="big">{elapsed}</div>
                <div className="small muted">On the clock since {fmtTime(d.open.clock_in)}{d.open.project_name ? ` · ${d.open.project_name}` : ''}</div>
              </div>
              <Field label="Unpaid break (min)"><input className="input" type="number" min={0} style={{ width: 110 }} value={breakMin} onChange={(e) => setBreak(e.target.value)} /></Field>
              <button className="btn btn-primary" onClick={() => run(() => post('/api/workforce/timesheets/clock-out', { breakMinutes: Number(breakMin) || 0 }), 'Clocked out')}>Clock out</button>
            </>
          ) : (
            <>
              <div>
                <div className="big">Off the clock</div>
                <div className="small muted">
                  {d.scheduledToday.length ? `Scheduled today: ${d.scheduledToday.map((s) => `${s.project_name} ${s.start_time}–${s.end_time}`).join(', ')}` : 'Not scheduled today'}
                </div>
              </div>
              <select className="input" style={{ width: 260 }} value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
                <option value="">No project (shop / office)</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <button className="btn btn-primary" onClick={() => run(() => post('/api/workforce/timesheets/clock-in', { projectId: projectId || null }), 'Clocked in')}>Clock in</button>
            </>
          )}
        </div>
      </Panel>
      <div className="toolbar">
        <button className="btn btn-icon" aria-label="Previous week" onClick={() => setSp({ week: plusDays(d.week, -7) })}><ChevronLeft size={16} /></button>
        <strong>Week of {fmtDay(d.week)}</strong>
        <button className="btn btn-icon" aria-label="Next week" onClick={() => setSp({ week: plusDays(d.week, 7) })}><ChevronRight size={16} /></button>
        {week && <button className="btn btn-sm btn-ghost" onClick={() => setSp({})}>This week</button>}
        <span style={{ flex: 1 }} />
        <span className="muted">Total {fmtHours(total)}</span>
        <button className="btn" onClick={() => setEditing('new')}><Plus size={15} /> Add time</button>
        <button className="btn btn-primary" disabled={!unsubmitted || !!d.open} onClick={() => run(() => post('/api/workforce/timesheets/submit', { week: d.week }), 'Week submitted for approval')}>
          <Send size={15} /> Submit week{unsubmitted ? ` (${unsubmitted})` : ''}
        </button>
      </div>
      <Panel flush>
        <table className="table">
          <thead><tr><th>Day</th><th>Project</th><th>In</th><th>Out</th><th className="hide-sm">Break</th><th>Hours</th><th>Status</th><th /></tr></thead>
          <tbody>
            {[...byDay.entries()].map(([day, list]) =>
              list.length ? (
                list.map((e, i) => (
                  <tr key={e.id}>
                    <td>{i === 0 ? <b>{fmtDay(day)}</b> : ''}</td>
                    <td>{e.project_name ?? <span className="muted">No project</span>}{e.cost_code && <div className="small muted">{e.cost_code}</div>}</td>
                    <td>{fmtTime(e.clock_in)}</td>
                    <td>{e.clock_out ? fmtTime(e.clock_out) : <Badge tone="info">On clock</Badge>}</td>
                    <td className="hide-sm">{e.break_minutes} min</td>
                    <td>{fmtHours(e.hours)}</td>
                    <td><EntryStatus s={e.status} />{e.reject_reason && <div className="small" style={{ color: 'var(--danger)' }}>{e.reject_reason}</div>}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {(e.status === 'draft' || e.status === 'rejected') && e.clock_out && <button className="btn btn-sm btn-ghost" onClick={() => setEditing(e)}>Edit</button>}
                      {(e.status === 'draft' || e.status === 'rejected') && (
                        <button className="btn btn-sm btn-ghost" onClick={() => confirm('Delete this time entry?') && run(() => del(`/api/workforce/timesheets/entries/${e.id}`), 'Deleted')}>Delete</button>
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr key={day}><td><span className="muted">{fmtDay(day)}</span></td><td colSpan={7} className="muted small">—</td></tr>
              ),
            )}
          </tbody>
        </table>
      </Panel>
      <p className="small muted">Times are shown in your device's time zone. Work dates follow the company time zone ({d.timeZone}). Submitted and approved time is locked.</p>
      {editing && <EntryModal entry={editing === 'new' ? null : editing} today={d.today} onClose={() => setEditing(null)} onDone={refresh} />}
    </>
  );
}

const hhmmOf = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function EntryModal({ entry, today, onClose, onDone }: { entry: Entry | null; today: string; onClose: () => void; onDone: () => void }) {
  const projects = useProjectOptions();
  const toast = useToast();
  const [f, setF] = useState({
    workDate: entry?.work_date ?? today, startTime: entry ? hhmmOf(entry.clock_in) : '07:00', endTime: entry?.clock_out ? hhmmOf(entry.clock_out) : '15:30',
    breakMinutes: String(entry?.break_minutes ?? 30), projectId: entry?.project_id ?? '', costCode: entry?.cost_code ?? '', notes: entry?.notes ?? '',
  });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const payload = { ...f, breakMinutes: Number(f.breakMinutes) || 0, projectId: f.projectId || null, costCode: f.costCode || null, notes: f.notes || null };
    try {
      if (entry) await patch(`/api/workforce/timesheets/entries/${entry.id}`, payload);
      else await post('/api/workforce/timesheets/entries', payload);
      toast('Saved');
      onDone();
      onClose();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={entry ? 'Edit time' : 'Add time'} onClose={onClose} footer={<button className="btn btn-primary" disabled={busy} onClick={save}>Save</button>}>
      <div className="form-grid">
        <Field label="Date"><input className="input" type="date" max={today} value={f.workDate} onChange={(e) => setF({ ...f, workDate: e.target.value })} /></Field>
        <Field label="Break (min)"><input className="input" type="number" min={0} value={f.breakMinutes} onChange={(e) => setF({ ...f, breakMinutes: e.target.value })} /></Field>
        <Field label="Start"><input className="input" type="time" value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} /></Field>
        <Field label="End" hint="Earlier than the start means past midnight"><input className="input" type="time" value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} /></Field>
        <Field label="Project" full>
          <select className="input" value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}>
            <option value="">No project (shop / office)</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <Field label="Cost code"><input className="input" value={f.costCode} onChange={(e) => setF({ ...f, costCode: e.target.value })} /></Field>
        <Field label="Notes"><input className="input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
      <p className="small muted">Times are in the company time zone.</p>
    </Modal>
  );
}

interface ApprovalRow extends Entry {
  user_id: string;
  user_name: string;
  employee_number: string | null;
}

function Approvals() {
  const [sp, setSp] = useSearchParams();
  const week = sp.get('week') ?? '';
  const status = sp.get('status') ?? 'submitted';
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['timesheet-approvals', week, status], queryFn: () => get<{ week: string; items: ApprovalRow[]; selfId: string }>(`/api/workforce/timesheets/approvals?${new URLSearchParams({ week, status })}`) });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const d = q.data;
  const groups = useMemo(() => {
    const m = new Map<string, ApprovalRow[]>();
    for (const r of d?.items ?? []) m.set(r.user_id, [...(m.get(r.user_id) ?? []), r]);
    return [...m.values()];
  }, [d]);
  const decide = async (action: 'approve' | 'reject') => {
    try {
      await post('/api/workforce/timesheets/decide', { entryIds: [...sel], action, reason: action === 'reject' ? reason : undefined });
      toast(action === 'approve' ? 'Approved' : 'Returned to employees');
      setSel(new Set());
      setRejecting(false);
      setReason('');
      qc.invalidateQueries({ queryKey: ['timesheet-approvals'] });
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  if (q.error) return <ErrorBox error={q.error} />;
  if (!d) return <Loading />;
  const toggle = (ids: string[], on: boolean) => {
    const s = new Set(sel);
    for (const id of ids) on ? s.add(id) : s.delete(id);
    setSel(s);
  };
  return (
    <>
      <div className="toolbar">
        <button className="btn btn-icon" aria-label="Previous week" onClick={() => setSp({ week: plusDays(d.week, -7), status })}><ChevronLeft size={16} /></button>
        <strong>Week of {fmtDay(d.week)}</strong>
        <button className="btn btn-icon" aria-label="Next week" onClick={() => setSp({ week: plusDays(d.week, 7), status })}><ChevronRight size={16} /></button>
        <select className="input" style={{ width: 150 }} value={status} onChange={(e) => setSp({ week: d.week, status: e.target.value })} aria-label="Status">
          <option value="submitted">Submitted</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="draft">Not submitted</option><option value="all">All</option>
        </select>
        <span style={{ flex: 1 }} />
        <a className="btn" href={`/api/workforce/timesheets/export?week=${d.week}`}><Download size={15} /> Export approved (CSV)</a>
        <button className="btn" disabled={!sel.size} onClick={() => setRejecting(true)}>Return…</button>
        <button className="btn btn-primary" disabled={!sel.size} onClick={() => decide('approve')}>Approve {sel.size || ''}</button>
      </div>
      {!groups.length ? (
        <Panel><Empty title="No time entries match" /></Panel>
      ) : (
        groups.map((g) => {
          const selectable = g.filter((r) => r.user_id !== d.selfId && (r.status === 'submitted' || r.status === 'approved')).map((r) => r.id);
          return (
            <Panel key={g[0].user_id} title={<><input type="checkbox" aria-label={`Select all for ${g[0].user_name}`} disabled={!selectable.length} checked={selectable.length > 0 && selectable.every((id) => sel.has(id))} onChange={(e) => toggle(selectable, e.target.checked)} /> {g[0].user_name}{g[0].employee_number ? ` · #${g[0].employee_number}` : ''}</>} actions={<span className="muted">{fmtHours(g.reduce((s, r) => s + (r.hours ?? 0), 0))}</span>} flush>
              <table className="table compact">
                <tbody>
                  {g.map((r) => (
                    <tr key={r.id}>
                      <td style={{ width: 28 }}><input type="checkbox" aria-label="Select" disabled={!selectable.includes(r.id)} checked={sel.has(r.id)} onChange={(e) => toggle([r.id], e.target.checked)} /></td>
                      <td>{fmtDay(r.work_date)}</td>
                      <td>{r.project_name ?? '—'}{r.cost_code ? <span className="small muted"> · {r.cost_code}</span> : null}</td>
                      <td>{fmtTime(r.clock_in)}–{fmtTime(r.clock_out)}</td>
                      <td className="hide-sm">{r.break_minutes} min</td>
                      <td>{fmtHours(r.hours)}</td>
                      <td>{r.source === 'manual' && <Badge>Manual</Badge>} <EntryStatus s={r.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          );
        })
      )}
      {rejecting && (
        <Modal title={`Return ${sel.size} entries`} onClose={() => setRejecting(false)} footer={<button className="btn btn-primary" disabled={!reason.trim()} onClick={() => decide('reject')}>Return for changes</button>}>
          <Field label="Reason (sent to the employee)" full><textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </Modal>
      )}
    </>
  );
}

export default function TimesheetsPage() {
  return (
    <div className="page">
      <PageHeader title="Timesheets" sub={<Link to="/schedule?mine=1">My schedule</Link>} />
      <Tabs />
      <Routes>
        <Route index element={<MyTime />} />
        <Route path="approvals" element={<Approvals />} />
      </Routes>
    </div>
  );
}
