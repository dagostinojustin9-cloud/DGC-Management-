import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileStack, LayoutGrid, List, MessageSquare, TriangleAlert, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { get, post } from '../../lib/api';
import { fmtDate, timeAgo, todayStr } from '../../lib/format';
import { uploadFile } from '../../lib/upload';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, Panel, errMsg, useToast } from '../../components/ui';
import { DropZone } from '../../components/Upload';
import type { ProjectDetail } from '../projects/ProjectPage';
import { guessSheetInfo, loadLocalPdf, loadPdf, pageSize, renderRegion } from './pdf';
import { SheetViewer } from './SheetViewer';

export interface SheetSummary {
  id: string;
  number: string;
  title: string;
  discipline: string;
  set_id: string | null;
  current_revision_id: string | null;
  current_revision: string | null;
  current_revision_date: string | null;
  thumb_file_id: string | null;
  pending_revisions: number;
  markup_count: number;
  open_issues: number;
  last_markup_at: string | null;
  viewed_at: string | null;
  updated_at: string;
}
interface IndexData {
  sets: { id: string; name: string; issued_on: string | null; description: string | null }[];
  sheets: SheetSummary[];
  permissions: { upload: boolean; approveRevisions: boolean; markup: boolean; approveMarkups: boolean };
}

export const DISCIPLINE_LABELS: Record<string, string> = {
  general: 'General',
  civil: 'Civil',
  landscape: 'Landscape',
  architectural: 'Architectural',
  structural: 'Structural',
  mechanical: 'Mechanical',
  plumbing: 'Plumbing',
  electrical: 'Electrical',
  fire_protection: 'Fire protection',
  interiors: 'Interiors',
  other: 'Other',
};

export function useDrawingIndex(projectId: string) {
  return useQuery({ queryKey: ['drawings', projectId], queryFn: () => get<IndexData>(`/api/drawings/projects/${projectId}`) });
}

export default function DrawingsTab({ data }: { data: ProjectDetail }) {
  const projectId = data.project.id;
  return (
    <Routes>
      <Route index element={<SheetIndex projectId={projectId} />} />
      <Route path="issues" element={<SheetIndex projectId={projectId} issues />} />
      <Route path=":sheetId" element={<ViewerRoute projectId={projectId} />} />
    </Routes>
  );
}

function ViewerRoute({ projectId }: { projectId: string }) {
  const { sheetId } = useParams<{ sheetId: string }>();
  const idx = useDrawingIndex(projectId);
  return <SheetViewer key={sheetId} projectId={projectId} sheetId={sheetId!} sheets={idx.data?.sheets ?? []} />;
}

/** Thumbnail: uses the stored image if there is one, otherwise renders page 1 of the revision lazily. */
function SheetThumb({ s, projectId }: { s: SheetSummary; projectId: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const rev = useQuery({
    queryKey: ['sheet', s.id],
    queryFn: () => get<{ revisions: { id: string; file_id: string; page_index: number }[] }>(`/api/drawings/sheets/${s.id}`),
    enabled: visible && !s.thumb_file_id,
    staleTime: 60_000,
  });
  useEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && setVisible(true), { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    const r = rev.data?.revisions.find((x) => x.id === s.current_revision_id) ?? rev.data?.revisions[0];
    if (!r || !ref.current) return;
    let task: { cancel: () => void } | null = null;
    loadPdf(r.file_id)
      .then((d) => d.getPage(r.page_index + 1))
      .then((p) => {
        const sz = pageSize(p);
        task = renderRegion(p, ref.current!, 360 / sz.width);
      })
      .catch(() => {});
    return () => task?.cancel();
  }, [rev.data, s.current_revision_id]);
  void projectId;
  if (s.thumb_file_id) return <img src={`/api/files/${s.thumb_file_id}/content`} alt="" loading="lazy" />;
  return <canvas ref={ref} aria-hidden />;
}

function SheetIndex({ projectId, issues }: { projectId: string; issues?: boolean }) {
  const q = useDrawingIndex(projectId);
  const [search, setSearch] = useState('');
  const [discipline, setDiscipline] = useState('');
  const [setId, setSetId] = useState('');
  const [layout, setLayout] = useState<'grid' | 'list'>(() => (localStorage.getItem('dgc.sheetLayout') as 'grid' | 'list') ?? 'grid');
  const [uploading, setUploading] = useState(false);
  const nav = useNavigate();
  const sheets = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data?.sheets ?? []).filter(
      (x) => (!s || x.number.toLowerCase().includes(s) || x.title.toLowerCase().includes(s)) && (!discipline || x.discipline === discipline) && (!setId || x.set_id === setId),
    );
  }, [q.data, search, discipline, setId]);
  useEffect(() => localStorage.setItem('dgc.sheetLayout', layout), [layout]);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data!;
  const pending = d.sheets.filter((s) => s.pending_revisions > 0);
  const disciplines = [...new Set(d.sheets.map((s) => s.discipline))];

  return (
    <div className="stack">
      <div className="toolbar">
        <nav className="seg">
          <NavLink end to={`/projects/${projectId}/drawings`} className={({ isActive }) => (isActive ? 'active' : '')}>
            <FileStack size={14} /> Sheets ({d.sheets.length})
          </NavLink>
          <NavLink to={`/projects/${projectId}/drawings/issues`} className={({ isActive }) => (isActive ? 'active' : '')}>
            <TriangleAlert size={14} /> Issues
          </NavLink>
        </nav>
        {!issues && (
          <>
            <input className="input" style={{ maxWidth: 240 }} placeholder="Search sheet number or title" value={search} onChange={(e) => setSearch(e.target.value)} />
            <select className="input" style={{ width: 170 }} value={discipline} onChange={(e) => setDiscipline(e.target.value)} aria-label="Discipline">
              <option value="">All disciplines</option>
              {disciplines.map((x) => (
                <option key={x} value={x}>
                  {DISCIPLINE_LABELS[x] ?? x}
                </option>
              ))}
            </select>
            {d.sets.length > 0 && (
              <select className="input" style={{ width: 200 }} value={setId} onChange={(e) => setSetId(e.target.value)} aria-label="Drawing set">
                <option value="">All sets</option>
                {d.sets.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            )}
            <div className="seg">
              <button className={layout === 'grid' ? 'active' : ''} onClick={() => setLayout('grid')} aria-label="Grid view">
                <LayoutGrid size={14} />
              </button>
              <button className={layout === 'list' ? 'active' : ''} onClick={() => setLayout('list')} aria-label="List view">
                <List size={14} />
              </button>
            </div>
          </>
        )}
        <div style={{ flex: 1 }} />
        {d.permissions.upload && (
          <button className="btn btn-primary" onClick={() => setUploading(true)}>
            <Upload size={15} /> Upload drawings
          </button>
        )}
      </div>

      {issues ? (
        <IssuesList projectId={projectId} />
      ) : (
        <>
          {pending.length > 0 && (d.permissions.approveRevisions || d.permissions.upload) && (
            <div className="alert alert-warn">
              {pending.length} sheet{pending.length === 1 ? ' has' : 's have'} a revision waiting for approval:{' '}
              {pending.map((s, i) => (
                <span key={s.id}>
                  {i > 0 && ', '}
                  <Link to={`/projects/${projectId}/drawings/${s.id}`}>{s.number}</Link>
                </span>
              ))}
              . Open the sheet and use the Revisions tab to review.
            </div>
          )}
          {!d.sheets.length ? (
            <Panel>
              <Empty icon={<FileStack size={26} />} title="No drawings yet">
                {d.permissions.upload ? 'Upload a PDF drawing set. Each page becomes a sheet; re-uploading a sheet number adds a new revision.' : 'Drawings will appear here once they are uploaded.'}
              </Empty>
            </Panel>
          ) : layout === 'grid' ? (
            <div className="sheet-grid">
              {sheets.map((s) => (
                <Link key={s.id} to={`/projects/${projectId}/drawings/${s.id}`} className="sheet-card">
                  <div className="sheet-thumb">
                    <SheetThumb s={s} projectId={projectId} />
                  </div>
                  <div className="sheet-meta">
                    <div className="row">
                      <strong>{s.number}</strong>
                      <span className="muted small">Rev {s.current_revision ?? '—'}</span>
                      <div style={{ flex: 1 }} />
                      {isNew(s) && <Badge tone="info">New</Badge>}
                    </div>
                    <div className="truncate small">{s.title}</div>
                    <div className="row small muted" style={{ gap: 10 }}>
                      {s.open_issues > 0 && (
                        <span style={{ color: 'var(--danger)' }}>
                          <TriangleAlert size={12} /> {s.open_issues}
                        </span>
                      )}
                      {s.markup_count > 0 && (
                        <span>
                          <MessageSquare size={12} /> {s.markup_count}
                        </span>
                      )}
                      {s.pending_revisions > 0 && <Badge tone="warn">Pending rev</Badge>}
                      {!s.current_revision_id && <Badge tone="warn">Awaiting approval</Badge>}
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <Panel flush>
              <table className="table">
                <thead>
                  <tr>
                    <th>Sheet</th>
                    <th>Title</th>
                    <th className="hide-sm">Discipline</th>
                    <th>Rev</th>
                    <th className="hide-sm">Date</th>
                    <th>Issues</th>
                    <th className="hide-sm">Markups</th>
                  </tr>
                </thead>
                <tbody>
                  {sheets.map((s) => (
                    <tr key={s.id} className="clickable" onClick={() => nav(`/projects/${projectId}/drawings/${s.id}`)}>
                      <td>
                        <strong>{s.number}</strong> {isNew(s) && <Badge tone="info">New</Badge>}
                      </td>
                      <td>{s.title}</td>
                      <td className="hide-sm">{DISCIPLINE_LABELS[s.discipline] ?? s.discipline}</td>
                      <td>
                        {s.current_revision ?? '—'} {s.pending_revisions > 0 && <Badge tone="warn">Pending</Badge>}
                      </td>
                      <td className="hide-sm">{fmtDate(s.current_revision_date)}</td>
                      <td>{s.open_issues > 0 ? <Badge tone="danger">{s.open_issues} open</Badge> : <span className="muted">—</span>}</td>
                      <td className="hide-sm">{s.markup_count || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          )}
        </>
      )}
      {uploading && <UploadDrawingsModal projectId={projectId} sets={d.sets} canPublish={d.permissions.approveRevisions} onClose={() => setUploading(false)} />}
    </div>
  );
}

/** "New" = changed (new revision or markups by others) since this user last opened the sheet. */
function isNew(s: SheetSummary) {
  if (!s.current_revision_id) return false;
  if (!s.viewed_at) return true;
  return s.updated_at > s.viewed_at || (!!s.last_markup_at && s.last_markup_at > s.viewed_at);
}

interface Issue {
  id: string;
  sheet_id: string;
  sheet_number: string;
  sheet_title: string;
  text: string | null;
  status: string;
  assignee_name: string | null;
  due_date: string | null;
  created_by_name: string;
  created_at: string;
  comment_count: number;
}

function IssuesList({ projectId }: { projectId: string }) {
  const [status, setStatus] = useState<'open' | 'resolved' | 'all'>('open');
  const [mine, setMine] = useState(false);
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['drawing-issues', projectId, status, mine], queryFn: () => get<{ items: Issue[] }>(`/api/drawings/projects/${projectId}/issues?status=${status}${mine ? '&mine=1' : ''}`) });
  const today = todayStr();
  return (
    <Panel
      flush
      title="Drawing issues"
      actions={
        <div className="row">
          <select className="input input-sm" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="open">Open</option>
            <option value="resolved">Resolved</option>
            <option value="all">All</option>
          </select>
          <label className="checkbox small">
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Assigned to me
          </label>
        </div>
      }
    >
      {q.isLoading && <Loading />}
      {q.data && !q.data.items.length && <Empty icon={<TriangleAlert size={22} />} title="No issues" />}
      {q.data && q.data.items.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>Issue</th>
              <th>Sheet</th>
              <th className="hide-sm">Assigned to</th>
              <th>Due</th>
              <th className="hide-sm">Opened</th>
            </tr>
          </thead>
          <tbody>
            {q.data.items.map((i) => (
              <tr key={i.id} className="clickable" onClick={() => nav(`/projects/${projectId}/drawings/${i.sheet_id}?markup=${i.id}`)}>
                <td>
                  <div>{i.text}</div>
                  <div className="small muted">
                    <Badge tone={i.status === 'open' ? 'danger' : 'ok'}>{i.status === 'open' ? 'Open' : 'Resolved'}</Badge> {i.comment_count > 0 && `${i.comment_count} comments`}
                  </div>
                </td>
                <td>
                  <strong>{i.sheet_number}</strong>
                  <div className="small muted">{i.sheet_title}</div>
                </td>
                <td className="hide-sm">{i.assignee_name ?? <span className="muted">Unassigned</span>}</td>
                <td>{i.due_date ? i.status === 'open' && i.due_date < today ? <Badge tone="danger">Overdue · {fmtDate(i.due_date)}</Badge> : fmtDate(i.due_date) : '—'}</td>
                <td className="hide-sm small">
                  {i.created_by_name} · {timeAgo(i.created_at)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- Upload & publish

interface PageRow {
  pageIndex: number;
  number: string;
  title: string;
  discipline: string;
  width: number;
  height: number;
  include: boolean;
  thumb?: Blob;
  existing?: boolean;
}

function UploadDrawingsModal({ projectId, sets, canPublish, onClose }: { projectId: string; sets: IndexData['sets']; canPublish: boolean; onClose: () => void }) {
  const idx = useDrawingIndex(projectId);
  const [file, setFile] = useState<File | null>(null);
  const [pages, setPages] = useState<PageRow[] | null>(null);
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [stage, setStage] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [meta, setMeta] = useState({ revision: '0', revisionDate: todayStr(), description: '', setId: '', newSetName: '', makeCurrent: canPublish });
  const qc = useQueryClient();
  const toast = useToast();
  const existing = useMemo(() => new Map((idx.data?.sheets ?? []).map((s) => [s.number.toUpperCase(), s])), [idx.data]);

  async function read(f: File) {
    setFile(f);
    setErr(null);
    setReading(true);
    try {
      const doc = await loadLocalPdf(await f.arrayBuffer());
      const rows: PageRow[] = [];
      for (let i = 0; i < doc.numPages; i++) {
        setStage(`Reading page ${i + 1} of ${doc.numPages}`);
        const p = await doc.getPage(i + 1);
        const sz = pageSize(p);
        const g = await guessSheetInfo(p).catch(() => ({ number: null, title: null }));
        const number = g.number ?? `S-${String(i + 1).padStart(3, '0')}`;
        const ex = existing.get(number.toUpperCase());
        // Thumbnail for the sheet list
        const c = document.createElement('canvas');
        await renderRegion(p, c, 480 / sz.width).promise;
        const thumb = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/jpeg', 0.8));
        rows.push({ pageIndex: i, number, title: g.title ?? ex?.title ?? `Sheet ${i + 1}`, discipline: ex?.discipline ?? guessDiscipline(number), width: sz.width, height: sz.height, include: true, thumb: thumb ?? undefined, existing: !!ex });
      }
      await doc.destroy();
      setPages(rows);
      if (rows.some((r) => r.existing)) setMeta((m) => ({ ...m, revision: '1' }));
    } catch (e) {
      setErr(`Could not read this PDF: ${errMsg(e)}`);
      setFile(null);
    }
    setReading(false);
    setStage('');
  }

  async function publish() {
    if (!file || !pages) return;
    const chosen = pages.filter((p) => p.include);
    const nums = chosen.map((p) => p.number.trim().toUpperCase());
    if (nums.some((n) => !n)) return setErr('Every included page needs a sheet number.');
    if (new Set(nums).size !== nums.length) return setErr('Two pages have the same sheet number.');
    setErr(null);
    try {
      setStage('Uploading PDF');
      const up = await uploadFile(file, { purpose: 'drawing', projectId, onProgress: (p) => setProgress(p) });
      setProgress(null);
      const withThumbs = [];
      for (const [i, p] of chosen.entries()) {
        setStage(`Saving thumbnails ${i + 1}/${chosen.length}`);
        let thumbFileId: string | null = null;
        if (p.thumb) {
          try {
            thumbFileId = (await uploadFile(new File([p.thumb], `${p.number}.jpg`, { type: 'image/jpeg' }), { purpose: 'drawing', projectId })).id;
          } catch {
            thumbFileId = null; // thumbnails are optional
          }
        }
        withThumbs.push({ pageIndex: p.pageIndex, number: p.number.trim(), title: p.title.trim() || p.number, discipline: p.discipline, width: p.width, height: p.height, thumbFileId });
      }
      setStage('Publishing sheets');
      const r = await post<{ created: unknown[]; status: string }>(`/api/drawings/projects/${projectId}/publish`, {
        fileId: up.id,
        setId: meta.setId || null,
        newSetName: !meta.setId && meta.newSetName ? meta.newSetName : null,
        revision: meta.revision,
        revisionDate: meta.revisionDate || null,
        description: meta.description || null,
        makeCurrent: meta.makeCurrent,
        pages: withThumbs,
      });
      qc.invalidateQueries({ queryKey: ['drawings', projectId] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast(r.status === 'current' ? `${r.created.length} sheet(s) published` : `${r.created.length} sheet(s) uploaded and sent for approval`);
      onClose();
    } catch (e) {
      setErr(errMsg(e));
      setStage('');
      setProgress(null);
    }
  }

  const busy = reading || !!stage;
  return (
    <Modal
      title="Upload drawings"
      wide
      onClose={() => !busy && onClose()}
      footer={
        <>
          {stage && (
            <span className="small muted" style={{ marginRight: 'auto' }}>
              {stage}
              {progress !== null && ` · ${Math.round(progress * 100)}%`}
            </span>
          )}
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!pages || busy || !pages.some((p) => p.include) || !meta.revision.trim()} onClick={publish}>
            {meta.makeCurrent ? 'Publish' : 'Upload for approval'}
          </button>
        </>
      }
    >
      <div className="stack">
        {err && <div className="alert alert-danger">{err}</div>}
        {!file && <DropZone accept=".pdf" onFiles={(f) => void read(f[0])}>Drop a PDF drawing set here or click to choose</DropZone>}
        {reading && <Loading />}
        {pages && (
          <>
            <div className="form-grid">
              <Field label="Revision">
                <input className="input" value={meta.revision} onChange={(e) => setMeta({ ...meta, revision: e.target.value })} maxLength={20} />
              </Field>
              <Field label="Revision date">
                <input className="input" type="date" value={meta.revisionDate} onChange={(e) => setMeta({ ...meta, revisionDate: e.target.value })} />
              </Field>
              <Field label="Drawing set">
                <select className="input" value={meta.setId} onChange={(e) => setMeta({ ...meta, setId: e.target.value })}>
                  <option value="">{sets.length ? 'New set…' : 'New set'}</option>
                  {sets.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </Field>
              {!meta.setId && (
                <Field label="New set name">
                  <input className="input" placeholder="e.g. Issued for Construction" value={meta.newSetName} onChange={(e) => setMeta({ ...meta, newSetName: e.target.value })} />
                </Field>
              )}
              <Field label="Description" full>
                <input className="input" placeholder="e.g. ASI-02 revised stair" value={meta.description} onChange={(e) => setMeta({ ...meta, description: e.target.value })} />
              </Field>
              {canPublish ? (
                <label className="checkbox full">
                  <input type="checkbox" checked={meta.makeCurrent} onChange={(e) => setMeta({ ...meta, makeCurrent: e.target.checked })} /> Make these the current revisions now (otherwise they wait for approval)
                </label>
              ) : (
                <div className="small muted full">New revisions will be sent to a project manager for approval before they replace the current sheets.</div>
              )}
            </div>
            <div className="small muted">
              {file?.name} · {pages.length} page{pages.length === 1 ? '' : 's'}. Sheet numbers were read from the title blocks where possible — please check them.
            </div>
            <div style={{ maxHeight: 360, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 'var(--radius)' }}>
              <table className="table">
                <thead>
                  <tr>
                    <th style={{ width: 30 }} />
                    <th style={{ width: 60 }}>Page</th>
                    <th style={{ width: 130 }}>Sheet number</th>
                    <th>Title</th>
                    <th style={{ width: 150 }}>Discipline</th>
                  </tr>
                </thead>
                <tbody>
                  {pages.map((p, i) => {
                    const set = (patch: Partial<PageRow>) => setPages(pages.map((x, j) => (j === i ? { ...x, ...patch, existing: patch.number !== undefined ? existing.has(patch.number.toUpperCase()) : x.existing } : x)));
                    return (
                      <tr key={i} style={{ opacity: p.include ? 1 : 0.5 }}>
                        <td>
                          <input type="checkbox" checked={p.include} onChange={(e) => set({ include: e.target.checked })} aria-label={`Include page ${i + 1}`} />
                        </td>
                        <td>{i + 1}</td>
                        <td>
                          <input className="input input-sm" value={p.number} onChange={(e) => set({ number: e.target.value })} maxLength={40} />
                          {p.existing && <div className="small" style={{ color: 'var(--info)' }}>New revision</div>}
                        </td>
                        <td>
                          <input className="input input-sm" value={p.title} onChange={(e) => set({ title: e.target.value })} maxLength={200} />
                        </td>
                        <td>
                          <select className="input input-sm" value={p.discipline} onChange={(e) => set({ discipline: e.target.value })}>
                            {Object.entries(DISCIPLINE_LABELS).map(([k, l]) => (
                              <option key={k} value={k}>
                                {l}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function guessDiscipline(num: string) {
  const p = num.toUpperCase();
  if (/^FP|^FA/.test(p)) return 'fire_protection';
  const map: Record<string, string> = { G: 'general', T: 'general', C: 'civil', L: 'landscape', A: 'architectural', S: 'structural', M: 'mechanical', P: 'plumbing', E: 'electrical', I: 'interiors' };
  return map[p[0]] ?? 'other';
}

/** Cross-project list of revisions waiting for approval (dashboard link target). */
export function PendingRevisionsPage() {
  const q = useQuery({
    queryKey: ['drawings-pending'],
    queryFn: () => get<{ items: { id: string; revision: string; description: string | null; created_at: string; sheet_id: string; number: string; title: string; project_id: string; project_name: string; uploaded_by_name: string | null }[] }>('/api/drawings/pending'),
  });
  const nav = useNavigate();
  return (
    <div className="page">
      <h1>Drawing revisions awaiting approval</h1>
      <Panel flush>
        {q.isLoading && <Loading />}
        {q.error && <ErrorBox error={q.error} />}
        {q.data && !q.data.items.length && <Empty title="Nothing waiting for approval" />}
        {q.data && q.data.items.length > 0 && (
          <table className="table">
            <thead>
              <tr>
                <th>Sheet</th>
                <th>Project</th>
                <th>Revision</th>
                <th className="hide-sm">Uploaded</th>
              </tr>
            </thead>
            <tbody>
              {q.data.items.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => nav(`/projects/${r.project_id}/drawings/${r.sheet_id}?rev=${r.id}`)}>
                  <td>
                    <strong>{r.number}</strong> {r.title}
                  </td>
                  <td>{r.project_name}</td>
                  <td>
                    Rev {r.revision}
                    {r.description && <div className="small muted">{r.description}</div>}
                  </td>
                  <td className="hide-sm small">
                    {r.uploaded_by_name} · {timeAgo(r.created_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}
