import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, CheckSquare, Clock } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { get } from '../lib/api';
import { useUser } from '../lib/auth';
import { fmtDate, fmtShort, timeAgo } from '../lib/format';
import { Badge, DemoBadge, Empty, ErrorBox, Loading, PageHeader, Panel, Progress } from '../components/ui';

export interface DashProject {
  id: string;
  name: string;
  number: string | null;
  status: string;
  progress_percent: number;
  expected_progress: number | null;
  behind_schedule: boolean;
  start_date: string | null;
  estimated_completion_date: string | null;
  city: string | null;
  state: string | null;
  project_manager_name: string | null;
  is_demo: number;
}

interface Dashboard {
  sections: string[];
  generatedAt: string;
  kpis: {
    activeProjects: number;
    totalProjects: number;
    averageProgress: number;
    behindSchedule: number;
    deadlinesNext30: number;
    overdueItems: number;
  };
  projects: DashProject[];
  deadlines: { id: string; name: string; due_date: string; project_id: string; project_name: string; kind: 'task' | 'milestone'; overdue: boolean }[];
  activity: { id: string; summary: string; created_at: string; project_id: string | null; actor_name: string | null }[];
  approvals: { kind: string; label: string; count: number; link: string }[];
  droneDatasets?: { id: string; name: string; captured_on: string | null; thumb_file_id: string | null; project_id: string; project_name: string }[];
  drawingRevisions?: { id: string; revision: string; decided_at: string; sheet_id: string; number: string; title: string; project_id: string; project_name: string }[];
  drawingIssues?: { id: string; text: string | null; due_date: string | null; assignee_id: string | null; assignee_name: string | null; sheet_id: string; number: string; project_id: string; project_name: string; comment_count: number }[];
  crew?: { scheduled: number; onClock: number; offToday: number; projects: { project_id: string; project_name: string; scheduled: number; on_clock: number }[] } | null;
  equipment?: { counts: Record<string, number>; attention: { id: string; asset_tag: string; name: string; status: string }[] } | null;
  safety?: { openIncidents: number; overdueActions: number; daysSinceRecordable: number | null; recent: { id: string; number: number; severity: string; description: string; project_name: string }[] } | null;
  dailyReports?: { id: string; project_id: string; project_name: string; report_date: string; status: string; workers: number; submitted_by_name: string | null }[];
  [k: string]: unknown;
}

/** Extra dashboard sections contributed by later modules. */
export const EXTRA_SECTIONS: Record<string, (d: Dashboard) => ReactNode> = {};

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

interface DashConversation {
  id: string;
  kind: 'project' | 'direct' | 'group';
  title: string | null;
  project_name: string | null;
  unread: number;
  members?: { id: string; name: string }[];
  last: { body: string; user: string; userId: string; at: string; files: number } | null;
}
function dashConvName(c: DashConversation, me: string) {
  if (c.kind === 'direct') return c.members?.find((m) => m.id !== me)?.name ?? 'Direct message';
  if (c.kind === 'group') return c.title ?? 'Group';
  return c.title ?? 'General';
}

export function DashboardPage() {
  const user = useUser();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => get<Dashboard>('/api/dashboard'), refetchInterval: 120_000 });
  const msgs = useQuery({
    queryKey: ['conversations', 'all'],
    queryFn: () => get<{ items: DashConversation[] }>('/api/messages/conversations'),
    enabled: !!q.data?.sections.includes('messages'),
    refetchInterval: 60_000,
  });
  if (q.isLoading) return <Loading />;
  if (q.error) return <div className="page"><ErrorBox error={q.error} /></div>;
  const d = q.data!;
  const show = (k: string) => d.sections.includes(k);
  const active = d.projects.filter((p) => p.status === 'active');
  const behind = d.projects.filter((p) => p.behind_schedule);

  const sections: Record<string, ReactNode> = {
    kpis: (
      <div className="grid grid-4" key="kpis">
        <Link to="/projects?status=active" className="panel kpi">
          <div className="label">Active projects</div>
          <div className="value">{d.kpis.activeProjects}</div>
          <div className="hint">{d.kpis.totalProjects} open in total</div>
        </Link>
        <Link to="/projects?status=active" className="panel kpi">
          <div className="label">Average completion</div>
          <div className="value">{d.kpis.averageProgress}%</div>
          <div className="hint">Across active projects</div>
        </Link>
        <a href="#behind" className={`panel kpi ${d.kpis.behindSchedule ? 'kpi-alert' : ''}`}>
          <div className="label">Behind schedule</div>
          <div className="value">{d.kpis.behindSchedule}</div>
          <div className="hint">Actual progress vs. planned</div>
        </a>
        <a href="#deadlines" className={`panel kpi ${d.kpis.overdueItems ? 'kpi-alert' : ''}`}>
          <div className="label">Deadlines · 30 days</div>
          <div className="value">{d.kpis.deadlinesNext30}</div>
          <div className="hint">{d.kpis.overdueItems} overdue</div>
        </a>
      </div>
    ),
    projects_progress: (
      <Panel key="pp" title="Project progress" actions={<Link className="more" to="/projects">All projects</Link>} flush>
        {active.length === 0 ? (
          <Empty title="No active projects" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Project</th>
                  <th className="hide-sm">Project manager</th>
                  <th style={{ width: '32%' }}>Progress (actual vs. planned)</th>
                  <th className="hide-sm">Est. completion</th>
                </tr>
              </thead>
              <tbody>
                {active.map((p) => (
                  <tr key={p.id} className="clickable" onClick={() => nav(`/projects/${p.id}`)}>
                    <td>
                      <div className="row">
                        <span style={{ fontWeight: 500 }}>{p.name}</span>
                        <DemoBadge show={p.is_demo} />
                      </div>
                      <div className="small muted">{[p.number, p.city && `${p.city}, ${p.state ?? ''}`].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="hide-sm">{p.project_manager_name ?? '—'}</td>
                    <td>
                      <div className="row">
                        <div style={{ flex: 1 }}>
                          <Progress value={p.progress_percent} expected={p.expected_progress} behind={p.behind_schedule} />
                        </div>
                        <span className="small nowrap" style={{ width: 92, textAlign: 'right' }}>
                          {Math.round(p.progress_percent)}%{p.expected_progress != null && <span className="muted"> / {p.expected_progress}%</span>}
                        </span>
                      </div>
                    </td>
                    <td className="hide-sm nowrap">{fmtDate(p.estimated_completion_date)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    ),
    behind_schedule: (
      <div id="behind" key="behind">
        <Panel title="Projects behind schedule" flush>
          {behind.length === 0 ? (
            <Empty title="All active projects are on schedule" />
          ) : (
            <ul className="list">
              {behind.map((p) => (
                <li key={p.id} className="link" onClick={() => nav(`/projects/${p.id}/schedule`)}>
                  <AlertTriangle size={16} color="var(--danger)" style={{ marginTop: 2 }} />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 500 }}>{p.name}</div>
                    <div className="small muted">
                      {Math.round(p.progress_percent)}% complete, planned {p.expected_progress ?? '—'}%
                      {p.estimated_completion_date && ` · due ${fmtDate(p.estimated_completion_date)}`}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    ),
    deadlines: (
      <div id="deadlines" key="deadlines">
        <Panel title="Upcoming deadlines" flush>
          {d.deadlines.length === 0 ? (
            <Empty title="Nothing due in the next 30 days" />
          ) : (
            <ul className="list">
              {d.deadlines.map((x) => (
                <li key={x.kind + x.id} className="link" onClick={() => nav(`/projects/${x.project_id}/schedule`)}>
                  {x.kind === 'milestone' ? <CalendarClock size={16} style={{ marginTop: 2 }} /> : <Clock size={16} style={{ marginTop: 2 }} />}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="truncate">{x.name}</div>
                    <div className="small muted truncate">{x.project_name}</div>
                  </div>
                  {x.overdue ? <Badge tone="danger">Overdue · {fmtShort(x.due_date)}</Badge> : <Badge>{fmtShort(x.due_date)}</Badge>}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    ),
    approvals: (
      <Panel key="approvals" title="Pending approvals" flush>
        {d.approvals.length === 0 ? (
          <Empty icon={<CheckSquare size={22} />} title="Nothing waiting for your approval" />
        ) : (
          <ul className="list">
            {d.approvals.map((a) => (
              <li key={a.kind} className="link" onClick={() => nav(a.link)}>
                <div style={{ flex: 1 }}>{a.label}</div>
                <Badge tone="brand">{a.count}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    ),
    drone_uploads: (
      <Panel key="drone_uploads" title="Latest drone mapping" flush>
        {!d.droneDatasets?.length ? (
          <Empty title="No published drone maps" />
        ) : (
          <ul className="list">
            {d.droneDatasets.map((x) => (
              <li key={x.id} className="link" onClick={() => nav(`/projects/${x.project_id}/drone/${x.id}`)}>
                {x.thumb_file_id ? (
                  <img src={`/api/files/${x.thumb_file_id}/content`} alt="" loading="lazy" style={{ width: 64, height: 48, objectFit: 'cover', borderRadius: 3, border: '1px solid var(--border)', flex: 'none' }} />
                ) : null}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="truncate">{x.name}</div>
                  <div className="small muted truncate">{x.project_name}</div>
                </div>
                <span className="small muted">{fmtDate(x.captured_on)}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    ),
    messages: (
      <Panel key="messages" title="Recent messages" actions={<Link className="btn btn-sm btn-ghost" to="/messages">All messages</Link>} flush>
        {msgs.isLoading && <Loading />}
        {msgs.data && !msgs.data.items.some((c) => c.last) && <Empty title="No messages yet">Start a conversation with your project team from Messages.</Empty>}
        <ul className="list">
          {(msgs.data?.items ?? [])
            .filter((c) => c.last)
            .slice(0, 6)
            .map((c) => (
              <li key={c.id} className="link" onClick={() => nav(`/messages/${c.id}`)}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <strong className="truncate">{c.kind === 'project' ? c.project_name : dashConvName(c, user.id)}</strong>
                    {Number(c.unread) > 0 && <Badge tone="brand">{c.unread} new</Badge>}
                    <span style={{ flex: 1 }} />
                    <span className="small muted">{timeAgo(c.last!.at)}</span>
                  </div>
                  {c.kind === 'project' && <div className="small muted truncate"># {dashConvName(c, user.id)}</div>}
                  <div className="small truncate">
                    {c.last!.userId === user.id ? 'You' : c.last!.user.split(' ')[0]}: {c.last!.body || (c.last!.files ? 'Sent a photo' : '')}
                  </div>
                </div>
              </li>
            ))}
        </ul>
      </Panel>
    ),
    crew_today: (
      <Panel key="crew_today" title="Employees working today" actions={<Link className="btn btn-sm btn-ghost" to="/schedule">Schedule</Link>} flush>
        {!d.crew ? <Empty title="Not available" /> : (
          <>
            <div className="row" style={{ gap: 24, padding: '10px 14px' }}>
              <div><div className="kpi-value" style={{ fontSize: 22, fontWeight: 700 }}>{d.crew.scheduled}</div><div className="small muted">scheduled</div></div>
              <div><div style={{ fontSize: 22, fontWeight: 700 }}>{d.crew.onClock}</div><div className="small muted">on the clock now</div></div>
              <div><div style={{ fontSize: 22, fontWeight: 700 }}>{d.crew.offToday}</div><div className="small muted">on time off</div></div>
            </div>
            {!d.crew.projects.length ? <Empty title="No one scheduled today" /> : (
              <ul className="list">
                {d.crew.projects.map((p) => (
                  <li key={p.project_id} className="link" onClick={() => nav(`/schedule?projectId=${p.project_id}`)}>
                    <div style={{ flex: 1 }} className="truncate">{p.project_name}</div>
                    <span className="small muted">{p.on_clock}/{p.scheduled} on clock</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Panel>
    ),
    equipment: (
      <Panel key="equipment" title="Equipment status" actions={<Link className="btn btn-sm btn-ghost" to="/equipment">All equipment</Link>} flush>
        {!d.equipment ? <Empty title="Not available" /> : (
          <>
            <div className="row" style={{ gap: 18, padding: '10px 14px', flexWrap: 'wrap' }}>
              {(['available', 'in_use', 'maintenance', 'out_of_service'] as const).map((k) => (
                <div key={k}><div style={{ fontSize: 20, fontWeight: 700, color: k === 'out_of_service' && d.equipment!.counts[k] ? 'var(--danger)' : undefined }}>{d.equipment!.counts[k] ?? 0}</div><div className="small muted">{({ available: 'available', in_use: 'in use', maintenance: 'in maintenance', out_of_service: 'out of service' })[k]}</div></div>
              ))}
            </div>
            {!d.equipment.attention.length ? <Empty title="Nothing needs attention" /> : (
              <ul className="list">
                {d.equipment.attention.map((e) => (
                  <li key={e.id} className="link" onClick={() => nav(`/equipment/${e.id}`)}>
                    <div style={{ flex: 1, minWidth: 0 }} className="truncate"><b>{e.asset_tag}</b> {e.name}</div>
                    {e.status === 'out_of_service' ? <Badge tone="danger">Out of service</Badge> : <Badge tone="warn">Service due</Badge>}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Panel>
    ),
    safety: (
      <Panel key="safety" title="Safety alerts" actions={<Link className="btn btn-sm btn-ghost" to="/safety">Safety</Link>} flush>
        {!d.safety ? <Empty title="Not available" /> : (
          <>
            <div className="row" style={{ gap: 24, padding: '10px 14px' }}>
              <div><div style={{ fontSize: 22, fontWeight: 700 }}>{d.safety.daysSinceRecordable ?? '—'}</div><div className="small muted">{d.safety.daysSinceRecordable == null ? 'no recordables on file' : 'days since last recordable'}</div></div>
              <div><div style={{ fontSize: 22, fontWeight: 700 }}>{d.safety.openIncidents}</div><div className="small muted">open reports</div></div>
              <div><div style={{ fontSize: 22, fontWeight: 700, color: d.safety.overdueActions ? 'var(--danger)' : undefined }}>{d.safety.overdueActions}</div><div className="small muted">overdue actions</div></div>
            </div>
            {!d.safety.recent.length ? <Empty title="No recent reports" /> : (
              <ul className="list">
                {d.safety.recent.map((i) => (
                  <li key={i.id} className="link" onClick={() => nav(`/safety/incidents/${i.id}`)}>
                    <div style={{ flex: 1, minWidth: 0 }}><div className="truncate">#{i.number} {i.description}</div><div className="small muted truncate">{i.project_name}</div></div>
                    <Badge tone={i.severity === 'critical' ? 'danger' : i.severity === 'high' ? 'warn' : undefined}>{i.severity}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Panel>
    ),
    daily_reports: (
      <Panel key="daily_reports" title="Recent daily reports" actions={<Link className="btn btn-sm btn-ghost" to="/daily-reports">All</Link>} flush>
        {!d.dailyReports?.length ? <Empty title="No submitted reports yet" /> : (
          <ul className="list">
            {d.dailyReports.map((r) => (
              <li key={r.id} className="link" onClick={() => nav(`/projects/${r.project_id}/daily-reports/${r.id}`)}>
                <div style={{ flex: 1, minWidth: 0 }}><div className="truncate">{r.project_name}</div><div className="small muted">{fmtDate(r.report_date)} · {r.workers} workers{r.submitted_by_name ? ` · ${r.submitted_by_name}` : ''}</div></div>
                <Badge tone={r.status === 'approved' ? 'ok' : r.status === 'rejected' ? 'danger' : 'info'}>{r.status === 'rejected' ? 'returned' : r.status}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    ),
    drawing_revisions: (
      <Panel key="drawing_revisions" title="Recent drawing revisions" flush>
        {!d.drawingRevisions?.length ? (
          <Empty title="No recent revisions" />
        ) : (
          <ul className="list">
            {d.drawingRevisions.map((r) => (
              <li key={r.id} className="link" onClick={() => nav(`/projects/${r.project_id}/drawings/${r.sheet_id}`)}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="truncate">
                    <strong>{r.number}</strong> {r.title} · Rev {r.revision}
                  </div>
                  <div className="small muted truncate">{r.project_name}</div>
                </div>
                <span className="small muted">{r.decided_at ? timeAgo(r.decided_at) : ''}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    ),
    drawing_comments: (
      <Panel key="drawing_comments" title="Open drawing issues" flush>
        {!d.drawingIssues?.length ? (
          <Empty title="No open drawing issues" />
        ) : (
          <ul className="list">
            {d.drawingIssues.map((i) => (
              <li key={i.id} className="link" onClick={() => nav(`/projects/${i.project_id}/drawings/${i.sheet_id}?markup=${i.id}`)}>
                <AlertTriangle size={16} style={{ marginTop: 2, color: 'var(--danger)', flex: 'none' }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="truncate">{i.text}</div>
                  <div className="small muted truncate">
                    {i.number} · {i.project_name} · {i.assignee_id === user.id ? 'Assigned to you' : i.assignee_name ?? 'Unassigned'}
                  </div>
                </div>
                {i.due_date && <Badge tone={i.due_date < new Date().toISOString().slice(0, 10) ? 'danger' : undefined}>{fmtShort(i.due_date)}</Badge>}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    ),
    activity: (
      <Panel key="activity" title="Recent activity" flush>
        {d.activity.length === 0 ? (
          <Empty title="No recent activity" />
        ) : (
          <ul className="list">
            {d.activity.map((a) => (
              <li key={a.id} className={a.project_id ? 'link' : ''} onClick={() => a.project_id && nav(`/projects/${a.project_id}`)}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div>{a.summary}</div>
                  <div className="small muted">{timeAgo(a.created_at)}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    ),
  };

  // Layout: KPIs full width, then a two-column grid of the remaining sections in configured order.
  const ordered = d.sections.filter((k) => k !== 'kpis');
  const wide = new Set(['projects_progress']);

  return (
    <div className="page">
      <PageHeader
        title={`${greeting()}, ${user.name.split(' ')[0]}`}
        sub={`Your projects at a glance · ${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}`}
      />
      <div className="stack">
        {show('kpis') && sections.kpis}
        <div className="grid grid-2">
          {ordered.map((k) => {
            const node = sections[k] ?? EXTRA_SECTIONS[k]?.(d);
            if (!node) return null;
            return (
              <div key={k} className={wide.has(k) ? 'span-2' : ''}>
                {node}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
