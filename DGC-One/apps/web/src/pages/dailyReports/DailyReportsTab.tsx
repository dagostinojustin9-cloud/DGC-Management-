import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, FileText, Plus, Trash2, Upload, Wand2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { del, get, post, put } from '../../lib/api';
import { fmtDate, fmtDateTime, todayStr } from '../../lib/format';
import { fileUrl, uploadFile } from '../../lib/upload';
import { Badge, DemoBadge, Empty, ErrorBox, Field, Loading, Modal, Panel, errMsg, useToast } from '../../components/ui';
import type { ProjectDetail } from '../projects/ProjectPage';
import { exportDailyReportPdf } from './pdf';

export interface Weather {
  conditions?: string;
  high?: number | null;
  low?: number | null;
  precipitation?: string;
  wind?: string;
  impact?: 'none' | 'partial' | 'lost_day';
}
const TONE: Record<string, 'ok' | 'warn' | 'danger' | 'info' | undefined> = { draft: undefined, submitted: 'info', approved: 'ok', rejected: 'danger' };
export const ReportStatus = ({ s }: { s: string }) => <Badge tone={TONE[s]}>{s === 'rejected' ? 'Returned' : s[0].toUpperCase() + s.slice(1)}</Badge>;

interface ListRow {
  id: string;
  report_date: string;
  status: string;
  work_summary: string | null;
  weather: Weather | null;
  workers: number;
  labor_hours: number;
  photos: number;
  submitted_by_name: string | null;
  is_demo: number;
}

function ReportList({ projectId }: { projectId: string }) {
  const nav = useNavigate();
  const toast = useToast();
  const q = useQuery({ queryKey: ['daily-reports', projectId], queryFn: () => get<{ today: string; items: ListRow[]; canCreate: boolean }>(`/api/daily-reports/projects/${projectId}`) });
  const [date, setDate] = useState(todayStr());
  const [creating, setCreating] = useState(false);
  const create = async () => {
    try {
      const r = await post<{ id: string }>(`/api/daily-reports/projects/${projectId}`, { reportDate: date });
      nav(r.id);
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Loading />;
  return (
    <>
      {q.data.canCreate && (
        <div className="toolbar">
          {creating ? (
            <>
              <input className="input" type="date" style={{ width: 170 }} max={q.data.today} value={date} onChange={(e) => setDate(e.target.value)} aria-label="Report date" />
              <button className="btn btn-primary" onClick={create}>Open report</button>
              <button className="btn btn-ghost" onClick={() => setCreating(false)}>Cancel</button>
            </>
          ) : (
            <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={15} /> New daily report</button>
          )}
        </div>
      )}
      <Panel flush>
        {!q.data.items.length ? <Empty icon={<FileText size={22} />} title="No daily reports in the last 60 days" /> : (
          <table className="table">
            <thead><tr><th>Date</th><th>Work performed</th><th className="hide-sm">Weather</th><th className="hide-sm">Crew</th><th>Status</th></tr></thead>
            <tbody>
              {q.data.items.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => nav(r.id)}>
                  <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(r.report_date)} <DemoBadge show={r.is_demo} /></td>
                  <td><div className="truncate" style={{ maxWidth: 460 }}>{r.work_summary ?? <span className="muted">Not filled in yet</span>}</div></td>
                  <td className="hide-sm small">{r.weather?.conditions ?? '—'}{r.weather?.high != null ? ` · ${r.weather.high}°/${r.weather.low ?? '—'}°` : ''}</td>
                  <td className="hide-sm small">{r.workers} workers · {Math.round(r.labor_hours)} h</td>
                  <td><ReportStatus s={r.status} />{r.submitted_by_name && <div className="small muted">{r.submitted_by_name}</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}

interface Labor { userId?: string | null; subcontractorId?: string | null; name: string; trade?: string | null; workers: number; hours: number; notes?: string | null }
interface Equip { equipmentId?: string | null; name: string; hours: number; idle?: boolean; notes?: string | null }
interface Photo { fileId: string; caption?: string | null; name?: string }
export interface ReportDetail {
  report: {
    id: string; project_id: string; project_name: string; project_number: string | null; project_address: string | null; project_city: string | null; project_state: string | null;
    report_date: string; status: string; weather: Weather | null; work_summary: string | null; delays: string | null; visitors: string | null; safety_notes: string | null; deliveries: string | null;
    created_by_name: string | null; submitted_by_name: string | null; submitted_at: string | null; approved_by_name: string | null; approved_at: string | null; reject_reason: string | null; version: number; is_demo: number;
  };
  labor: { user_id: string | null; subcontractor_id: string | null; name: string; trade: string | null; workers: number; hours: number; notes: string | null }[];
  equipment: { equipment_id: string | null; name: string; hours: number; idle: number; notes: string | null; asset_tag: string | null }[];
  photos: { file_id: string; caption: string | null; original_name: string }[];
  canEdit: boolean; canApprove: boolean; canReopen: boolean; canDelete: boolean;
}

function ReportEditor() {
  const { reportId } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['daily-report', reportId], queryFn: () => get<ReportDetail>(`/api/daily-reports/${reportId}`) });
  const [form, setForm] = useState<null | { version: number; weather: Weather; workSummary: string; delays: string; visitors: string; safetyNotes: string; deliveries: string; labor: Labor[]; equipment: Equip[]; photos: Photo[] }>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deciding, setDeciding] = useState<null | 'reject' | 'reopen'>(null);
  const [reason, setReason] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!q.data || dirty) return;
    const r = q.data.report;
    setForm({
      version: r.version, weather: r.weather ?? {}, workSummary: r.work_summary ?? '', delays: r.delays ?? '', visitors: r.visitors ?? '', safetyNotes: r.safety_notes ?? '', deliveries: r.deliveries ?? '',
      labor: q.data.labor.map((l) => ({ userId: l.user_id, subcontractorId: l.subcontractor_id, name: l.name, trade: l.trade, workers: l.workers, hours: l.hours, notes: l.notes })),
      equipment: q.data.equipment.map((e) => ({ equipmentId: e.equipment_id, name: e.name, hours: e.hours, idle: !!e.idle, notes: e.notes })),
      photos: q.data.photos.map((p) => ({ fileId: p.file_id, caption: p.caption, name: p.original_name })),
    });
  }, [q.data, dirty]);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data || !form) return <Loading />;
  const d = q.data;
  const r = d.report;
  const ro = !d.canEdit;
  const set = (p: Partial<typeof form>) => {
    setForm({ ...form, ...p });
    setDirty(true);
  };
  const refresh = () => {
    setDirty(false);
    qc.invalidateQueries({ queryKey: ['daily-report', reportId] });
    qc.invalidateQueries({ queryKey: ['daily-reports'] });
  };
  const payload = () => ({
    version: form.version,
    weather: { ...form.weather, high: form.weather.high ?? null, low: form.weather.low ?? null },
    workSummary: form.workSummary || null, delays: form.delays || null, visitors: form.visitors || null, safetyNotes: form.safetyNotes || null, deliveries: form.deliveries || null,
    labor: form.labor.filter((l) => l.name.trim()).map((l) => ({ ...l, trade: l.trade || null, notes: l.notes || null })),
    equipment: form.equipment.filter((e) => e.name.trim()).map((e) => ({ ...e, notes: e.notes || null })),
    photos: form.photos.map(({ fileId, caption }) => ({ fileId, caption: caption || null })),
  });
  const save = async (quiet = false) => {
    setBusy(true);
    try {
      const res = await put<{ version: number }>(`/api/daily-reports/${r.id}`, payload());
      setForm({ ...form, version: res.version });
      setDirty(false);
      if (!quiet) toast('Saved');
      qc.invalidateQueries({ queryKey: ['daily-reports'] });
      return true;
    } catch (e) {
      toast(errMsg(e), true);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const workflow = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg);
      setDeciding(null);
      setReason('');
      refresh();
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  const prefill = async () => {
    try {
      const p = await get<{ labor: { userId: string; name: string; trade: string | null; hours: number }[]; equipment: { id: string; asset_tag: string; name: string }[]; subcontractors: { id: string; company_name: string; trade: string | null }[] }>(
        `/api/daily-reports/projects/${r.project_id}/prefill?date=${r.report_date}`,
      );
      const haveU = new Set(form.labor.map((l) => l.userId).filter(Boolean));
      const haveS = new Set(form.labor.map((l) => l.subcontractorId).filter(Boolean));
      const haveE = new Set(form.equipment.map((e) => e.equipmentId).filter(Boolean));
      const labor = [
        ...form.labor,
        ...p.labor.filter((l) => !haveU.has(l.userId)).map((l) => ({ userId: l.userId, name: l.name, trade: l.trade, workers: 1, hours: l.hours })),
        ...p.subcontractors.filter((s) => !haveS.has(s.id)).map((s) => ({ subcontractorId: s.id, name: s.company_name, trade: s.trade, workers: 0, hours: 8 })),
      ];
      const equipment = [...form.equipment, ...p.equipment.filter((e) => !haveE.has(e.id)).map((e) => ({ equipmentId: e.id, name: `${e.asset_tag} ${e.name}`, hours: 0 }))];
      set({ labor, equipment });
      toast(`Added ${labor.length - form.labor.length} crew lines and ${equipment.length - form.equipment.length} equipment lines from the schedule and timesheets. Check the numbers.`);
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  const addPhotos = async (files: FileList | null) => {
    if (!files?.length) return;
    const added: Photo[] = [];
    for (const f of [...files]) {
      try {
        const u = await uploadFile(f, { purpose: 'attachment', projectId: r.project_id });
        added.push({ fileId: u.id, name: u.name, caption: '' });
      } catch (e) {
        toast(`${f.name}: ${errMsg(e)}`, true);
      }
    }
    if (added.length) set({ photos: [...form.photos, ...added] });
  };
  const totalWorkers = form.labor.reduce((s, l) => s + (Number(l.workers) || 0), 0);
  const totalHours = form.labor.reduce((s, l) => s + (Number(l.workers) || 0) * (Number(l.hours) || 0), 0);
  const w = form.weather;
  const text = (label: string, k: 'workSummary' | 'delays' | 'visitors' | 'safetyNotes' | 'deliveries', rows = 3) => (
    <Field label={label} full>
      {ro ? <div style={{ whiteSpace: 'pre-wrap' }}>{form[k] || <span className="muted">—</span>}</div> : <textarea className="input" rows={rows} value={form[k]} onChange={(e) => set({ [k]: e.target.value })} />}
    </Field>
  );
  return (
    <>
      <div className="toolbar">
        <Link to=".." relative="path" className="btn btn-ghost">← All reports</Link>
        <strong>{fmtDate(r.report_date)}</strong> <ReportStatus s={r.status} /> <DemoBadge show={r.is_demo} />
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={() => exportDailyReportPdf(d).catch((e) => toast(errMsg(e), true))} disabled={dirty} title={dirty ? 'Save first' : undefined}><Download size={15} /> PDF</button>
        {d.canEdit && (
          <>
            <button className="btn" onClick={prefill}><Wand2 size={15} /> Fill crew from schedule</button>
            <button className="btn" disabled={busy || !dirty} onClick={() => save()}>Save draft</button>
            <button className="btn btn-primary" disabled={busy} onClick={async () => (!dirty || (await save(true))) && workflow(() => post(`/api/daily-reports/${r.id}/submit`), 'Submitted for approval')}>Submit</button>
          </>
        )}
        {d.canApprove && (
          <>
            <button className="btn" onClick={() => setDeciding('reject')}>Return</button>
            <button className="btn btn-primary" onClick={() => workflow(() => post(`/api/daily-reports/${r.id}/decide`, { action: 'approve' }), 'Approved')}><CheckCircle2 size={15} /> Approve</button>
          </>
        )}
        {d.canReopen && <button className="btn" onClick={() => setDeciding('reopen')}>Reopen</button>}
        {d.canDelete && <button className="btn btn-ghost btn-icon" aria-label="Delete draft" onClick={() => confirm('Delete this draft report?') && workflow(() => del(`/api/daily-reports/${r.id}`), 'Draft deleted').then(() => nav('..', { relative: 'path' }))}><Trash2 size={15} /></button>}
      </div>
      {r.reject_reason && r.status !== 'approved' && <div className="notice"><b>{r.status === 'rejected' ? 'Returned' : 'Reopened'}:</b> {r.reject_reason}</div>}
      <p className="small muted">
        Started by {r.created_by_name ?? '—'}
        {r.submitted_at && ` · submitted ${fmtDateTime(r.submitted_at)} by ${r.submitted_by_name}`}
        {r.approved_at && ` · approved ${fmtDateTime(r.approved_at)} by ${r.approved_by_name}`}
      </p>
      <div className="grid grid-2" style={{ marginBottom: 16 }}>
        <Panel title="Weather">
          <div className="form-grid">
            <Field label="Conditions"><input className="input" disabled={ro} value={w.conditions ?? ''} onChange={(e) => set({ weather: { ...w, conditions: e.target.value } })} placeholder="e.g. Sunny" /></Field>
            <Field label="Impact on work">
              <select className="input" disabled={ro} value={w.impact ?? 'none'} onChange={(e) => set({ weather: { ...w, impact: e.target.value as Weather['impact'] } })}>
                <option value="none">None</option><option value="partial">Partial delay</option><option value="lost_day">Lost day</option>
              </select>
            </Field>
            <Field label="High °F"><input className="input" type="number" disabled={ro} value={w.high ?? ''} onChange={(e) => set({ weather: { ...w, high: e.target.value === '' ? null : Number(e.target.value) } })} /></Field>
            <Field label="Low °F"><input className="input" type="number" disabled={ro} value={w.low ?? ''} onChange={(e) => set({ weather: { ...w, low: e.target.value === '' ? null : Number(e.target.value) } })} /></Field>
            <Field label="Precipitation"><input className="input" disabled={ro} value={w.precipitation ?? ''} onChange={(e) => set({ weather: { ...w, precipitation: e.target.value } })} /></Field>
            <Field label="Wind"><input className="input" disabled={ro} value={w.wind ?? ''} onChange={(e) => set({ weather: { ...w, wind: e.target.value } })} /></Field>
          </div>
          <p className="small muted">Entered by hand. Automatic job-site weather arrives in a later phase.</p>
        </Panel>
        <Panel title="Notes">
          <div className="form-grid">
            {text('Work performed', 'workSummary', 5)}
            {text('Delays and issues', 'delays', 2)}
          </div>
        </Panel>
      </div>
      <Panel title={`Labor — ${totalWorkers} workers, ${Math.round(totalHours * 10) / 10} worker-hours`} flush>
        <table className="table compact line-table">
          <thead><tr><th>Name / company</th><th>Trade</th><th style={{ width: 90 }}>Workers</th><th style={{ width: 90 }}>Hours each</th><th className="hide-sm">Notes</th>{!ro && <th />}</tr></thead>
          <tbody>
            {form.labor.map((l, i) => (
              <tr key={i}>
                <td>{ro ? l.name : <input className="input" value={l.name} onChange={(e) => set({ labor: form.labor.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />}</td>
                <td>{ro ? l.trade : <input className="input" value={l.trade ?? ''} onChange={(e) => set({ labor: form.labor.map((x, j) => (j === i ? { ...x, trade: e.target.value } : x)) })} />}</td>
                <td>{ro ? l.workers : <input className="input" type="number" min={0} value={l.workers} onChange={(e) => set({ labor: form.labor.map((x, j) => (j === i ? { ...x, workers: Number(e.target.value) } : x)) })} />}</td>
                <td>{ro ? l.hours : <input className="input" type="number" min={0} max={24} step={0.25} value={l.hours} onChange={(e) => set({ labor: form.labor.map((x, j) => (j === i ? { ...x, hours: Number(e.target.value) } : x)) })} />}</td>
                <td className="hide-sm">{ro ? l.notes : <input className="input" value={l.notes ?? ''} onChange={(e) => set({ labor: form.labor.map((x, j) => (j === i ? { ...x, notes: e.target.value } : x)) })} />}</td>
                {!ro && <td><button className="btn btn-ghost btn-icon" aria-label="Remove line" onClick={() => set({ labor: form.labor.filter((_, j) => j !== i) })}><Trash2 size={14} /></button></td>}
              </tr>
            ))}
          </tbody>
        </table>
        {!ro && <div style={{ padding: 8 }}><button className="btn btn-sm" onClick={() => set({ labor: [...form.labor, { name: '', workers: 1, hours: 8 }] })}><Plus size={14} /> Add line</button></div>}
      </Panel>
      <Panel title="Equipment" flush>
        <table className="table compact line-table">
          <thead><tr><th>Equipment</th><th style={{ width: 90 }}>Hours</th><th style={{ width: 70 }}>Idle</th><th className="hide-sm">Notes</th>{!ro && <th />}</tr></thead>
          <tbody>
            {form.equipment.map((e, i) => (
              <tr key={i}>
                <td>{ro ? e.name : <input className="input" value={e.name} onChange={(ev) => set({ equipment: form.equipment.map((x, j) => (j === i ? { ...x, name: ev.target.value } : x)) })} />}</td>
                <td>{ro ? e.hours : <input className="input" type="number" min={0} max={24} step={0.25} value={e.hours} onChange={(ev) => set({ equipment: form.equipment.map((x, j) => (j === i ? { ...x, hours: Number(ev.target.value) } : x)) })} />}</td>
                <td><input type="checkbox" disabled={ro} checked={!!e.idle} onChange={(ev) => set({ equipment: form.equipment.map((x, j) => (j === i ? { ...x, idle: ev.target.checked } : x)) })} aria-label="Idle" /></td>
                <td className="hide-sm">{ro ? e.notes : <input className="input" value={e.notes ?? ''} onChange={(ev) => set({ equipment: form.equipment.map((x, j) => (j === i ? { ...x, notes: ev.target.value } : x)) })} />}</td>
                {!ro && <td><button className="btn btn-ghost btn-icon" aria-label="Remove line" onClick={() => set({ equipment: form.equipment.filter((_, j) => j !== i) })}><Trash2 size={14} /></button></td>}
              </tr>
            ))}
          </tbody>
        </table>
        {!ro && <div style={{ padding: 8 }}><button className="btn btn-sm" onClick={() => set({ equipment: [...form.equipment, { name: '', hours: 0 }] })}><Plus size={14} /> Add line</button></div>}
      </Panel>
      <div className="grid grid-2" style={{ marginBottom: 16 }}>
        <Panel title="Site"><div className="form-grid">{text('Visitors and inspections', 'visitors', 2)}{text('Deliveries', 'deliveries', 2)}{text('Safety', 'safetyNotes', 2)}</div></Panel>
        <Panel title={`Photos (${form.photos.length})`} actions={!ro ? <><input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={(e) => { addPhotos(e.target.files); e.target.value = ''; }} /><button className="btn btn-sm" onClick={() => fileRef.current?.click()}><Upload size={14} /> Add photos</button></> : undefined}>
          {!form.photos.length ? <p className="muted">No photos.</p> : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
              {form.photos.map((p, i) => (
                <div key={p.fileId}>
                  <a href={fileUrl(p.fileId)} target="_blank" rel="noreferrer"><img src={fileUrl(p.fileId)} alt={p.caption || p.name || 'Photo'} style={{ width: '100%', height: 110, objectFit: 'cover', border: '1px solid var(--border)' }} loading="lazy" /></a>
                  {ro ? <div className="small">{p.caption}</div> : (
                    <div className="row" style={{ gap: 4 }}>
                      <input className="input" style={{ height: 28 }} placeholder="Caption" value={p.caption ?? ''} onChange={(e) => set({ photos: form.photos.map((x, j) => (j === i ? { ...x, caption: e.target.value } : x)) })} />
                      <button className="btn btn-ghost btn-icon" aria-label="Remove photo" onClick={() => set({ photos: form.photos.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>
      {deciding && (
        <Modal title={deciding === 'reject' ? 'Return report for changes' : 'Reopen approved report'} onClose={() => setDeciding(null)} footer={<button className="btn btn-primary" disabled={!reason.trim()} onClick={() => workflow(() => post(`/api/daily-reports/${r.id}/decide`, { action: deciding, reason }), deciding === 'reject' ? 'Returned' : 'Reopened')}>{deciding === 'reject' ? 'Return' : 'Reopen'}</button>}>
          <Field label="Reason" full><textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </Modal>
      )}
    </>
  );
}

export default function DailyReportsTab({ data }: { data: ProjectDetail }) {
  return (
    <Routes>
      <Route index element={<ReportList projectId={data.project.id} />} />
      <Route path=":reportId" element={<ReportEditor />} />
    </Routes>
  );
}
