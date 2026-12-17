import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, FileText, Folder, FolderPlus, Upload } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { del, get, post } from '../../lib/api';
import { fmtBytes, fmtDate, todayStr } from '../../lib/format';
import { Badge, Empty, Field, Loading, Modal, Panel, errMsg, useToast } from '../../components/ui';
import { DropZone, UploadList, useUploads } from '../../components/Upload';

export const CATEGORY_LABELS: Record<string, string> = {
  contract: 'Contract',
  permit: 'Permit',
  blueprint: 'Blueprint',
  insurance: 'Insurance',
  safety: 'Safety',
  specification: 'Specification',
  invoice: 'Invoice',
  purchase_order: 'Purchase order',
  employee: 'Employee document',
  equipment: 'Equipment document',
  submittal: 'Submittal',
  rfi: 'RFI',
  change_order: 'Change order',
  meeting_notes: 'Meeting notes',
  correspondence: 'Correspondence',
  general: 'General',
};
export const VISIBILITY_LABELS: Record<string, string> = {
  project: 'Everyone with access',
  managers: 'Managers only',
  accounting: 'Accounting & finance',
  hr: 'HR / restricted',
};
export const DOC_STATUS: Record<string, { label: string; tone?: 'ok' | 'warn' | 'danger' | 'info' }> = {
  draft: { label: 'Draft' },
  pending_approval: { label: 'Pending approval', tone: 'warn' },
  approved: { label: 'Approved', tone: 'ok' },
  rejected: { label: 'Rejected', tone: 'danger' },
};

export const DOC_ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.rtf,.jpg,.jpeg,.png,.tif,.tiff,.dwg,.dxf,.zip,.msg,.eml';

interface DocItem {
  id: string;
  project_id: string | null;
  project_name: string | null;
  title: string;
  category: string;
  visibility: string;
  status: string;
  expires_on: string | null;
  updated_at: string;
  version_number: number | null;
  uploaded_by_name: string | null;
  original_name: string | null;
  extension: string | null;
  size_bytes: number | null;
  file_id: string | null;
}
interface ListResponse {
  items: DocItem[];
  total: number;
  folders: { id: string; name: string; doc_count: number }[];
  breadcrumbs: { id: string; name: string }[];
  permissions: { upload: boolean; manage: boolean; approve: boolean; visibilities: string[] };
}

export function ExpiryBadge({ date }: { date: string | null }) {
  if (!date) return null;
  const today = todayStr();
  const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  if (date < today) return <Badge tone="danger">Expired {fmtDate(date)}</Badge>;
  if (date <= soon) return <Badge tone="warn">Expires {fmtDate(date)}</Badge>;
  return <span className="small muted">Expires {fmtDate(date)}</span>;
}

function UploadDocModal({
  projectId,
  folderId,
  visibilities,
  initialFiles,
  onClose,
}: {
  projectId: string | null;
  folderId: string | null;
  visibilities: string[];
  initialFiles?: File[];
  onClose: () => void;
}) {
  const up = useUploads({ purpose: 'document', projectId });
  const [files, setFiles] = useState<File[]>(initialFiles ?? []);
  const [title, setTitle] = useState(initialFiles?.length === 1 ? initialFiles[0].name.replace(/\.[^.]+$/, '') : '');
  const [category, setCategory] = useState('general');
  const [visibility, setVisibility] = useState('project');
  const [expiresOn, setExpiresOn] = useState('');
  const [requestApproval, setRequestApproval] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const qc = useQueryClient();
  const toast = useToast();

  async function submit() {
    setErr(null);
    setBusy(true);
    let ok = 0;
    for (const f of files) {
      const uploaded = await up.start(f);
      if (!uploaded) continue;
      try {
        await post('/api/documents', {
          projectId,
          folderId,
          title: files.length === 1 ? title || f.name : f.name.replace(/\.[^.]+$/, ''),
          category,
          visibility,
          expiresOn: expiresOn || null,
          fileId: uploaded.id,
          requestApproval,
        });
        ok++;
      } catch (e) {
        setErr(errMsg(e));
      }
    }
    setBusy(false);
    qc.invalidateQueries({ queryKey: ['documents'] });
    if (ok === files.length) {
      toast(ok === 1 ? 'Document uploaded' : `${ok} documents uploaded`);
      onClose();
    }
  }

  return (
    <Modal
      title="Upload documents"
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || !files.length}>
            {busy ? 'Uploading…' : `Upload ${files.length || ''}`}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        {err && <div className="alert alert-danger">{err}</div>}
        <DropZone accept={DOC_ACCEPT} multiple onFiles={(f) => (setFiles([...files, ...f]), files.length + f.length === 1 && !title && setTitle(f[0].name.replace(/\.[^.]+$/, '')))} />
        {files.length > 0 && !up.items.length && (
          <ul className="list" style={{ border: '1px solid var(--border)' }}>
            {files.map((f, i) => (
              <li key={i}>
                <FileText size={16} />
                <div style={{ flex: 1 }} className="truncate">
                  {f.name}
                </div>
                <span className="small muted">{fmtBytes(f.size)}</span>
                <button className="btn btn-sm btn-ghost" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <UploadList items={up.items} />
        <div className="form-grid">
          {files.length <= 1 && (
            <Field label="Title" full>
              <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} />
            </Field>
          )}
          <Field label="Category">
            <select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>
              {Object.entries(CATEGORY_LABELS).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Who can see it">
            <select className="input" value={visibility} onChange={(e) => setVisibility(e.target.value)}>
              {visibilities.map((v) => (
                <option key={v} value={v}>
                  {VISIBILITY_LABELS[v]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Expiration date" hint="Permits, insurance certificates, licenses… Reminders are sent 30 and 7 days before.">
            <input className="input" type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
          </Field>
          <div style={{ alignSelf: 'end' }}>
            <label className="checkbox">
              <input type="checkbox" checked={requestApproval} onChange={(e) => setRequestApproval(e.target.checked)} /> Request approval
            </label>
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function DocumentLibrary({ projectId }: { projectId: string | null }) {
  const [params, setParams] = useSearchParams();
  const folderId = params.get('folder');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [expiring, setExpiring] = useState(false);
  const [uploading, setUploading] = useState<File[] | null>(null);
  const [newFolder, setNewFolder] = useState(false);
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();

  const query = useQuery({
    queryKey: ['documents', projectId, folderId, search, category, expiring],
    queryFn: () => {
      const s = new URLSearchParams();
      if (projectId) s.set('projectId', projectId);
      if (folderId) s.set('folderId', folderId);
      if (search) s.set('q', search);
      if (category) s.set('category', category);
      if (expiring) s.set('expiring', '1');
      return get<ListResponse>(`/api/documents?${s}`);
    },
  });
  const setFolder = (id: string | null) => {
    const n = new URLSearchParams(params);
    if (id) n.set('folder', id);
    else n.delete('folder');
    setParams(n);
  };
  const d = query.data;
  const perms = d?.permissions;

  return (
    <Panel
      flush
      title={
        <span className="row" style={{ gap: 4, display: 'inline-flex', flexWrap: 'wrap' }}>
          <button className="btn btn-ghost btn-sm" onClick={() => setFolder(null)} style={{ fontWeight: 600 }}>
            {projectId ? 'Project documents' : 'Company library'}
          </button>
          {d?.breadcrumbs.map((b) => (
            <span key={b.id} className="row" style={{ gap: 4, display: 'inline-flex' }}>
              <ChevronRight size={14} className="muted" />
              <button className="btn btn-ghost btn-sm" onClick={() => setFolder(b.id)}>
                {b.name}
              </button>
            </span>
          ))}
        </span>
      }
      actions={
        <div className="row">
          {(perms?.upload || perms?.manage) && (
            <button className="btn btn-sm" onClick={() => setNewFolder(true)}>
              <FolderPlus size={14} /> New folder
            </button>
          )}
          {perms?.upload && (
            <button className="btn btn-sm btn-primary" onClick={() => setUploading([])}>
              <Upload size={14} /> Upload
            </button>
          )}
        </div>
      }
    >
      <div className="row row-wrap" style={{ padding: 12, borderBottom: '1px solid var(--border)' }}>
        <form onSubmit={(e) => (e.preventDefault(), setSearch(q.trim()))} style={{ flex: 1, minWidth: 200, maxWidth: 360 }}>
          <input className="input" placeholder="Search titles and file names" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search documents" />
        </form>
        <select className="input" style={{ width: 190 }} value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {Object.entries(CATEGORY_LABELS).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <label className="checkbox small">
          <input type="checkbox" checked={expiring} onChange={(e) => setExpiring(e.target.checked)} /> Expiring within 60 days
        </label>
      </div>
      {query.isLoading && <Loading />}
      {query.error && <div className="alert alert-danger" style={{ margin: 12 }}>{errMsg(query.error)}</div>}
      {d && (
        <div
          onDragOver={(e) => perms?.upload && e.preventDefault()}
          onDrop={(e) => {
            if (!perms?.upload) return;
            e.preventDefault();
            const files = Array.from(e.dataTransfer.files);
            if (files.length) setUploading(files);
          }}
        >
          {!d.items.length && !d.folders.length ? (
            <Empty icon={<FileText size={24} />} title={search || category || expiring ? 'No documents match' : 'This folder is empty'}>
              {perms?.upload && 'Drag files here or use Upload.'}
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th className="hide-sm">Category</th>
                    <th>Status</th>
                    <th className="hide-sm">Version</th>
                    <th className="hide-sm">Updated</th>
                    <th className="hide-sm">Size</th>
                    {perms?.manage && <th />}
                  </tr>
                </thead>
                <tbody>
                  {d.folders.map((f) => (
                    <tr key={f.id} className="clickable" onClick={() => setFolder(f.id)}>
                      <td>
                        <div className="row">
                          <Folder size={16} color="var(--brand-text)" />
                          <span style={{ fontWeight: 500 }}>{f.name}</span>
                        </div>
                      </td>
                      <td className="hide-sm muted small">Folder</td>
                      <td className="small muted">{f.doc_count} items</td>
                      <td className="hide-sm" />
                      <td className="hide-sm" />
                      <td className="hide-sm" />
                      {perms?.manage && (
                        <td className="right">
                          <button
                            className="btn btn-sm btn-ghost"
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (!confirm(`Delete empty folder "${f.name}"?`)) return;
                              try {
                                await del(`/api/documents/folders/${f.id}`);
                                qc.invalidateQueries({ queryKey: ['documents'] });
                              } catch (er) {
                                toast(errMsg(er), true);
                              }
                            }}
                          >
                            Delete
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                  {d.items.map((doc) => (
                    <tr key={doc.id} className="clickable" onClick={() => nav(`/documents/${doc.id}`)}>
                      <td>
                        <div className="row">
                          <FileText size={16} className="muted" />
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 500 }} className="truncate">
                              {doc.title}
                            </div>
                            <div className="small muted truncate">
                              {doc.original_name} {doc.visibility !== 'project' && `· ${VISIBILITY_LABELS[doc.visibility]}`}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="hide-sm">{CATEGORY_LABELS[doc.category] ?? doc.category}</td>
                      <td>
                        <div className="row row-wrap" style={{ gap: 4 }}>
                          <Badge tone={DOC_STATUS[doc.status]?.tone}>{DOC_STATUS[doc.status]?.label ?? doc.status}</Badge>
                          <ExpiryBadge date={doc.expires_on} />
                        </div>
                      </td>
                      <td className="hide-sm">v{doc.version_number}</td>
                      <td className="hide-sm small nowrap">
                        {fmtDate(doc.updated_at)}
                        <div className="muted">{doc.uploaded_by_name}</div>
                      </td>
                      <td className="hide-sm small nowrap">{doc.size_bytes ? fmtBytes(doc.size_bytes) : '—'}</td>
                      {perms?.manage && <td />}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {uploading && perms && (
        <UploadDocModal projectId={projectId} folderId={folderId} visibilities={perms.visibilities} initialFiles={uploading} onClose={() => setUploading(null)} />
      )}
      {newFolder && <NewFolderModal projectId={projectId} parentId={folderId} onClose={() => setNewFolder(false)} />}
    </Panel>
  );
}

function NewFolderModal({ projectId, parentId, onClose }: { projectId: string | null; parentId: string | null; onClose: () => void }) {
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const qc = useQueryClient();
  return (
    <Modal
      title="New folder"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" form="folder-form" disabled={!name.trim()}>
            Create
          </button>
        </>
      }
    >
      <form
        id="folder-form"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await post('/api/documents/folders', { name, projectId, parentId });
            qc.invalidateQueries({ queryKey: ['documents'] });
            onClose();
          } catch (er) {
            setErr(errMsg(er));
          }
        }}
      >
        {err && <div className="alert alert-danger">{err}</div>}
        <Field label="Folder name">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </Field>
      </form>
    </Modal>
  );
}
