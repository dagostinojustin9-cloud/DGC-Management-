import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeftRight, ChevronLeft, ChevronRight, Coffee, Download, MapPin, Phone, Play, Plus, Send, Square, Users } from 'lucide-react';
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
  break_started_at?: string | null;
  hours: number | null;
  regular?: number | null;
  overtime?: number | null;
  cost_code: string | null;
  notes: string | null;
  source: string;
  status: string;
  reject_reason: string | null;
  approved_by_name?: string | null;
  entered_by_name?: string | null;
  clock_in_distance_m?: number | null;
  clock_out_distance_m?: number | null;
}
interface CostCode {
  code: string;
  name: string;
}
interface Mine {
  week: string;
  today: string;
  timeZone: string;
  entries: Entry[];
  open: Entry | null;
  scheduledToday: { project_id: string; project_name: string; start_time: string; end_time: string }[];
  totals: { regular: number; overtime: number };
  rules: { dailyOtHours: number; weeklyOtHours: number };
  costCodes: CostCode[];
  requireLocation: boolean;
  requireCostCode: boolean;
  geofenceMeters: number;
  canCrew: boolean;
}

const TONE: Record<string, 'ok' | 'warn' | 'danger' | 'info' | undefined> = { draft: undefined, submitted: 'info', approved: 'ok', rejected: 'danger' };
const STATUS_LABEL: Record<string, string> = { draft: 'Not submitted', submitted: 'Submitted', approved: 'Approved', rejected: 'Returned' };
export const EntryStatus = ({ s }: { s: string }) => <Badge tone={TONE[s]}>{STATUS_LABEL[s] ?? s}</Badge>;

const fmtDist = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
const rulesText = (r: Mine['rules']) =>
  [r.dailyOtHours ? `after ${r.dailyOtHours} h a day` : '', r.weeklyOtHours ? `after ${r.weeklyOtHours} h a week` : ''].filter(Boolean).join(' and ') || 'not calculated';

function Tabs() {
  const { can } = useAuth();
  const crew = can('timesheets.crew');
  const approve = can('timesheets.approve');
  if (!crew && !approve) return null;
  return (
    <nav className="tabs">
      <NavLink end to="/timesheets" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>My time</NavLink>
      {crew && <NavLink to="/timesheets/crew" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>Crew clock</NavLink>}
      {approve && <NavLink to="/timesheets/approvals" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>Approvals</NavLink>}
    </nav>
  );
}

function useElapsed(since: string | null | undefined, step = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!since) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), step);
    return () => clearInterval(t);
  }, [since, step]);
  if (!since) return { text: '', minutes: 0 };
  const sec = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return { text: `${h}:${String(m).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`, minutes: Math.floor(sec / 60) };
}

type Geo = { lat: number; lng: number; accuracy: number } | null;
const LOC_PREF = 'dgc.timecards.shareLocation';

/** Reads the device location once (only when the person has allowed it). */
function getLocation(): Promise<Geo> {
  if (!('geolocation' in navigator)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 10_000);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        clearTimeout(timer);
        resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) });
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: 9000, maximumAge: 60_000 },
    );
  });
}

function ProjectSelect({ value, onChange, projects, label = 'Project' }: { value: string; onChange: (v: string) => void; projects: ReturnType<typeof useProjectOptions>; label?: string }) {
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      <option value="">No project (shop / office)</option>
      {projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.number ? `${p.number} · ` : ''}
          {p.name}
        </option>
      ))}
    </select>
  );
}

function CostCodeSelect({ value, onChange, codes, required }: { value: string; onChange: (v: string) => void; codes: CostCode[]; required?: boolean }) {
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Cost code">
      <option value="">{required ? 'Choose a cost code…' : 'No cost code'}</option>
      {codes.map((c) => (
        <option key={c.code} value={c.code}>
          {c.code} · {c.name}
        </option>
      ))}
    </select>
  );
}

function MyTime() {
  const [sp, setSp] = useSearchParams();
  const week = sp.get('week') ?? '';
  const qc = useQueryClient();
  const toast = useToast();
  const projects = useProjectOptions();
  const q = useQuery({ queryKey: ['timesheet', week], queryFn: () => get<Mine>(`/api/workforce/timesheets/me${week ? `?week=${week}` : ''}`), refetchInterval: 60_000 });
  const [projectId, setProjectId] = useState('');
  const [costCode, setCostCode] = useState('');
  const [shareLoc, setShareLoc] = useState(() => localStorage.getItem(LOC_PREF) !== '0');
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<Entry | 'new' | null>(null);
  const [switching, setSwitching] = useState(false);
  const [clockingOut, setClockingOut] = useState(false);
  const d = q.data;
  const work = useElapsed(d?.open?.clock_in);
  const brk = useElapsed(d?.open?.break_started_at);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['timesheet'] });
    qc.invalidateQueries({ queryKey: ['clock-status'] });
  };
  useEffect(() => localStorage.setItem(LOC_PREF, shareLoc ? '1' : '0'), [shareLoc]);
  useEffect(() => {
    if (!projectId && d?.scheduledToday[0]) setProjectId(d.scheduledToday[0].project_id);
  }, [d, projectId]);

  const withLocation = async () => (shareLoc || d?.requireLocation ? getLocation() : null);
  const act = async (key: string, fn: (loc: Geo) => Promise<{ outside?: boolean; distance?: number | null } | unknown>, msg: string) => {
    setBusy(key);
    try {
      const loc = key === 'break' ? null : await withLocation();
      if (d?.requireLocation && key !== 'break' && !loc) throw new Error('Your company requires your location. Allow location access for this site in your browser and try again.');
      const r = (await fn(loc)) as { outside?: boolean; distance?: number | null } | undefined;
      toast(r?.outside && r.distance ? `${msg}. Recorded ${fmtDist(r.distance)} from the job site; your approver will see this.` : msg);
      refresh();
    } catch (e) {
      toast(errMsg(e), true);
    }
    setBusy(null);
  };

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
  const returned = d.entries.filter((e) => e.status === 'rejected');
  const open = d.open;
  const onBreak = !!open?.break_started_at;
  const costName = (c: string | null) => (c ? `${c}${d.costCodes.find((x) => x.code === c) ? ` · ${d.costCodes.find((x) => x.code === c)!.name}` : ''}` : '');

  return (
    <>
      {returned.length > 0 && (
        <div className="alert alert-danger">
          {returned.length} entr{returned.length === 1 ? 'y was' : 'ies were'} returned for changes: <strong>{returned[0].reject_reason}</strong>. Edit and submit the week again.
        </div>
      )}
      <Panel>
        <div className={`timeclock ${open ? (onBreak ? 'on-break' : 'working') : 'off'}`}>
          <div className="timeclock-status">
            <span className="timeclock-dot" />
            <div>
              <div className="timeclock-label">{open ? (onBreak ? 'On break' : 'Working') : 'Off the clock'}</div>
              {open ? (
                <>
                  <div className="timeclock-timer" aria-live="off">{onBreak ? brk.text : work.text}</div>
                  <div className="small muted">
                    {onBreak ? `Break started ${fmtTime(open.break_started_at!)} · on the clock since ${fmtTime(open.clock_in)}` : `Since ${fmtTime(open.clock_in)}`}
                    {open.project_name ? ` · ${open.project_name}` : ' · No project'}
                    {open.cost_code ? ` · ${costName(open.cost_code)}` : ''}
                    {open.break_minutes > 0 && ` · ${open.break_minutes} min break so far`}
                  </div>
                </>
              ) : (
                <div className="small muted">
                  {d.scheduledToday.length ? `Scheduled today: ${d.scheduledToday.map((s) => `${s.project_name} ${s.start_time}–${s.end_time}`).join(', ')}` : 'Not scheduled today'}
                </div>
              )}
            </div>
          </div>
          {open ? (
            <div className="timeclock-actions">
              {onBreak ? (
                <button className="btn btn-lg btn-primary" disabled={!!busy} onClick={() => act('break', () => post('/api/workforce/timesheets/break', { action: 'end' }), 'Break ended')}>
                  <Play size={17} /> End break
                </button>
              ) : (
                <button className="btn btn-lg" disabled={!!busy} onClick={() => act('break', () => post('/api/workforce/timesheets/break', { action: 'start' }), 'Break started')}>
                  <Coffee size={17} /> Start break
                </button>
              )}
              <button className="btn btn-lg" disabled={!!busy} onClick={() => setSwitching(true)}>
                <ArrowLeftRight size={17} /> Switch job
              </button>
              <button className="btn btn-lg btn-danger-solid" disabled={!!busy} onClick={() => setClockingOut(true)}>
                <Square size={15} /> Clock out
              </button>
            </div>
          ) : (
            <div className="timeclock-actions">
              <ProjectSelect value={projectId} onChange={setProjectId} projects={projects} />
              {d.costCodes.length > 0 && <CostCodeSelect value={costCode} onChange={setCostCode} codes={d.costCodes} required={d.requireCostCode} />}
              <button
                className="btn btn-lg btn-primary timeclock-in"
                disabled={!!busy || (d.requireCostCode && !costCode)}
                onClick={() => act('in', (location) => post('/api/workforce/timesheets/clock-in', { projectId: projectId || null, costCode: costCode || null, location }), 'Clocked in')}
              >
                <Play size={17} /> {busy === 'in' ? 'Clocking in…' : 'Clock in'}
              </button>
            </div>
          )}
          <label className="check small timeclock-loc">
            <input type="checkbox" checked={shareLoc || d.requireLocation} disabled={d.requireLocation} onChange={(e) => setShareLoc(e.target.checked)} />
            <MapPin size={13} /> {d.requireLocation ? 'Your company records your location when you clock in and out.' : 'Record my location when I clock in or out (only at that moment, never in between).'}
          </label>
        </div>
      </Panel>

      <div className="toolbar">
        <button className="btn btn-icon" aria-label="Previous week" onClick={() => setSp({ week: plusDays(d.week, -7) })}><ChevronLeft size={16} /></button>
        <strong>Week of {fmtDay(d.week)}</strong>
        <button className="btn btn-icon" aria-label="Next week" onClick={() => setSp({ week: plusDays(d.week, 7) })}><ChevronRight size={16} /></button>
        {week && <button className="btn btn-sm btn-ghost" onClick={() => setSp({})}>This week</button>}
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={() => setEditing('new')}><Plus size={15} /> Add missed time</button>
        <button className="btn btn-primary" disabled={!unsubmitted || !!open} title={open ? 'Clock out first' : undefined} onClick={() => act('break', () => post('/api/workforce/timesheets/submit', { week: d.week }), 'Week submitted for approval')}>
          <Send size={15} /> Submit week{unsubmitted ? ` (${unsubmitted})` : ''}
        </button>
      </div>

      <div className="grid grid-4">
        <div className="kpi"><div className="label">Total</div><div className="value">{fmtHours(total)}</div></div>
        <div className="kpi"><div className="label">Regular</div><div className="value">{fmtHours(d.totals.regular)}</div></div>
        <div className="kpi"><div className="label">Overtime</div><div className="value" style={d.totals.overtime ? { color: 'var(--brand)' } : undefined}>{fmtHours(d.totals.overtime)}</div><div className="small muted">Overtime {rulesText(d.rules)}</div></div>
        <div className="kpi"><div className="label">Status</div><div className="value" style={{ fontSize: 18 }}>{unsubmitted ? `${unsubmitted} to submit` : d.entries.length ? 'All submitted' : 'No time yet'}</div></div>
      </div>

      <div className="stack">
        {[...byDay.entries()].map(([day, list]) => {
          const dayTotal = list.reduce((n, e) => n + (e.hours ?? 0), 0);
          const isToday = day === d.today;
          return (
            <div key={day} className={`day-card ${isToday ? 'today' : ''} ${list.length ? '' : 'empty'}`}>
              <div className="day-head">
                <strong>{fmtDay(day)}</strong>
                {isToday && <Badge tone="brand">Today</Badge>}
                <span style={{ flex: 1 }} />
                <span className="muted">{list.length ? fmtHours(dayTotal) : 'No time'}</span>
              </div>
              {list.map((e) => (
                <div key={e.id} className="day-entry">
                  <div className="day-entry-time">
                    {fmtTime(e.clock_in)} – {e.clock_out ? fmtTime(e.clock_out) : <Badge tone="info">On the clock</Badge>}
                    <div className="small muted">{e.break_minutes ? `${e.break_minutes} min break` : 'No break'}</div>
                  </div>
                  <div className="day-entry-job">
                    {e.project_name ?? <span className="muted">No project</span>}
                    <div className="small muted">
                      {costName(e.cost_code)}
                      {e.entered_by_name && ` · clocked by ${e.entered_by_name}`}
                      {e.source === 'manual' && ' · entered by hand'}
                      {(e.clock_in_distance_m ?? 0) > d.geofenceMeters && ` · clock-in ${fmtDist(e.clock_in_distance_m!)} from site`}
                    </div>
                  </div>
                  <div className="day-entry-hours">
                    {fmtHours(e.hours)}
                    {!!e.overtime && <div className="small" style={{ color: 'var(--brand)' }}>{fmtHours(e.overtime)} OT</div>}
                  </div>
                  <div className="day-entry-status">
                    <EntryStatus s={e.status} />
                  </div>
                  <div className="day-entry-actions">
                    {(e.status === 'draft' || e.status === 'rejected') && e.clock_out && <button className="btn btn-sm btn-ghost" onClick={() => setEditing(e)}>Edit</button>}
                    {(e.status === 'draft' || e.status === 'rejected') && e.clock_out && (
                      <button className="btn btn-sm btn-ghost" onClick={() => confirm('Delete this time entry?') && act('break', () => del(`/api/workforce/timesheets/entries/${e.id}`), 'Deleted')}>Delete</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <p className="small muted">Times are shown in your device's time zone. Work dates follow the company time zone ({d.timeZone}). Submitted and approved time is locked; ask your approver to return it if something needs fixing.</p>
      {editing && <EntryModal entry={editing === 'new' ? null : editing} today={d.today} codes={d.costCodes} onClose={() => setEditing(null)} onDone={refresh} />}
      {switching && open && (
        <SwitchModal
          open={open}
          codes={d.costCodes}
          requireCostCode={d.requireCostCode}
          projects={projects}
          onClose={() => setSwitching(false)}
          onSwitch={(pid, code) => {
            setSwitching(false);
            void act('switch', (location) => post('/api/workforce/timesheets/switch', { projectId: pid || null, costCode: code || null, location }), 'Switched job');
          }}
        />
      )}
      {clockingOut && open && (
        <ClockOutModal
          open={open}
          minutes={work.minutes}
          onClose={() => setClockingOut(false)}
          onConfirm={(breakMinutes, notes) => {
            setClockingOut(false);
            void act('out', (location) => post('/api/workforce/timesheets/clock-out', { breakMinutes, notes: notes || null, location }), 'Clocked out');
          }}
        />
      )}
    </>
  );
}

function SwitchModal({ open, codes, requireCostCode, projects, onClose, onSwitch }: { open: Entry; codes: CostCode[]; requireCostCode: boolean; projects: ReturnType<typeof useProjectOptions>; onClose: () => void; onSwitch: (projectId: string, costCode: string) => void }) {
  const [pid, setPid] = useState(open.project_id ?? '');
  const [code, setCode] = useState('');
  const same = (pid || null) === open.project_id && (code || null) === (open.cost_code ?? null);
  return (
    <Modal title="Switch job" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={same || (requireCostCode && !code)} onClick={() => onSwitch(pid, code)}>Switch now</button></>}>
      <div className="stack">
        <p className="small muted">Your time on {open.project_name ?? 'no project'}{open.cost_code ? ` (${open.cost_code})` : ''} ends now and new time starts on the job you choose. You stay on the clock.</p>
        <Field label="Project"><ProjectSelect value={pid} onChange={setPid} projects={projects} /></Field>
        {codes.length > 0 && <Field label="Cost code"><CostCodeSelect value={code} onChange={setCode} codes={codes} required={requireCostCode} /></Field>}
      </div>
    </Modal>
  );
}

function ClockOutModal({ open, minutes, onClose, onConfirm }: { open: Entry; minutes: number; onClose: () => void; onConfirm: (breakMinutes: number | null, notes: string) => void }) {
  const recorded = open.break_minutes + (open.break_started_at ? Math.max(0, Math.round((Date.now() - Date.parse(open.break_started_at)) / 60_000)) : 0);
  // Recorded breaks are used as-is. Without any, suggest the usual 30-minute unpaid break only for shifts of six hours or more.
  const [breakMin, setBreak] = useState(String(recorded || (minutes >= 360 ? 30 : 0)));
  const [notes, setNotes] = useState('');
  const worked = Math.max(0, minutes - (Number(breakMin) || 0));
  return (
    <Modal title="Clock out" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={() => onConfirm(Number(breakMin) || 0, notes)}>Clock out</button></>}>
      <div className="stack">
        <div className="timeclock-summary">
          <div><div className="small muted">On the clock</div><strong>{Math.floor(minutes / 60)} h {minutes % 60} min</strong></div>
          <div><div className="small muted">Paid time</div><strong>{Math.floor(worked / 60)} h {worked % 60} min</strong></div>
        </div>
        <Field label="Unpaid break (minutes)" hint={recorded ? `You recorded ${recorded} min of breaks today.` : 'Enter any unpaid break you took.'}>
          <input className="input" type="number" min={0} max={600} value={breakMin} onChange={(e) => setBreak(e.target.value)} />
        </Field>
        <Field label="Notes (optional)">
          <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} placeholder="e.g. Left early for inspection" />
        </Field>
      </div>
    </Modal>
  );
}

const hhmmOf = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function EntryModal({ entry, today, codes, onClose, onDone }: { entry: Entry | null; today: string; codes: CostCode[]; onClose: () => void; onDone: () => void }) {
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
    <Modal title={entry ? 'Edit time' : 'Add missed time'} onClose={onClose} footer={<button className="btn btn-primary" disabled={busy} onClick={save}>Save</button>}>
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
        <Field label="Cost code">{codes.length ? <CostCodeSelect value={f.costCode} onChange={(v) => setF({ ...f, costCode: v })} codes={codes} /> : <input className="input" value={f.costCode} onChange={(e) => setF({ ...f, costCode: e.target.value })} />}</Field>
        <Field label="Notes"><input className="input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
      <p className="small muted">Times are in the company time zone.</p>
    </Modal>
  );
}

interface CrewRow {
  id: string;
  name: string;
  title: string | null;
  scheduled: string | null;
  entry_id: string | null;
  open_project_id: string | null;
  open_project_name: string | null;
  clock_in: string | null;
  cost_code: string | null;
  break_started_at: string | null;
  hours_today: number;
}

function CrewClock() {
  const projects = useProjectOptions();
  const [sp, setSp] = useSearchParams();
  const projectId = sp.get('project') ?? '';
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['crew-clock', projectId],
    queryFn: () => get<{ today: string; items: CrewRow[]; costCodes: CostCode[] }>(`/api/workforce/timesheets/crew?projectId=${projectId}`),
    enabled: !!projectId,
    refetchInterval: 30_000,
  });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [code, setCode] = useState('');
  const [breakMin, setBreak] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!projectId && projects[0]) setSp({ project: projects[0].id }, { replace: true });
  }, [projectId, projects, setSp]);
  useEffect(() => setSel(new Set()), [projectId]);
  const items = q.data?.items ?? [];
  const chosen = items.filter((r) => sel.has(r.id));
  const canIn = chosen.filter((r) => !r.entry_id);
  const canOut = chosen.filter((r) => r.entry_id);
  const run = async (fn: (location: Geo) => Promise<{ clockedIn?: string[]; clockedOut?: unknown[]; skipped: { name?: string; userId: string; reason: string }[] }>, verb: string) => {
    setBusy(true);
    try {
      const loc = localStorage.getItem(LOC_PREF) !== '0' ? await getLocation() : null;
      const r = await fn(loc);
      const n = (r.clockedIn ?? r.clockedOut ?? []).length;
      toast(`${verb} ${n} ${n === 1 ? 'person' : 'people'}${r.skipped.length ? ` · skipped ${r.skipped.length}: ${r.skipped.map((x) => `${items.find((i) => i.id === x.userId)?.name ?? x.name} (${x.reason.toLowerCase()})`).join(', ')}` : ''}`, !n);
      setSel(new Set());
      qc.invalidateQueries({ queryKey: ['crew-clock'] });
    } catch (e) {
      toast(errMsg(e), true);
    }
    setBusy(false);
  };
  const toggleAll = (on: boolean) => setSel(on ? new Set(items.map((r) => r.id)) : new Set());
  return (
    <>
      <div className="toolbar">
        <div style={{ minWidth: 260 }}>
          <select className="input" value={projectId} onChange={(e) => setSp({ project: e.target.value })} aria-label="Project">
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.number ? `${p.number} · ` : ''}
                {p.name}
              </option>
            ))}
          </select>
        </div>
        {(q.data?.costCodes.length ?? 0) > 0 && (
          <div style={{ minWidth: 220 }}>
            <CostCodeSelect value={code} onChange={setCode} codes={q.data!.costCodes} />
          </div>
        )}
        <span style={{ flex: 1 }} />
        <button className="btn btn-primary" disabled={busy || !canIn.length} onClick={() => run((location) => post('/api/workforce/timesheets/crew/clock-in', { projectId, costCode: code || null, userIds: canIn.map((r) => r.id), location }), 'Clocked in')}>
          <Play size={15} /> Clock in {canIn.length || ''}
        </button>
        <label className="small" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          Break
          <input className="input input-sm" type="number" min={0} max={600} style={{ width: 70 }} placeholder="auto" value={breakMin} onChange={(e) => setBreak(e.target.value)} aria-label="Unpaid break minutes for clock-out (leave blank to use the breaks each person recorded)" title="Leave blank to use the breaks each person recorded" />
          min
        </label>
        <button className="btn" disabled={busy || !canOut.length} onClick={() => run((location) => post('/api/workforce/timesheets/crew/clock-out', { userIds: canOut.map((r) => r.id), breakMinutes: breakMin.trim() === '' ? null : Number(breakMin) || 0, location }), 'Clocked out')}>
          <Square size={13} /> Clock out {canOut.length || ''}
        </button>
      </div>
      <Panel flush title={<><Users size={16} /> Crew for today</>} actions={<span className="small muted">People on the project team or scheduled here today. Everyone you clock in or out is notified.</span>}>
        {q.isLoading && <Loading />}
        {q.data && !items.length && <Empty title="Nobody on this project yet">Add people to the project team or schedule them on the crew schedule.</Empty>}
        {items.length > 0 && (
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 30 }}><input type="checkbox" aria-label="Select everyone" checked={sel.size === items.length} onChange={(e) => toggleAll(e.target.checked)} /></th>
                <th>Person</th>
                <th>Scheduled</th>
                <th>Now</th>
                <th>Hours today</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => setSel((s) => { const n = new Set(s); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })}>
                  <td><input type="checkbox" aria-label={`Select ${r.name}`} checked={sel.has(r.id)} onChange={() => {}} /></td>
                  <td>{r.name}<div className="small muted">{r.title}</div></td>
                  <td>{r.scheduled ?? <span className="muted">—</span>}</td>
                  <td>
                    {r.entry_id ? (
                      <>
                        <Badge tone={r.break_started_at ? 'warn' : 'ok'}>{r.break_started_at ? 'On break' : 'Working'}</Badge>{' '}
                        <span className="small">since {fmtTime(r.clock_in!)}{r.open_project_id !== projectId ? ` · ${r.open_project_name ?? 'no project'}` : ''}{r.cost_code ? ` · ${r.cost_code}` : ''}</span>
                      </>
                    ) : (
                      <span className="muted">Off the clock</span>
                    )}
                  </td>
                  <td>{fmtHours(r.hours_today)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}

interface ApprovalRow extends Entry {
  user_id: string;
  user_name: string;
  employee_number: string | null;
  phone: string | null;
  mobile: string | null;
  flags: string[];
}
interface ApprovalData {
  week: string;
  items: ApprovalRow[];
  people: { userId: string; name: string; hours: number; regular: number; overtime: number; statuses: string[] }[];
  rules: Mine['rules'];
  geofenceMeters: number;
  selfId: string;
}
const FLAG: Record<string, { label: string; tone: 'warn' | 'info' | 'danger' | undefined; hint: string }> = {
  manual: { label: 'Entered by hand', tone: undefined, hint: 'Typed in rather than clocked' },
  crew: { label: 'Crew clock', tone: 'info', hint: 'Clocked in or out by a foreman' },
  outside: { label: 'Away from site', tone: 'warn', hint: 'Location at clock in or out was outside the job-site radius' },
  long: { label: 'Over 12 h', tone: 'danger', hint: 'Unusually long entry' },
};

function Approvals() {
  const [sp, setSp] = useSearchParams();
  const week = sp.get('week') ?? '';
  const status = sp.get('status') ?? 'submitted';
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['timesheet-approvals', week, status], queryFn: () => get<ApprovalData>(`/api/workforce/timesheets/approvals?${new URLSearchParams({ week, status })}`) });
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
  const flagged = d.items.filter((r) => r.flags.length).length;
  return (
    <>
      <div className="toolbar">
        <button className="btn btn-icon" aria-label="Previous week" onClick={() => setSp({ week: plusDays(d.week, -7), status })}><ChevronLeft size={16} /></button>
        <strong>Week of {fmtDay(d.week)}</strong>
        <button className="btn btn-icon" aria-label="Next week" onClick={() => setSp({ week: plusDays(d.week, 7), status })}><ChevronRight size={16} /></button>
        <select className="input" style={{ width: 150 }} value={status} onChange={(e) => setSp({ week: d.week, status: e.target.value })} aria-label="Status">
          <option value="submitted">Submitted</option><option value="approved">Approved</option><option value="rejected">Returned</option><option value="draft">Not submitted</option><option value="all">All</option>
        </select>
        <span style={{ flex: 1 }} />
        <a className="btn" href={`/api/workforce/timesheets/export?week=${d.week}`} title="Every approved entry with in/out times, regular and overtime"><Download size={15} /> Payroll detail (CSV)</a>
        <a className="btn" href={`/api/workforce/timesheets/export?week=${d.week}&format=summary`} title="Approved hours by person, project and cost code"><Download size={15} /> Job cost summary (CSV)</a>
      </div>
      <div className="toolbar">
        <span className="small muted">Overtime {rulesText(d.rules)}{flagged ? ` · ${flagged} entr${flagged === 1 ? 'y needs' : 'ies need'} a closer look` : ''}</span>
        <span style={{ flex: 1 }} />
        <button className="btn" disabled={!sel.size} onClick={() => setRejecting(true)}>Return…</button>
        <button className="btn btn-primary" disabled={!sel.size} onClick={() => decide('approve')}>Approve {sel.size || ''}</button>
      </div>
      {!groups.length ? (
        <Panel><Empty title="No time entries match">{status === 'submitted' ? 'Nothing is waiting for approval this week.' : 'Try another week or status.'}</Empty></Panel>
      ) : (
        groups.map((g) => {
          const selectable = g.filter((r) => r.user_id !== d.selfId && (r.status === 'submitted' || r.status === 'approved')).map((r) => r.id);
          const person = d.people.find((p) => p.userId === g[0].user_id);
          const phone = g[0].mobile || g[0].phone;
          return (
            <Panel
              key={g[0].user_id}
              title={
                <>
                  <input type="checkbox" aria-label={`Select all for ${g[0].user_name}`} disabled={!selectable.length} checked={selectable.length > 0 && selectable.every((id) => sel.has(id))} onChange={(e) => toggle(selectable, e.target.checked)} /> {g[0].user_name}
                  {g[0].employee_number ? <span className="muted small"> · #{g[0].employee_number}</span> : null}
                  {phone && <a className="btn btn-sm btn-ghost" href={`tel:${phone}`} title={`Call ${phone}`} onClick={(e) => e.stopPropagation()}><Phone size={13} /></a>}
                </>
              }
              actions={person && <span className="small">Week: <b>{fmtHours(person.hours)}</b> · {fmtHours(person.regular)} reg{person.overtime ? <> · <b style={{ color: 'var(--brand)' }}>{fmtHours(person.overtime)} OT</b></> : null}</span>}
              flush
            >
              <table className="table compact">
                <tbody>
                  {g.map((r) => (
                    <tr key={r.id}>
                      <td style={{ width: 28 }}><input type="checkbox" aria-label="Select" disabled={!selectable.includes(r.id)} checked={sel.has(r.id)} onChange={(e) => toggle([r.id], e.target.checked)} /></td>
                      <td>{fmtDay(r.work_date)}</td>
                      <td>{r.project_name ?? '—'}{r.cost_code ? <span className="small muted"> · {r.cost_code}</span> : null}{r.notes ? <div className="small muted">{r.notes}</div> : null}</td>
                      <td>{fmtTime(r.clock_in)}–{fmtTime(r.clock_out)}</td>
                      <td className="hide-sm">{r.break_minutes} min</td>
                      <td>{fmtHours(r.hours)}{r.overtime ? <div className="small" style={{ color: 'var(--brand)' }}>{fmtHours(r.overtime)} OT</div> : null}</td>
                      <td>
                        {r.flags.map((f) => (
                          <span key={f} title={FLAG[f]?.hint}>
                            <Badge tone={FLAG[f]?.tone}>{f === 'outside' && <AlertTriangle size={11} />} {f === 'crew' && r.entered_by_name ? `By ${r.entered_by_name}` : FLAG[f]?.label ?? f}</Badge>{' '}
                          </span>
                        ))}
                        <EntryStatus s={r.status} />
                      </td>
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
        <Route path="crew" element={<CrewClock />} />
        <Route path="approvals" element={<Approvals />} />
      </Routes>
    </div>
  );
}
