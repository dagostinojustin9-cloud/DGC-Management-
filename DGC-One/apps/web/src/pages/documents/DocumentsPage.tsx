import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileText, History, Upload } from 'lucide-react';
import { useState } from 'react';
import { Link, NavLink, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { get, patch, post, del } from '../../lib/api';
import { fmtBytes, fmtDate, fmtDateTime, timeAgo } from '../../lib/format';
import { fileUrl } from '../../lib/upload';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Panel, errMsg, useToast } from '../../components/ui';
import { DropZone, UploadList, useUploads } from '../../components/Upload';
import { CATEGORY_LABELS, DOC_ACCEPT, DOC_STATUS, DocumentLibrary, ExpiryBadge, VISIBILITY_LABELS } from './DocumentLibrary';

interface Row {
  id: string;
  title: string;
  project_name: string | null;
  category: string;
  status: string;
  expires_on: string | null;
  version_number: number;
  updated_at: string;
  original_name: string | null;
}

function CrossList({ mode }: { mode: 'search' | 'approval' | 'expiring' }) {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const nav = useNavigate();
  const query = useQuery({
    queryKey: ['documents', 'all', mode, search],
    queryFn: () => {
      const s = new URLSearchParams({ scope: 'all' });
      if (mode === 'approval') s.set('status', 'pending_approval');
      if (mode === 'expiring') s.set('expiring', '1');
      if (search) s.set('q', search);
      return get<{ items: Row[]; total: number }>(`/api/documents?${s}`);
    },
    enabled: mode !== 'search' || !!search,
  });
  return (
    <Panel flush title={mode === 'approval' ? 'Awaiting approval' : mode === 'expiring' ? 'Expiring within 60 days' : 'Search all documents'}>
      {mode === 'search' && (
        <form onSubmit={(e) => (e.preventDefault(), setSearch(q.trim()))} className="row" style={{ padding: 12, borderBottom: '1px solid var(--border)' }}>
          <input className="input" style={{ maxWidth: 420 }} placeholder="Search every project and the company library" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <button className="btn btn-primary">Search</button>
        </form>
      )}
      {query.isLoading && query.fetchStatus !== 'idle' && <Loading />}
      {query.data && !query.data.items.length && <Empty icon={<FileText size={22} />} title="No documents" />}
      {query.data && query.data.items.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>Document</th>
              <th>Project</th>
              <th className="hide-sm">Category</th>
              <th>Status</th>
              <th className="hide-sm">Updated</th>
            </tr>
          </thead>
          <tbody>
            {query.data.items.map((d) => (
              <tr key={d.id} className="clickable" onClick={() => nav(`/documents/${d.id}`)}>
                <td>
                  <div style={{ fontWeight: 500 }}>{d.title}</div>
                  <div className="small muted">{d.original_name}</div>
                </td>
                <td>{d.project_name ?? <span className="muted">Company library</span>}</td>
                <td className="hide-sm">{CATEGORY_LABELS[d.category]}</td>
                <td>
                  <div className="row row-wrap" style={{ gap: 4 }}>
                    <Badge tone={DOC_STATUS[d.status]?.tone}>{DOC_STATUS[d.status]?.label}</Badge>
                    <ExpiryBadge date={d.expires_on} />
                  </div>
                </td>
                <td className="hide-sm small">{fmtDate(d.updated_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

interface Detail {
  document: {
    id: string;
    title: string;
    description: string | null;
    category: string;
    visibility: string;
    status: string;
    expires_on: string | null;
    project_id: string | null;
    project_name: string | null;
    folder_name: string | null;
    created_by_name: string | null;
    created_at: string;
    current_version_id: string;
  };
  versions: { id: string; version_number: number; notes: string | null; created_at: string; uploaded_by_name: string | null; file_id: string; original_name: string; extension: string; size_bytes: number; content_type: string; scan_status: string }[];
  approvals: { id: string; status: string; comment: string | null; requested_at: string; decided_at: string | null; version_number: number; requested_by_name: string | null; decided_by_name: string | null }[];
  history: { summary: string; created_at: string }[];
  accessLog: { action: string; created_at: string; user_name: string | null }[];
  permissions: { upload: boolean; manage: boolean; approve: boolean };
}

function Preview({ v }: { v: Detail['versions'][number] }) {
  if (v.extension === 'pdf') return <iframe title="Preview" src={fileUrl(v.file_id)} style={{ width: '100%', height: '72vh', border: 0, background: 'var(--surface-3)' }} />;
  if (['jpg', 'jpeg', 'png', 'webp'].includes(v.extension))
    return (
      <div style={{ background: 'var(--surface-3)', textAlign: 'center' }}>
        <img src={fileUrl(v.file_id)} alt={v.original_name} style={{ maxWidth: '100%', maxHeight: '72vh' }} />
      </div>
    );
  if (['txt', 'csv'].includes(v.extension)) return <TextPreview id={v.file_id} />;
  return (
    <Empty icon={<FileText size={26} />} title="No preview for this file type">
      Download the file to open it in its application.
    </Empty>
  );
}

function TextPreview({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['text', id], queryFn: async () => (await fetch(fileUrl(id), { headers: { Range: 'bytes=0-200000' } })).text() });
  return <pre style={{ margin: 0, padding: 14, maxHeight: '72vh', overflow: 'auto', fontFamily: 'var(--mono)', fontSize: 12.5 }}>{q.data ?? '…'}</pre>;
}

function NewVersionModal({ doc, onClose }: { doc: Detail['document']; onClose: () => void }) {
  const up = useUploads({ purpose: 'document', projectId: doc.project_id });
  const [file, setFile] = useState<File | null>(null);
  const [notes, setNotes] = useState('');
  const [requestApproval, setRequestApproval] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  return (
    <Modal
      title="Upload new version"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!file || busy}
            onClick={async () => {
              setBusy(true);
              const f = await up.start(file!);
              if (f) {
                try {
                  await post(`/api/documents/${doc.id}/versions`, { fileId: f.id, notes, requestApproval });
                  qc.invalidateQueries({ queryKey: ['document', doc.id] });
                  qc.invalidateQueries({ queryKey: ['documents'] });
                  onClose();
                } catch (e) {
                  setErr(errMsg(e));
                }
              }
              setBusy(false);
            }}
          >
            Upload version
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        {err && <div className="alert alert-danger">{err}</div>}
        <p className="small muted" style={{ margin: 0 }}>
          The previous version is kept in the history and can still be downloaded. A new version must be approved again.
        </p>
        {!file ? <DropZone accept={DOC_ACCEPT} onFiles={(f) => setFile(f[0])} /> : <div className="row"><FileText size={16} /> {file.name} <span className="muted small">{fmtBytes(file.size)}</span></div>}
        <UploadList items={up.items} />
        <Field label="What changed?">
          <textarea className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
        </Field>
        <label className="checkbox">
          <input type="checkbox" checked={requestApproval} onChange={(e) => setRequestApproval(e.target.checked)} /> Request approval
        </label>
      </div>
    </Modal>
  );
}

function EditDocModal({ doc, onClose }: { doc: Detail['document']; onClose: () => void }) {
  const [v, setV] = useState({ title: doc.title, description: doc.description ?? '', category: doc.category, visibility: doc.visibility, expiresOn: doc.expires_on ?? '' });
  const [err, setErr] = useState<string | null>(null);
  const qc = useQueryClient();
  return (
    <Modal
      title="Edit document details"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={async () => {
              try {
                await patch(`/api/documents/${doc.id}`, { ...v, expiresOn: v.expiresOn || null });
                qc.invalidateQueries({ queryKey: ['document', doc.id] });
                qc.invalidateQueries({ queryKey: ['documents'] });
                onClose();
              } catch (e) {
                setErr(errMsg(e));
              }
            }}
          >
            Save
          </button>
        </>
      }
    >
      <div className="form-grid">
        {err && <div className="alert alert-danger full">{err}</div>}
        <Field label="Title" full>
          <input className="input" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
        </Field>
        <Field label="Category">
          <select className="input" value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>
            {Object.entries(CATEGORY_LABELS).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Who can see it">
          <select className="input" value={v.visibility} onChange={(e) => setV({ ...v, visibility: e.target.value })}>
            {Object.entries(VISIBILITY_LABELS).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Expiration date">
          <input className="input" type="date" value={v.expiresOn} onChange={(e) => setV({ ...v, expiresOn: e.target.value })} />
        </Field>
        <Field label="Description" full>
          <textarea className="input" value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}

export function DocumentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const q = useQuery({ queryKey: ['document', id], queryFn: () => get<Detail>(`/api/documents/${id}`) });
  const [versionId, setVersionId] = useState<string | null>(null);
  const [newVersion, setNewVersion] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deciding, setDeciding] = useState<'approved' | 'rejected' | null>(null);
  const [comment, setComment] = useState('');
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  if (q.isLoading) return <Loading />;
  if (q.error) return <div className="page"><ErrorBox error={q.error} /></div>;
  const d = q.data!;
  const doc = d.document;
  const shown = d.versions.find((v) => v.id === versionId) ?? d.versions[0];
  const isCurrent = shown.id === doc.current_version_id;
  const refresh = () => (qc.invalidateQueries({ queryKey: ['document', id] }), qc.invalidateQueries({ queryKey: ['documents'] }), qc.invalidateQueries({ queryKey: ['dashboard'] }));

  return (
    <div className="page">
      <PageHeader
        crumbs={
          <>
            {doc.project_id ? <Link to={`/projects/${doc.project_id}/documents`}>{doc.project_name}</Link> : <Link to="/documents">Company library</Link>}
            {doc.folder_name && ` / ${doc.folder_name}`}
          </>
        }
        title={doc.title}
        sub={
          <span className="row row-wrap">
            <Badge tone={DOC_STATUS[doc.status]?.tone}>{DOC_STATUS[doc.status]?.label}</Badge>
            <span>{CATEGORY_LABELS[doc.category]}</span>
            <span>· {VISIBILITY_LABELS[doc.visibility]}</span>
            <ExpiryBadge date={doc.expires_on} />
          </span>
        }
        actions={
          <>
            <a className="btn" href={fileUrl(shown.file_id, true)}>
              <Download size={15} /> Download
            </a>
            {d.permissions.upload && (
              <button className="btn" onClick={() => setNewVersion(true)}>
                <Upload size={15} /> New version
              </button>
            )}
            {(d.permissions.manage || d.permissions.upload) && (
              <button className="btn" onClick={() => setEditing(true)}>
                Edit details
              </button>
            )}
            {d.permissions.upload && (doc.status === 'draft' || doc.status === 'rejected') && (
              <button
                className="btn"
                onClick={async () => {
                  try {
                    await post(`/api/documents/${doc.id}/request-approval`);
                    refresh();
                    toast('Approval requested');
                  } catch (e) {
                    toast(errMsg(e), true);
                  }
                }}
              >
                Request approval
              </button>
            )}
            {d.permissions.approve && doc.status === 'pending_approval' && (
              <>
                <button className="btn btn-primary" onClick={() => setDeciding('approved')}>
                  Approve
                </button>
                <button className="btn btn-danger" onClick={() => setDeciding('rejected')}>
                  Reject
                </button>
              </>
            )}
            {d.permissions.manage && (
              <button
                className="btn btn-danger"
                onClick={async () => {
                  if (!confirm('Delete this document? It will be removed from the library; files are retained for audit.')) return;
                  await del(`/api/documents/${doc.id}`);
                  refresh();
                  nav(doc.project_id ? `/projects/${doc.project_id}/documents` : '/documents');
                }}
              >
                Delete
              </button>
            )}
          </>
        }
      />
      {!isCurrent && (
        <div className="alert alert-warn" style={{ marginBottom: 12 }}>
          You are viewing version {shown.version_number}, which is not the current version.{' '}
          <button className="btn btn-sm" onClick={() => setVersionId(null)}>
            Show current
          </button>
        </div>
      )}
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) 340px' }}>
        <Panel flush title={`${shown.original_name} · v${shown.version_number}`}>
          {shown.scan_status === 'pending' && <div className="alert alert-info" style={{ margin: 12 }}>Malware scan in progress.</div>}
          <Preview v={shown} />
        </Panel>
        <div className="stack">
          <Panel title="Versions" flush>
            <ul className="list">
              {d.versions.map((v) => (
                <li key={v.id} className="link" onClick={() => setVersionId(v.id)} style={{ background: v.id === shown.id ? 'var(--brand-tint)' : undefined }}>
                  <History size={15} style={{ marginTop: 2 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div>
                      Version {v.version_number} {v.id === doc.current_version_id && <Badge tone="brand">Current</Badge>}
                    </div>
                    <div className="small muted">
                      {fmtDateTime(v.created_at)} · {v.uploaded_by_name}
                    </div>
                    {v.notes && <div className="small">{v.notes}</div>}
                  </div>
                  <a className="btn btn-sm btn-ghost btn-icon" href={fileUrl(v.file_id, true)} onClick={(e) => e.stopPropagation()} aria-label={`Download version ${v.version_number}`}>
                    <Download size={14} />
                  </a>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="Approvals" flush>
            {!d.approvals.length ? (
              <Empty title="No approval requests" />
            ) : (
              <ul className="list">
                {d.approvals.map((a) => (
                  <li key={a.id}>
                    <div style={{ flex: 1 }}>
                      <div className="row">
                        <Badge tone={a.status === 'approved' ? 'ok' : a.status === 'rejected' ? 'danger' : 'warn'}>{a.status === 'pending' ? 'Pending' : a.status === 'approved' ? 'Approved' : 'Rejected'}</Badge>
                        <span className="small">v{a.version_number}</span>
                      </div>
                      <div className="small muted">
                        Requested by {a.requested_by_name} · {timeAgo(a.requested_at)}
                      </div>
                      {a.decided_at && (
                        <div className="small muted">
                          {a.status === 'approved' ? 'Approved' : 'Rejected'} by {a.decided_by_name} · {fmtDateTime(a.decided_at)}
                        </div>
                      )}
                      {a.comment && <div className="small">“{a.comment}”</div>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="History" flush>
            <ul className="list">
              {d.history.map((h, i) => (
                <li key={i}>
                  <div>
                    <div className="small">{h.summary}</div>
                    <div className="small muted">{fmtDateTime(h.created_at)}</div>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
          {d.permissions.manage && (
            <Panel title="Access log" flush>
              {!d.accessLog.length ? (
                <Empty title="No downloads yet" />
              ) : (
                <ul className="list">
                  {d.accessLog.map((a, i) => (
                    <li key={i}>
                      <div className="small">
                        {a.user_name} · {a.action === 'download' ? 'downloaded' : a.action === 'view' ? 'viewed' : 'created a link'} · {fmtDateTime(a.created_at)}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          )}
        </div>
      </div>
      {newVersion && <NewVersionModal doc={doc} onClose={() => setNewVersion(false)} />}
      {editing && <EditDocModal doc={doc} onClose={() => setEditing(false)} />}
      {deciding && (
        <Modal
          title={deciding === 'approved' ? 'Approve document' : 'Reject document'}
          onClose={() => setDeciding(null)}
          footer={
            <>
              <button className="btn" onClick={() => setDeciding(null)}>
                Cancel
              </button>
              <button
                className={`btn ${deciding === 'approved' ? 'btn-primary' : 'btn-danger'}`}
                onClick={async () => {
                  try {
                    await post(`/api/documents/${doc.id}/decision`, { decision: deciding, comment: comment || null });
                    setDeciding(null);
                    setComment('');
                    refresh();
                    toast(deciding === 'approved' ? 'Document approved' : 'Document rejected');
                  } catch (e) {
                    toast(errMsg(e), true);
                  }
                }}
              >
                {deciding === 'approved' ? 'Approve' : 'Reject'}
              </button>
            </>
          }
        >
          <Field label={deciding === 'rejected' ? 'Reason (required)' : 'Comment (optional)'}>
            <textarea className="input" value={comment} onChange={(e) => setComment(e.target.value)} />
          </Field>
        </Modal>
      )}
    </div>
  );
}

export default function DocumentsPage() {
  return (
    <Routes>
      <Route path=":id" element={<DocumentDetailPage />} />
      <Route
        path="*"
        element={
          <div className="page">
            <PageHeader title="Documents" sub="Company library and documents across your projects" />
            <nav className="tabs">
              <NavLink end to="/documents" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
                Company library
              </NavLink>
              <NavLink to="/documents/view/search" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
                Search all
              </NavLink>
              <NavLink to="/documents/view/approval" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
                Awaiting approval
              </NavLink>
              <NavLink to="/documents/view/expiring" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
                Expiring
              </NavLink>
            </nav>
            <Routes>
              <Route index element={<DocumentLibrary projectId={null} />} />
              <Route path="view/search" element={<CrossList mode="search" />} />
              <Route path="view/approval" element={<CrossList mode="approval" />} />
              <Route path="view/expiring" element={<CrossList mode="expiring" />} />
            </Routes>
          </div>
        }
      />
    </Routes>
  );
}
