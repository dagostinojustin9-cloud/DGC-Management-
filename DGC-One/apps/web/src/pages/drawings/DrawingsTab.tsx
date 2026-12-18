import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileStack, FileText, LayoutGrid, List, MessageSquare, TriangleAlert, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Route, Routes, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { get, post } from '../../lib/api';
import { fmtDate, timeAgo, todayStr } from '../../lib/format';
import { uploadFile } from '../../lib/upload';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, Panel, errMsg, useToast } from '../../components/ui';
import { DropZone } from '../../components/Upload';
import type { ProjectDetail } from '../projects/ProjectPage';
import { guessSheetInfo, loadLocalPdf, loadPdf, pageSize, renderRegion } from './pdf';
import { SheetViewer, isAutoNumber } from './SheetViewer';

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
      <Route path="sheets" element={<SheetIndex projectId={projectId} allSheets />} />
      <Route path="issues" element={<SheetIndex projectId={projectId} issues />} />
      <Route path=":sheetId" element={<ViewerRoute projectId={projectId} />} />
    </Routes>
  );
}

function ViewerRoute({ projectId }: { projectId: string }) {
  const { sheetId } = useParams<{ sheetId: string }>();
  const [params] = useSearchParams();
  const idx = useDrawingIndex(projectId);
  const docKey = params.get('doc');
  const all = idx.data?.sheets ?? [];
  const docs = idx.data ? groupDocuments(idx.data) : [];
  const doc = docKey ? docs.find((d) => d.key === docKey) : null;
  const sheets = doc ? doc.sheets : all;
  return <SheetViewer key={sheetId} projectId={projectId} sheetId={sheetId!} sheets={sheets} doc={doc ? { key: doc.key, name: doc.name } : null} />;
}

export interface DrawingDocument {
  key: string;
  setId: string | null;
  name: string;
  issuedOn: string | null;
  sheets: SheetSummary[];
}

/** A drawing document = one uploaded set (a multi-page PDF stays together). Sheets with no set are grouped last. */
export function groupDocuments(d: IndexData): DrawingDocument[] {
  const out: DrawingDocument[] = d.sets.map((x) => ({ key: x.id, setId: x.id, name: x.name, issuedOn: x.issued_on, sheets: [] }));
  const byId = new Map(out.map((x) => [x.key, x]));
  const loose: DrawingDocument = { key: 'unfiled', setId: null, name: 'Other sheets', issuedOn: null, sheets: [] };
  for (const sh of d.sheets) (sh.set_id && byId.get(sh.set_id) ? byId.get(sh.set_id)! : loose).sheets.push(sh);
  return [...out.filter((x) => x.sheets.length), ...(loose.sheets.length ? [loose] : [])];
}

function docHref(projectId: string, doc: DrawingDocument) {
  return `/projects/${projectId}/drawings/${doc.sheets[0].id}?doc=${encodeURIComponent(doc.key)}`;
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

function SheetIndex({ projectId, issues, allSheets }: { projectId: string; issues?: boolean; allSheets?: boolean }) {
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
  const docs = groupDocuments(d);
  const showDocs = !issues && !allSheets;

  return (
    <div className="stack">
      <div className="toolbar">
        <nav className="seg">
          <NavLink end to={`/projects/${projectId}/drawings`} className={({ isActive }) => (isActive ? 'active' : '')}>
            <FileText size={14} /> Documents ({docs.length})
          </NavLink>
          <NavLink to={`/projects/${projectId}/drawings/sheets`} className={({ isActive }) => (isActive ? 'active' : '')}>
            <FileStack size={14} /> All pages ({d.sheets.length})
          </NavLink>
          <NavLink to={`/projects/${projectId}/drawings/issues`} className={({ isActive }) => (isActive ? 'active' : '')}>
            <TriangleAlert size={14} /> Issues
          </NavLink>
        </nav>
        {allSheets && (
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
      ) : showDocs ? (
        !docs.length ? (
          <Panel>
            <Empty icon={<FileText size={26} />} title="No drawings yet">
              {d.permissions.upload ? 'Upload a PDF. A multi-page PDF stays together as one document you can page through, mark up and discuss.' : 'Drawings will appear here once they are uploaded.'}
            </Empty>
          </Panel>
        ) : (
          <div className="sheet-grid">
            {docs.map((doc) => {
              const issuesOpen = doc.sheets.reduce((n, x) => n + x.open_issues, 0);
              const marks = doc.sheets.reduce((n, x) => n + x.markup_count, 0);
              const pendingN = doc.sheets.filter((x) => x.pending_revisions > 0 || !x.current_revision_id).length;
              const fresh = doc.sheets.some(isNew);
              return (
                <Link key={doc.key} to={docHref(projectId, doc)} className="sheet-card">
                  <div className="sheet-thumb">
                    <SheetThumb s={doc.sheets[0]} projectId={projectId} />
                    {doc.sheets.length > 1 && <span className="doc-pages">{doc.sheets.length} pages</span>}
                  </div>
                  <div className="sheet-meta">
                    <div className="row">
                      <strong className="truncate">{doc.name}</strong>
                      <div style={{ flex: 1 }} />
                      {fresh && <Badge tone="info">New</Badge>}
                    </div>
                    <div className="small muted">{doc.issuedOn ? `Issued ${fmtDate(doc.issuedOn)}` : `${doc.sheets.length} page${doc.sheets.length === 1 ? '' : 's'}`}</div>
                    <div className="row small muted" style={{ gap: 10 }}>
                      {issuesOpen > 0 && (
                        <span style={{ color: 'var(--danger)' }}>
                          <TriangleAlert size={12} /> {issuesOpen}
                        </span>
                      )}
                      {marks > 0 && (
                        <span>
                          <MessageSquare size={12} /> {marks}
                        </span>
                      )}
                      {pendingN > 0 && <Badge tone="warn">Awaiting approval</Badge>}
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )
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
                      <strong>{isAutoNumber(s.number) ? s.title : s.number}</strong>
                      <span className="muted small">Rev {s.current_revision ?? '—'}</span>
                      <div style={{ flex: 1 }} />
                      {isNew(s) && <Badge tone="info">New</Badge>}
                    </div>
                    <div className="truncate small">{isAutoNumber(s.number) ? docName(d, s) : s.title}</div>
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
                        <strong>{isAutoNumber(s.number) ? '—' : s.number}</strong> {isNew(s) && <Badge tone="info">New</Badge>}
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

function docName(d: IndexData, s: SheetSummary) {
  return d.sets.find((x) => x.id === s.set_id)?.name ?? '';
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
  guessed: string | null;
  guessedTitle: string | null;
}

/**
 * Upload a PDF as one drawing document. Every page is kept together (one set) and opened in a
 * single viewer; uploading a revised PDF to an existing document adds a new revision of each page.
 */
function UploadDrawingsModal({ projectId, sets, canPublish, onClose }: { projectId: string; sets: IndexData['sets']; canPublish: boolean; onClose: () => void }) {
  const idx = useDrawingIndex(projectId);
  const [file, setFile] = useState<File | null>(null);
  const [pages, setPages] = useState<PageRow[] | null>(null);
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [stage, setStage] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [mode, setMode] = useState<'new' | 'revision'>('new');
  const [meta, setMeta] = useState({ name: '', revision: '0', revisionDate: todayStr(), description: '', setId: '', makeCurrent: canPublish });
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const docs = useMemo(() => (idx.data ? groupDocuments(idx.data).filter((x) => x.setId) : []), [idx.data]);
  const taken = useMemo(() => new Set((idx.data?.sheets ?? []).map((s) => s.number.toUpperCase())), [idx.data]);

  /** Work out sheet numbers: revision → map page N to the document's page N; new → title-block number or an internal page id. */
  function assign(rows: PageRow[], m: 'new' | 'revision', setId: string): PageRow[] {
    if (m === 'revision') {
      const target = docs.find((x) => x.setId === setId);
      const used = new Set(taken);
      let n = 0;
      return rows.map((r, i) => {
        const ex = target?.sheets[i];
        if (ex) return { ...r, number: ex.number, title: ex.title, discipline: ex.discipline, existing: true };
        let num: string;
        do num = `D${sets.length + 1 + n++}-P${i + 1}`;
        while (used.has(num.toUpperCase()));
        used.add(num.toUpperCase());
        return { ...r, number: num, title: r.guessedTitle ?? `Page ${i + 1}`, existing: false };
      });
    }
    let docNo = sets.length + 1;
    while (rows.some((_, i) => taken.has(`D${docNo}-P${i + 1}`))) docNo++;
    const used = new Set<string>();
    return rows.map((r, i) => {
      const g = r.guessed?.trim();
      const ok = g && !taken.has(g.toUpperCase()) && !used.has(g.toUpperCase());
      const num = ok ? g! : `D${docNo}-P${i + 1}`;
      used.add(num.toUpperCase());
      return { ...r, number: num, title: r.guessedTitle ?? `Page ${i + 1}`, discipline: ok ? guessDiscipline(num) : 'general', existing: false };
    });
  }

  async function read(f: File) {
    setFile(f);
    setErr(null);
    setReading(true);
    setMeta((m) => ({ ...m, name: m.name || f.name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').slice(0, 120) }));
    try {
      const doc = await loadLocalPdf(await f.arrayBuffer());
      const rows: PageRow[] = [];
      for (let i = 0; i < doc.numPages; i++) {
        setStage(`Reading page ${i + 1} of ${doc.numPages}`);
        const p = await doc.getPage(i + 1);
        const sz = pageSize(p);
        const g = await guessSheetInfo(p).catch(() => ({ number: null, title: null }));
        const c = document.createElement('canvas');
        await renderRegion(p, c, 480 / sz.width).promise;
        const thumb = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/jpeg', 0.8));
        rows.push({ pageIndex: i, number: '', title: '', discipline: 'general', width: sz.width, height: sz.height, include: true, thumb: thumb ?? undefined, guessed: g.number, guessedTitle: g.title });
      }
      await doc.destroy();
      setPages(assign(rows, mode, meta.setId));
    } catch (e) {
      setErr(`Could not read this PDF: ${errMsg(e)}`);
      setFile(null);
    }
    setReading(false);
    setStage('');
  }

  function changeMode(m: 'new' | 'revision', setId = meta.setId) {
    setMode(m);
    const sid = m === 'revision' ? setId || docs[0]?.setId || '' : '';
    const cur = docs.find((x) => x.setId === sid)?.sheets.find((x) => x.current_revision)?.current_revision ?? '0';
    setMeta((x) => ({ ...x, setId: sid, revision: m === 'revision' ? nextRev(cur) : '0' }));
    if (pages) setPages(assign(pages, m, sid));
  }

  async function publish() {
    if (!file || !pages) return;
    const chosen = pages.filter((p) => p.include);
    const nums = chosen.map((p) => p.number.trim().toUpperCase());
    if (mode === 'new' && !meta.name.trim()) return setErr('Give the document a name.');
    if (mode === 'revision' && !meta.setId) return setErr('Choose the document this is a revision of.');
    if (nums.some((n) => !n)) return setErr('Every included page needs a sheet number.');
    if (new Set(nums).size !== nums.length) return setErr('Two pages have the same sheet number.');
    setErr(null);
    try {
      setStage('Uploading PDF');
      const up = await uploadFile(file, { purpose: 'drawing', projectId, onProgress: (p) => setProgress(p) });
      setProgress(null);
      const withThumbs = [];
      for (const [i, p] of chosen.entries()) {
        setStage(`Saving page previews ${i + 1}/${chosen.length}`);
        let thumbFileId: string | null = null;
        if (p.thumb) {
          try {
            thumbFileId = (await uploadFile(new File([p.thumb], `page-${p.pageIndex + 1}.jpg`, { type: 'image/jpeg' }), { purpose: 'drawing', projectId })).id;
          } catch {
            thumbFileId = null; // previews are optional
          }
        }
        withThumbs.push({ pageIndex: p.pageIndex, number: p.number.trim(), title: p.title.trim() || `Page ${p.pageIndex + 1}`, discipline: p.discipline, width: p.width, height: p.height, thumbFileId });
      }
      setStage('Saving document');
      const r = await post<{ created: { sheetId: string }[]; status: string; setId: string | null }>(`/api/drawings/projects/${projectId}/publish`, {
        fileId: up.id,
        setId: mode === 'revision' ? meta.setId : null,
        newSetName: mode === 'new' ? meta.name.trim() : null,
        revision: meta.revision,
        revisionDate: meta.revisionDate || null,
        description: meta.description || null,
        makeCurrent: meta.makeCurrent,
        pages: withThumbs,
      });
      await qc.invalidateQueries({ queryKey: ['drawings', projectId] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast(r.status === 'current' ? `Document saved (${r.created.length} page${r.created.length === 1 ? '' : 's'})` : `Uploaded and sent for approval (${r.created.length} page${r.created.length === 1 ? '' : 's'})`);
      onClose();
      if (r.setId && r.created[0]) nav(`/projects/${projectId}/drawings/${r.created[0].sheetId}?doc=${encodeURIComponent(r.setId)}`);
    } catch (e) {
      setErr(errMsg(e));
      setStage('');
      setProgress(null);
    }
  }

  const busy = reading || !!stage;
  const target = docs.find((x) => x.setId === meta.setId);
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
            {meta.makeCurrent ? 'Save document' : 'Upload for approval'}
          </button>
        </>
      }
    >
      <div className="stack">
        {err && <div className="alert alert-danger">{err}</div>}
        {docs.length > 0 && (
          <div className="seg" role="radiogroup" aria-label="Upload type">
            <button className={mode === 'new' ? 'active' : ''} onClick={() => changeMode('new')} disabled={busy}>
              New document
            </button>
            <button className={mode === 'revision' ? 'active' : ''} onClick={() => changeMode('revision')} disabled={busy}>
              New revision of an existing document
            </button>
          </div>
        )}
        {!file && <DropZone accept=".pdf" onFiles={(f) => void read(f[0])}>Drop a PDF here or click to choose. All of its pages stay together in one document.</DropZone>}
        {reading && <Loading />}
        {pages && (
          <>
            <div className="form-grid">
              {mode === 'new' ? (
                <Field label="Document name" full>
                  <input className="input" value={meta.name} onChange={(e) => setMeta({ ...meta, name: e.target.value })} maxLength={120} placeholder="e.g. Architectural set – Issued for Construction" />
                </Field>
              ) : (
                <Field label="Revision of" full>
                  <select className="input" value={meta.setId} onChange={(e) => changeMode('revision', e.target.value)}>
                    {docs.map((x) => (
                      <option key={x.key} value={x.setId!}>
                        {x.name} ({x.sheets.length} pages)
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              <Field label="Revision">
                <input className="input" value={meta.revision} onChange={(e) => setMeta({ ...meta, revision: e.target.value })} maxLength={20} />
              </Field>
              <Field label="Date">
                <input className="input" type="date" value={meta.revisionDate} onChange={(e) => setMeta({ ...meta, revisionDate: e.target.value })} />
              </Field>
              <Field label="Note (optional)" full>
                <input className="input" placeholder="e.g. ASI-02 revised stair" value={meta.description} onChange={(e) => setMeta({ ...meta, description: e.target.value })} />
              </Field>
              {canPublish ? (
                <label className="checkbox full">
                  <input type="checkbox" checked={meta.makeCurrent} onChange={(e) => setMeta({ ...meta, makeCurrent: e.target.checked })} /> Make this the current version now (otherwise it waits for approval)
                </label>
              ) : (
                <div className="small muted full">A project manager will approve this upload before it replaces the current version.</div>
              )}
            </div>
            <div className="small muted">
              {file?.name} · {pages.length} page{pages.length === 1 ? '' : 's'} — saved as one document.
              {mode === 'revision' && target && pages.length !== target.sheets.length && ` The existing document has ${target.sheets.length} pages; pages are matched in order${pages.length > target.sheets.length ? ' and extra pages are added' : ''}.`}
            </div>
            <details>
              <summary className="small" style={{ cursor: 'pointer' }}>
                Page details (optional): sheet numbers, titles, leave pages out
              </summary>
              <div style={{ maxHeight: 320, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 'var(--radius)', marginTop: 8 }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th style={{ width: 30 }} />
                      <th style={{ width: 60 }}>Page</th>
                      <th style={{ width: 140 }}>Sheet number</th>
                      <th>Title</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pages.map((p, i) => {
                      const set = (patch: Partial<PageRow>) => setPages(pages.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                      return (
                        <tr key={i} style={{ opacity: p.include ? 1 : 0.5 }}>
                          <td>
                            <input type="checkbox" checked={p.include} onChange={(e) => set({ include: e.target.checked })} aria-label={`Include page ${i + 1}`} />
                          </td>
                          <td>{i + 1}</td>
                          <td>
                            <input className="input input-sm" value={isAutoNumber(p.number) ? '' : p.number} placeholder="(none)" disabled={p.existing} onChange={(e) => set({ number: e.target.value || p.number })} maxLength={40} />
                          </td>
                          <td>
                            <input className="input input-sm" value={p.title} disabled={p.existing} onChange={(e) => set({ title: e.target.value })} maxLength={200} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        )}
      </div>
    </Modal>
  );
}

function nextRev(r: string) {
  if (/^\d+$/.test(r)) return String(Number(r) + 1);
  if (/^[A-Y]$/i.test(r)) return String.fromCharCode(r.charCodeAt(0) + 1);
  return r;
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
