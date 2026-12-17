import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Box, Camera, MessageSquare, Plane, TriangleAlert, Upload } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { get, patch, post } from '../../lib/api';
import { fmtBytes, fmtDate, todayStr } from '../../lib/format';
import { uploadFile } from '../../lib/upload';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, Panel, errMsg, useToast } from '../../components/ui';
import { DropZone } from '../../components/Upload';
import type { ProjectDetail } from '../projects/ProjectPage';

const DroneViewer = lazy(() => import('./DroneViewer'));

export interface DatasetSummary {
  id: string;
  name: string;
  captured_on: string | null;
  aircraft: string | null;
  description: string | null;
  status: 'draft' | 'awaiting_processing' | 'processing' | 'ready' | 'failed';
  published: number;
  published_at: string | null;
  thumb_file_id: string | null;
  pilot_name: string | null;
  created_by_name: string | null;
  kinds: string | null;
  raw_images: number;
  total_bytes: number;
  annotation_count: number;
  open_issues: number;
}
export interface DronePerms {
  upload: boolean;
  publish: boolean;
  annotate: boolean;
  measure: boolean;
}

export const KIND_LABELS: Record<string, string> = {
  model: '3D model',
  orthophoto: 'Orthophoto',
  pointcloud: 'Point cloud',
  elevation: 'Elevation model',
  raw_image: 'Raw photo',
  report: 'Processing report',
  other: 'Other',
};
export const STATUS_LABELS: Record<string, string> = {
  draft: 'No files yet',
  awaiting_processing: 'Awaiting processing',
  processing: 'Processing',
  ready: 'Ready',
  failed: 'Processing failed',
};

export const ACCEPT = '.glb,.gltf,.bin,.obj,.mtl,.ply,.las,.laz,.tif,.tiff,.png,.jpg,.jpeg,.csv,.txt,.json,.zip,.b3dm,.pnts';

export function guessKind(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (['glb', 'gltf', 'obj', 'b3dm'].includes(ext)) return 'model';
  if (['ply', 'las', 'laz', 'pnts'].includes(ext)) return 'pointcloud';
  if (['tif', 'tiff'].includes(ext)) return /dsm|dtm|dem|elev/i.test(name) ? 'elevation' : 'orthophoto';
  if (ext === 'png') return /ortho|map/i.test(name) ? 'orthophoto' : 'other';
  if (ext === 'jpg' || ext === 'jpeg') return /ortho/i.test(name) ? 'orthophoto' : 'raw_image';
  if (['csv', 'txt'].includes(ext) || /report/i.test(name)) return 'report';
  return 'other';
}

export function useDatasets(projectId: string) {
  return useQuery({ queryKey: ['drone', projectId], queryFn: () => get<{ items: DatasetSummary[]; permissions: DronePerms }>(`/api/drone/projects/${projectId}`) });
}

export default function DroneTab({ data }: { data: ProjectDetail }) {
  const projectId = data.project.id;
  return (
    <Routes>
      <Route index element={<DatasetList projectId={projectId} />} />
      <Route
        path=":datasetId"
        element={
          <Suspense fallback={<Loading />}>
            <ViewerRoute data={data} />
          </Suspense>
        }
      />
    </Routes>
  );
}

function ViewerRoute({ data }: { data: ProjectDetail }) {
  const { datasetId } = useParams<{ datasetId: string }>();
  return <DroneViewer key={datasetId} projectId={data.project.id} datasetId={datasetId!} members={data.members} />;
}

function StatusBadge({ d }: { d: Pick<DatasetSummary, 'status' | 'published'> }) {
  return (
    <>
      {d.status !== 'ready' && <Badge tone={d.status === 'failed' ? 'danger' : 'warn'}>{STATUS_LABELS[d.status]}</Badge>}
      {!d.published && <Badge tone="info">Not published</Badge>}
    </>
  );
}

function DatasetList({ projectId }: { projectId: string }) {
  const q = useDatasets(projectId);
  const [creating, setCreating] = useState(false);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const { items, permissions } = q.data!;
  return (
    <div className="stack">
      <div className="toolbar">
        <div className="muted small">Drone flights, 3D site models, orthophotos and point clouds. Processing happens outside DGC One; upload the processed outputs here.</div>
        <div style={{ flex: 1 }} />
        {permissions.upload && (
          <button className="btn btn-primary" onClick={() => setCreating(true)}>
            <Upload size={15} /> New drone dataset
          </button>
        )}
      </div>
      {!items.length ? (
        <Panel>
          <Empty icon={<Plane size={26} />} title="No drone datasets yet">
            {permissions.upload ? 'Create a dataset for a flight and upload its processed model, orthophoto or point cloud.' : 'Drone maps will appear here once they are published.'}
          </Empty>
        </Panel>
      ) : (
        <div className="sheet-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
          {items.map((d) => (
            <Link key={d.id} to={`/projects/${projectId}/drone/${d.id}`} className="sheet-card">
              <div className="sheet-thumb" style={{ aspectRatio: '4 / 3' }}>
                {d.thumb_file_id ? <img src={`/api/files/${d.thumb_file_id}/content`} alt="" loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <Box size={34} style={{ opacity: 0.35 }} />}
              </div>
              <div style={{ padding: '8px 10px' }}>
                <div style={{ fontWeight: 600 }} className="truncate">
                  {d.name}
                </div>
                <div className="small muted">
                  {fmtDate(d.captured_on)}
                  {d.pilot_name ? ` · ${d.pilot_name}` : ''}
                </div>
                <div className="row small" style={{ gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                  <StatusBadge d={d} />
                  {(d.kinds ?? '')
                    .split(',')
                    .filter((k) => k && k !== 'other' && k !== 'report')
                    .map((k) => (
                      <span key={k} className="muted">
                        {KIND_LABELS[k]}
                      </span>
                    ))}
                </div>
                <div className="row small muted" style={{ gap: 10, marginTop: 4 }}>
                  <span title="Annotations">
                    <MessageSquare size={12} /> {d.annotation_count}
                  </span>
                  {d.open_issues > 0 && (
                    <span title="Open issues" style={{ color: 'var(--danger)' }}>
                      <TriangleAlert size={12} /> {d.open_issues}
                    </span>
                  )}
                  {d.raw_images > 0 && (
                    <span title="Raw photos">
                      <Camera size={12} /> {d.raw_images}
                    </span>
                  )}
                  <span>{fmtBytes(d.total_bytes)}</span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
      {creating && <NewDatasetModal projectId={projectId} onClose={() => setCreating(false)} />}
    </div>
  );
}

interface PendingFile {
  file: File;
  kind: string;
  up: 'y' | 'z';
  progress: number;
  state: 'queued' | 'uploading' | 'done' | 'error';
  error?: string;
}

/** Creates a dataset and uploads files into it (resumable multipart for large files). */
export function NewDatasetModal({ projectId, datasetId, onClose }: { projectId: string; datasetId?: string; onClose: () => void }) {
  const [v, setV] = useState({ name: '', capturedOn: todayStr(), aircraft: '', description: '' });
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const nav = useNavigate();
  const set = (i: number, p: Partial<PendingFile>) => setFiles((l) => l.map((f, j) => (j === i ? { ...f, ...p } : f)));

  const add = (list: File[]) =>
    setFiles((l) => [
      ...l,
      ...list.map((file) => {
        const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
        return { file, kind: guessKind(file.name), up: (ext === 'obj' || ext === 'ply' ? 'z' : 'y') as 'y' | 'z', progress: 0, state: 'queued' as const };
      }),
    ]);

  async function submit() {
    setBusy(true);
    try {
      const id = datasetId ?? (await post<{ id: string }>(`/api/drone/projects/${projectId}`, { name: v.name, capturedOn: v.capturedOn || null, aircraft: v.aircraft || null, description: v.description || null })).id;
      const done: { fileId: string; kind: string; metadata?: Record<string, unknown> }[] = [];
      // Upload with limited parallelism: big models use multipart; raw photo sets can be hundreds of files.
      let next = 0;
      const worker = async () => {
        while (next < files.length) {
          const i = next++;
          const f = files[i];
          if (f.state === 'done') continue;
          set(i, { state: 'uploading' });
          try {
            const r = await uploadFile(f.file, { purpose: 'drone', projectId, onProgress: (p) => set(i, { progress: p }) });
            set(i, { state: 'done', progress: 1 });
            done.push({ fileId: r.id, kind: f.kind, metadata: f.kind === 'model' || f.kind === 'pointcloud' ? { up: f.up } : undefined });
          } catch (e) {
            set(i, { state: 'error', error: errMsg(e) });
          }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      for (let i = 0; i < done.length; i += 500) await post(`/api/drone/datasets/${id}/assets`, { items: done.slice(i, i + 500) });
      // Thumbnail from an orthophoto image, if one was uploaded.
      const ortho = files.find((f) => f.kind === 'orthophoto' && /\.(png|jpe?g)$/i.test(f.file.name));
      if (ortho) {
        const thumb = await makeThumb(ortho.file).catch(() => null);
        if (thumb) {
          const t = await uploadFile(new File([thumb], 'thumbnail.jpg', { type: 'image/jpeg' }), { purpose: 'drone', projectId });
          await patch(`/api/drone/datasets/${id}`, { thumbFileId: t.id });
        }
      }
      qc.invalidateQueries({ queryKey: ['drone', projectId] });
      qc.invalidateQueries({ queryKey: ['drone-dataset', id] });
      const failed = files.length - done.length;
      if (failed) toast(`${failed} file(s) failed to upload. You can add them again from the dataset.`, true);
      else toast(datasetId ? 'Files added.' : 'Dataset created.');
      onClose();
      if (!datasetId) nav(`/projects/${projectId}/drone/${id}`);
    } catch (e) {
      toast(errMsg(e), true);
    }
    setBusy(false);
  }

  const total = files.reduce((s, f) => s + f.file.size, 0);
  const rawOnly = files.length > 0 && files.every((f) => f.kind === 'raw_image' || f.kind === 'report' || f.kind === 'other');
  return (
    <Modal
      title={datasetId ? 'Add files to dataset' : 'New drone dataset'}
      onClose={busy ? () => {} : onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || (!datasetId && !v.name.trim()) || (!!datasetId && !files.length)}>
            {busy ? 'Uploading…' : datasetId ? 'Upload' : files.length ? 'Create and upload' : 'Create dataset'}
          </button>
        </>
      }
    >
      <div className="stack">
        {!datasetId && (
          <div className="form-grid">
            <Field label="Name" full>
              <input className="input" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="e.g. Week 12 progress flight" maxLength={200} autoFocus />
            </Field>
            <Field label="Flight date">
              <input className="input" type="date" value={v.capturedOn} onChange={(e) => setV({ ...v, capturedOn: e.target.value })} />
            </Field>
            <Field label="Aircraft / sensor">
              <input className="input" value={v.aircraft} onChange={(e) => setV({ ...v, aircraft: e.target.value })} maxLength={120} />
            </Field>
            <Field label="Notes" full>
              <textarea className="input" rows={2} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} maxLength={4000} />
            </Field>
          </div>
        )}
        <DropZone multiple accept={ACCEPT} onFiles={add}>
          Drop processed outputs (GLB/OBJ/PLY model, orthophoto, point cloud, report) or raw flight photos
        </DropZone>
        <div className="small muted">
          Browser viewing supports GLB/glTF (including Draco), OBJ and PLY models, PLY point clouds and PNG/JPEG orthophotos. GeoTIFF, LAS/LAZ and 3D Tiles are stored securely and can be downloaded but are not displayed in the browser.
        </div>
        {rawOnly && (
          <div className="alert alert-info">
            Only raw photos selected. DGC One does not run photogrammetry. The dataset will be marked <strong>Awaiting processing</strong>: process the photos in your mapping software (for example WebODM, Pix4D, DroneDeploy or Metashape) and add the resulting model and orthophoto here.
          </div>
        )}
        {files.length > 0 && (
          <div className="table-wrap" style={{ maxHeight: 280, overflowY: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>File</th>
                  <th style={{ width: 160 }}>Type</th>
                  <th style={{ width: 90 }}>Up axis</th>
                  <th style={{ width: 120 }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {files.map((f, i) => (
                  <tr key={i}>
                    <td className="truncate" style={{ maxWidth: 260 }}>
                      {f.file.name} <span className="muted small">{fmtBytes(f.file.size)}</span>
                    </td>
                    <td>
                      <select className="input input-sm" value={f.kind} disabled={busy} onChange={(e) => set(i, { kind: e.target.value })}>
                        {Object.entries(KIND_LABELS).map(([k, l]) => (
                          <option key={k} value={k}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {f.kind === 'model' || f.kind === 'pointcloud' ? (
                        <select className="input input-sm" value={f.up} disabled={busy} onChange={(e) => set(i, { up: e.target.value as 'y' | 'z' })} title="glTF is Y-up; many OBJ/PLY exports are Z-up">
                          <option value="y">Y up</option>
                          <option value="z">Z up</option>
                        </select>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="small">
                      {f.state === 'queued' ? (
                        <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setFiles((l) => l.filter((_, j) => j !== i))}>
                          Remove
                        </button>
                      ) : f.state === 'uploading' ? (
                        `${Math.round(f.progress * 100)}%`
                      ) : f.state === 'done' ? (
                        'Uploaded'
                      ) : (
                        <span style={{ color: 'var(--danger)' }}>{f.error}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {files.length > 0 && (
          <div className="small muted">
            {files.length} file(s), {fmtBytes(total)}. Large files upload in resumable parts; keep this window open until finished.
          </div>
        )}
      </div>
    </Modal>
  );
}

async function makeThumb(file: File): Promise<Blob | null> {
  if (file.size > 80 * 1024 * 1024) return null; // too large to decode in the browser comfortably
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, 480 / bmp.width);
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s);
  c.height = Math.round(bmp.height * s);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
}
