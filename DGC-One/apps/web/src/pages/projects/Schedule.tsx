import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Diamond, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { del, get, patch, post } from '../../lib/api';
import { daysBetween, fmtDate, fmtShort, parseDay, toDayStr, todayStr } from '../../lib/format';
import { Badge, Empty, Field, Loading, Modal, Panel, Progress, errMsg, useToast } from '../../components/ui';
import { usePeople } from './ProjectForm';

export interface Task {
  id: string;
  name: string;
  description: string | null;
  assignee_id: string | null;
  assignee_name: string | null;
  start_date: string | null;
  end_date: string | null;
  actual_start: string | null;
  actual_end: string | null;
  percent_complete: number;
  status: 'not_started' | 'in_progress' | 'blocked' | 'done';
  priority: string;
  depends_on: string[];
  sort_order: number;
}
export interface Milestone {
  id: string;
  name: string;
  due_date: string;
  completed_at: string | null;
}

const STATUS_LABEL: Record<Task['status'], string> = {
  not_started: 'Not started',
  in_progress: 'In progress',
  blocked: 'Blocked',
  done: 'Done',
};

/** Planned % complete for a task today (linear over its planned duration). */
export function plannedPct(t: { start_date: string | null; end_date: string | null }, today = todayStr()): number | null {
  if (!t.start_date || !t.end_date) return null;
  if (today <= t.start_date) return 0;
  if (today >= t.end_date) return 100;
  const total = daysBetween(t.start_date, t.end_date) || 1;
  return Math.round((daysBetween(t.start_date, today) / total) * 100);
}

export function isTaskBehind(t: Task): boolean {
  const p = plannedPct(t);
  return t.status !== 'done' && p !== null && t.percent_complete + 10 < p;
}

function Gantt({ tasks, milestones, onTask, zoom }: { tasks: Task[]; milestones: Milestone[]; onTask: (t: Task) => void; zoom: number }) {
  const chartRef = useRef<HTMLDivElement>(null);
  // Scroll so that "today" is in view (about a third from the left).
  useEffect(() => {
    const el = chartRef.current;
    const today = el?.querySelector<HTMLElement>('.gantt-today');
    if (el && today) el.scrollLeft = Math.max(0, today.offsetLeft - el.clientWidth / 3);
  }, [zoom, tasks.length]);
  const dated = tasks.filter((t) => t.start_date && t.end_date);
  const dates = [
    ...dated.flatMap((t) => [t.start_date!, t.end_date!, t.actual_start, t.actual_end].filter(Boolean) as string[]),
    ...milestones.map((m) => m.due_date),
    todayStr(),
  ].sort();
  if (!dated.length) return <Empty title="No scheduled tasks yet" >Add tasks with start and end dates to build the Gantt chart.</Empty>;
  const start = parseDay(dates[0]);
  start.setDate(start.getDate() - 7);
  const end = parseDay(dates[dates.length - 1]);
  end.setDate(end.getDate() + 14);
  const dayPx = zoom;
  const totalDays = Math.round((end.getTime() - start.getTime()) / 86400000);
  const x = (s: string) => Math.round((parseDay(s).getTime() - start.getTime()) / 86400000) * dayPx;
  const rowH = 34;
  const months: { label: string; left: number }[] = [];
  const m = new Date(start.getFullYear(), start.getMonth(), 1);
  while (m <= end) {
    const left = Math.round((m.getTime() - start.getTime()) / 86400000) * dayPx;
    if (left >= 0) months.push({ label: m.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }), left });
    m.setMonth(m.getMonth() + 1);
  }
  const rows: ({ kind: 'task'; t: Task } | { kind: 'ms'; m: Milestone })[] = [
    ...tasks.map((t) => ({ kind: 'task' as const, t })),
    ...milestones.map((mm) => ({ kind: 'ms' as const, m: mm })),
  ];
  return (
    <div className="gantt">
      <div className="gantt-names">
        <div className="gantt-row gantt-head">Activity</div>
        {rows.map((r) =>
          r.kind === 'task' ? (
            <div key={r.t.id} className="gantt-row" style={{ cursor: 'pointer' }} onClick={() => onTask(r.t)} title={r.t.name}>
              <span className="truncate" style={{ flex: 1 }}>
                {r.t.name}
              </span>
              <span className="small muted">{Math.round(r.t.percent_complete)}%</span>
            </div>
          ) : (
            <div key={r.m.id} className="gantt-row">
              <Diamond size={12} />
              <span className="truncate" style={{ flex: 1 }}>
                {r.m.name}
              </span>
              {r.m.completed_at && <Badge tone="ok">Done</Badge>}
            </div>
          ),
        )}
      </div>
      <div className="gantt-chart" ref={chartRef}>
        <div className="gantt-canvas" style={{ width: totalDays * dayPx, height: 40 + rows.length * rowH }}>
          {months.map((mo) => (
            <div key={mo.left}>
              <div className="gantt-month" style={{ left: mo.left }}>
                {mo.label}
              </div>
              <div className="gantt-grid" style={{ left: mo.left }} />
            </div>
          ))}
          <div className="gantt-today" style={{ left: x(todayStr()) }} title="Today" />
          {rows.map((r, i) => {
            const top = 40 + i * rowH;
            if (r.kind === 'ms') {
              return <div key={r.m.id} className="gantt-milestone" style={{ left: x(r.m.due_date) - 6, top: top + 11, background: r.m.completed_at ? 'var(--ok)' : undefined }} title={`${r.m.name} · ${fmtDate(r.m.due_date)}`} />;
            }
            const t = r.t;
            if (!t.start_date || !t.end_date) return null;
            const left = x(t.start_date);
            const width = Math.max(dayPx, x(t.end_date) - left + dayPx);
            return (
              <div key={t.id}>
                <div
                  className={`gantt-bar ${isTaskBehind(t) ? 'behind' : ''}`}
                  style={{ left, width, top: top + 7, cursor: 'pointer' }}
                  onClick={() => onTask(t)}
                  title={`${t.name}\nPlanned: ${fmtDate(t.start_date)} – ${fmtDate(t.end_date)}\nActual: ${t.percent_complete}% (planned ${plannedPct(t)}%)`}
                >
                  <div className="fill" style={{ width: `${t.percent_complete}%` }} />
                </div>
                {t.actual_start && (
                  <div
                    className="gantt-actual"
                    style={{
                      left: x(t.actual_start),
                      width: Math.max(dayPx, x(t.actual_end ?? todayStr()) - x(t.actual_start) + dayPx),
                      top: top + 23,
                    }}
                    title={`Actual: ${fmtDate(t.actual_start)} – ${t.actual_end ? fmtDate(t.actual_end) : 'in progress'}`}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Calendar({ tasks, milestones, onTask }: { tasks: Task[]; milestones: Milestone[]; onTask: (t: Task) => void }) {
  const [cursor, setCursor] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const first = new Date(cursor);
  first.setDate(1 - first.getDay());
  const days = Array.from({ length: 42 }, (_, i) => {
    const d = new Date(first);
    d.setDate(first.getDate() + i);
    return d;
  });
  const today = todayStr();
  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }}>
        <button className="btn btn-sm btn-icon" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))} aria-label="Previous month">
          <ChevronLeft size={16} />
        </button>
        <button className="btn btn-sm" onClick={() => setCursor(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>
          Today
        </button>
        <button className="btn btn-sm btn-icon" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))} aria-label="Next month">
          <ChevronRight size={16} />
        </button>
        <h3 style={{ marginLeft: 8 }}>{cursor.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</h3>
        <span className="spacer" />
        <span className="small muted">Shows task start (▸), task due (■) and milestones (◆)</span>
      </div>
      <div className="cal">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
          <div key={d} className="cal-h">
            {d}
          </div>
        ))}
        {days.map((d) => {
          const ds = toDayStr(d);
          const starts = tasks.filter((t) => t.start_date === ds);
          const dues = tasks.filter((t) => t.end_date === ds);
          const ms = milestones.filter((m) => m.due_date === ds);
          return (
            <div key={ds} className={`cal-d ${d.getMonth() !== cursor.getMonth() ? 'other' : ''} ${ds === today ? 'today' : ''}`}>
              <span className="num">{d.getDate()}</span>
              {ms.map((m) => (
                <span key={m.id} className="cal-ev ms" title={m.name}>
                  ◆ {m.name}
                </span>
              ))}
              {starts.map((t) => (
                <button key={'s' + t.id} className="cal-ev" onClick={() => onTask(t)} title={`Start: ${t.name}`}>
                  ▸ {t.name}
                </button>
              ))}
              {dues.map((t) => (
                <button key={'d' + t.id} className={`cal-ev ${t.status !== 'done' && ds < today ? 'late' : ''}`} onClick={() => onTask(t)} title={`Due: ${t.name}`}>
                  ■ {t.name}
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TaskModal({
  projectId,
  task,
  tasks,
  canEdit,
  onClose,
}: {
  projectId: string;
  task: Partial<Task> | null;
  tasks: Task[];
  canEdit: boolean;
  onClose: () => void;
}) {
  const isNew = !task?.id;
  const [v, setV] = useState<Partial<Task>>(task ?? { status: 'not_started', percent_complete: 0, priority: 'normal', depends_on: [] });
  const [err, setErr] = useState<string | null>(null);
  const people = usePeople(projectId);
  const qc = useQueryClient();
  const toast = useToast();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    const payload = {
      name: v.name,
      description: v.description ?? null,
      assigneeId: v.assignee_id || null,
      startDate: v.start_date || null,
      endDate: v.end_date || null,
      actualStart: v.actual_start || null,
      actualEnd: v.actual_end || null,
      percentComplete: Number(v.percent_complete ?? 0),
      status: v.status,
      priority: v.priority,
      dependsOn: v.depends_on ?? [],
    };
    try {
      if (isNew) await post(`/api/projects/${projectId}/tasks`, payload);
      else if (canEdit) await patch(`/api/projects/${projectId}/tasks/${task!.id}`, payload);
      else
        await patch(`/api/projects/${projectId}/tasks/${task!.id}`, {
          percentComplete: payload.percentComplete,
          status: payload.status,
          actualStart: payload.actualStart,
          actualEnd: payload.actualEnd,
        });
      qc.invalidateQueries({ queryKey: ['tasks', projectId] });
      qc.invalidateQueries({ queryKey: ['project', projectId] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast(isNew ? 'Task added' : 'Task updated');
      onClose();
    } catch (e2) {
      setErr(errMsg(e2));
    }
  }
  async function remove() {
    if (!confirm(`Delete task "${task?.name}"?`)) return;
    try {
      await del(`/api/projects/${projectId}/tasks/${task!.id}`);
      qc.invalidateQueries({ queryKey: ['tasks', projectId] });
      onClose();
    } catch (e2) {
      setErr(errMsg(e2));
    }
  }
  const s = (k: keyof Task) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const ro = !canEdit;
  return (
    <Modal
      title={isNew ? 'Add task' : v.name ?? 'Task'}
      onClose={onClose}
      wide
      footer={
        <>
          {!isNew && canEdit && (
            <button className="btn btn-danger" type="button" onClick={remove} style={{ marginRight: 'auto' }}>
              Delete
            </button>
          )}
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" form="task-form">
            Save
          </button>
        </>
      }
    >
      <form id="task-form" className="form-grid" onSubmit={submit}>
        {err && <div className="alert alert-danger full">{err}</div>}
        {ro && <div className="alert alert-info full">You can update progress on tasks assigned to you.</div>}
        <Field label="Task name" full>
          <input className="input" required value={v.name ?? ''} onChange={s('name')} disabled={ro} maxLength={300} />
        </Field>
        <Field label="Assigned to">
          <select className="input" value={v.assignee_id ?? ''} onChange={s('assignee_id')} disabled={ro}>
            <option value="">— Unassigned —</option>
            {people.data?.items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Priority">
          <select className="input" value={v.priority ?? 'normal'} onChange={s('priority')} disabled={ro}>
            <option value="low">Low</option>
            <option value="normal">Normal</option>
            <option value="high">High</option>
            <option value="critical">Critical</option>
          </select>
        </Field>
        <Field label="Planned start">
          <input className="input" type="date" value={v.start_date ?? ''} onChange={s('start_date')} disabled={ro} />
        </Field>
        <Field label="Planned finish">
          <input className="input" type="date" value={v.end_date ?? ''} onChange={s('end_date')} disabled={ro} />
        </Field>
        <Field label="Actual start">
          <input className="input" type="date" value={v.actual_start ?? ''} onChange={s('actual_start')} />
        </Field>
        <Field label="Actual finish">
          <input className="input" type="date" value={v.actual_end ?? ''} onChange={s('actual_end')} />
        </Field>
        <Field label="Status">
          <select className="input" value={v.status ?? 'not_started'} onChange={s('status')}>
            {Object.entries(STATUS_LABEL).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label={`Percent complete${v.start_date && v.end_date ? ` (planned today: ${plannedPct(v as Task)}%)` : ''}`}>
          <input className="input" type="number" min={0} max={100} value={v.percent_complete ?? 0} onChange={s('percent_complete')} />
        </Field>
        <Field label="Depends on (finish-to-start)" full>
          <select
            className="input"
            multiple
            style={{ height: 96 }}
            value={v.depends_on ?? []}
            disabled={ro}
            onChange={(e) => setV({ ...v, depends_on: Array.from(e.target.selectedOptions).map((o) => o.value) })}
          >
            {tasks
              .filter((t) => t.id !== task?.id)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
          </select>
        </Field>
        <Field label="Notes" full>
          <textarea className="input" value={v.description ?? ''} onChange={s('description')} disabled={ro} />
        </Field>
      </form>
    </Modal>
  );
}

function MilestoneModal({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [name, setName] = useState('');
  const [due, setDue] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const qc = useQueryClient();
  return (
    <Modal
      title="Add milestone"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" form="ms-form">
            Add
          </button>
        </>
      }
    >
      <form
        id="ms-form"
        className="stack"
        style={{ gap: 12 }}
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await post(`/api/projects/${projectId}/milestones`, { name, dueDate: due });
            qc.invalidateQueries({ queryKey: ['project', projectId] });
            qc.invalidateQueries({ queryKey: ['dashboard'] });
            onClose();
          } catch (e2) {
            setErr(errMsg(e2));
          }
        }}
      >
        {err && <div className="alert alert-danger">{err}</div>}
        <Field label="Milestone">
          <input className="input" required value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
        </Field>
        <Field label="Due date">
          <input className="input" type="date" required value={due} onChange={(e) => setDue(e.target.value)} />
        </Field>
      </form>
    </Modal>
  );
}

export function ScheduleTab({
  projectId,
  milestones,
  canEdit,
  userId,
}: {
  projectId: string;
  milestones: Milestone[];
  canEdit: boolean;
  userId: string;
}) {
  const q = useQuery({ queryKey: ['tasks', projectId], queryFn: () => get<{ items: Task[] }>(`/api/projects/${projectId}/tasks`) });
  const [view, setView] = useState<'gantt' | 'calendar' | 'list'>('gantt');
  const [zoom, setZoom] = useState(6);
  const [editing, setEditing] = useState<Partial<Task> | null | undefined>(undefined);
  const [addingMs, setAddingMs] = useState(false);
  const qc = useQueryClient();
  const toggleMs = useMutation({
    mutationFn: (m: Milestone) => patch(`/api/projects/${projectId}/milestones/${m.id}`, { completed: !m.completed_at }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['project', projectId] }),
  });
  const tasks = q.data?.items ?? [];

  const summary = useMemo(() => {
    const dated = tasks.filter((t) => t.start_date && t.end_date);
    if (!dated.length) return null;
    // Duration-weighted planned vs actual progress across the schedule.
    let w = 0,
      planned = 0,
      actual = 0;
    for (const t of dated) {
      const dur = Math.max(1, daysBetween(t.start_date!, t.end_date!));
      w += dur;
      planned += dur * (plannedPct(t) ?? 0);
      actual += dur * t.percent_complete;
    }
    return { planned: Math.round(planned / w), actual: Math.round(actual / w), behind: dated.filter(isTaskBehind).length };
  }, [tasks]);

  if (q.isLoading) return <Loading />;
  const canOpen = (t: Task) => canEdit || t.assignee_id === userId;

  return (
    <div className="stack">
      {summary && (
        <div className="grid grid-3">
          <div className="panel kpi">
            <div className="label">Planned progress today</div>
            <div className="value">{summary.planned}%</div>
            <div className="hint">Duration-weighted from the baseline schedule</div>
          </div>
          <div className={`panel kpi ${summary.actual + 10 < summary.planned ? 'kpi-alert' : ''}`}>
            <div className="label">Actual progress</div>
            <div className="value">{summary.actual}%</div>
            <div className="hint">{summary.actual >= summary.planned ? 'On or ahead of schedule' : `${summary.planned - summary.actual} points behind plan`}</div>
          </div>
          <div className={`panel kpi ${summary.behind ? 'kpi-alert' : ''}`}>
            <div className="label">Tasks behind plan</div>
            <div className="value">{summary.behind}</div>
            <div className="hint">More than 10 points under planned %</div>
          </div>
        </div>
      )}
      <Panel
        title="Construction schedule"
        flush
        actions={
          <div className="row row-wrap">
            <div className="row" role="group" aria-label="View">
              {(['gantt', 'calendar', 'list'] as const).map((v) => (
                <button key={v} className={`btn btn-sm ${view === v ? 'btn-primary' : ''}`} onClick={() => setView(v)}>
                  {v === 'gantt' ? 'Gantt' : v === 'calendar' ? 'Calendar' : 'List'}
                </button>
              ))}
            </div>
            {view === 'gantt' && (
              <select className="input" style={{ width: 120, height: 26, fontSize: 12.5 }} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} aria-label="Zoom">
                <option value={3}>Quarters</option>
                <option value={6}>Months</option>
                <option value={14}>Weeks</option>
                <option value={28}>Days</option>
              </select>
            )}
            {canEdit && (
              <>
                <button className="btn btn-sm" onClick={() => setAddingMs(true)}>
                  <Diamond size={13} /> Milestone
                </button>
                <button className="btn btn-sm btn-primary" onClick={() => setEditing(null)}>
                  <Plus size={14} /> Task
                </button>
              </>
            )}
          </div>
        }
      >
        {view === 'gantt' && (
          <>
            <Gantt tasks={tasks} milestones={milestones} onTask={(t) => canOpen(t) && setEditing(t)} zoom={zoom} />
            <div className="row small muted" style={{ padding: '8px 12px', gap: 16, borderTop: '1px solid var(--border)' }}>
              <span>
                <span style={{ display: 'inline-block', width: 18, height: 8, background: 'var(--brand)', verticalAlign: 'middle' }} /> Planned bar (fill = % complete)
              </span>
              <span>
                <span style={{ display: 'inline-block', width: 18, height: 4, background: 'var(--text-2)', opacity: 0.55, verticalAlign: 'middle' }} /> Actual dates
              </span>
              <span>
                <span style={{ display: 'inline-block', width: 18, height: 8, background: 'var(--danger)', verticalAlign: 'middle' }} /> Behind plan
              </span>
              <span>◆ Milestone</span>
              <span style={{ color: 'var(--danger)' }}>┆ Today</span>
            </div>
          </>
        )}
        {view === 'calendar' && (
          <div style={{ padding: 12 }}>
            <Calendar tasks={tasks} milestones={milestones} onTask={(t) => canOpen(t) && setEditing(t)} />
          </div>
        )}
        {view === 'list' && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Task</th>
                  <th>Assigned</th>
                  <th>Planned</th>
                  <th>Status</th>
                  <th style={{ width: 200 }}>Actual vs planned</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((t) => (
                  <tr key={t.id} className={canOpen(t) ? 'clickable' : ''} onClick={() => canOpen(t) && setEditing(t)}>
                    <td>{t.name}</td>
                    <td>{t.assignee_name ?? '—'}</td>
                    <td className="nowrap small">
                      {fmtShort(t.start_date)} – {fmtShort(t.end_date)}
                    </td>
                    <td>
                      <Badge tone={t.status === 'done' ? 'ok' : t.status === 'blocked' ? 'danger' : t.status === 'in_progress' ? 'info' : undefined}>{STATUS_LABEL[t.status]}</Badge>
                    </td>
                    <td>
                      <div className="row">
                        <div style={{ flex: 1 }}>
                          <Progress value={t.percent_complete} expected={plannedPct(t)} behind={isTaskBehind(t)} />
                        </div>
                        <span className="small nowrap">
                          {Math.round(t.percent_complete)}% / {plannedPct(t) ?? '—'}%
                        </span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!tasks.length && <Empty title="No tasks yet" />}
          </div>
        )}
      </Panel>
      <Panel title="Milestones" flush>
        {!milestones.length ? (
          <Empty title="No milestones" />
        ) : (
          <ul className="list">
            {milestones.map((m) => (
              <li key={m.id}>
                <Diamond size={14} style={{ marginTop: 3 }} />
                <div style={{ flex: 1 }}>
                  <div>{m.name}</div>
                  <div className="small muted">Due {fmtDate(m.due_date)}</div>
                </div>
                {m.completed_at ? (
                  <Badge tone="ok">Completed {fmtShort(m.completed_at)}</Badge>
                ) : m.due_date < todayStr() ? (
                  <Badge tone="danger">Overdue</Badge>
                ) : (
                  <Badge>Upcoming</Badge>
                )}
                {canEdit && (
                  <button className="btn btn-sm" onClick={() => toggleMs.mutate(m)}>
                    {m.completed_at ? 'Reopen' : 'Mark complete'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {editing !== undefined && <TaskModal projectId={projectId} task={editing} tasks={tasks} canEdit={canEdit} onClose={() => setEditing(undefined)} />}
      {addingMs && <MilestoneModal projectId={projectId} onClose={() => setAddingMs(false)} />}
    </div>
  );
}
