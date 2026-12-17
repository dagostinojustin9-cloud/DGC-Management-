import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Layers, Plus, Scale } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { del, get, patch, post } from '../../lib/api';
import { CLIENT_ID } from '../../lib/collab';
import { fmtDate } from '../../lib/format';
import { Field, Modal, errMsg, useToast } from '../../components/ui';
import { loadPdf, renderRegion } from '../drawings/pdf';
import {
  applySimilarity,
  boundsRect,
  compareSurfaces,
  drapeMesh,
  heatmapTexture,
  heightGrid,
  inkMaterial,
  intersect,
  polygonVolume,
  rectOf,
  type BaseMode,
  type CompareResult,
  type HeightGrid,
  type Similarity,
  type VolumeResult,
} from './analysis';
import type { DatasetSummary } from './DroneTab';
import { disposeTree, type SceneAsset, type SiteScene, type Vec3 } from './scene';
import { fmtArea, fmtElev, fmtLen, fmtVol, type Units } from './units';
import type { Annotation } from './DroneViewer';

// ================================================================== measurement modal

export type MeasureType = 'distance' | 'polyline' | 'area' | 'volume' | 'elevation';
export const MEASURE_TYPES: MeasureType[] = ['distance', 'polyline', 'area', 'volume', 'elevation'];

/** Same maths as the server, for the preview before saving. */
export function previewResult(type: MeasureType, pts: Vec3[]): Record<string, number> {
  const hyp = (a: Vec3, b: Vec3) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const hor = (a: Vec3, b: Vec3) => Math.hypot(b[0] - a[0], b[2] - a[2]);
  if (type === 'elevation') return { elevation: pts[0][1] };
  if (type === 'distance' || type === 'polyline') {
    let l = 0, h = 0;
    for (let i = 1; i < pts.length; i++) (l += hyp(pts[i - 1], pts[i])), (h += hor(pts[i - 1], pts[i]));
    return { length: l, horizontal: h, rise: pts[pts.length - 1][1] - pts[0][1] };
  }
  let a = 0, per = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[2] - q[0] * p[2];
    per += hor(p, q);
  }
  return { area: Math.abs(a) / 2, perimeter: per };
}

export function MeasureSummary({ type, r, units }: { type: string; r: Record<string, number | string | null> | null; units: Units }) {
  if (!r) return null;
  const num = (k: string) => (typeof r[k] === 'number' ? (r[k] as number) : NaN);
  const rows: [string, string][] = [];
  if (type === 'distance' || type === 'polyline') {
    rows.push(['Length (3D)', fmtLen(num('length'), units)], ['Horizontal', fmtLen(num('horizontal'), units)], ['Elevation change', fmtLen(num('rise'), units)]);
    if (type === 'distance' && num('horizontal') > 0) rows.push(['Slope', `${((num('rise') / num('horizontal')) * 100).toFixed(1)} %`]);
  }
  if (type === 'area' || type === 'volume') rows.push(['Plan area', fmtArea(num('area'), units)], ['Perimeter', fmtLen(num('perimeter'), units)]);
  if (type === 'elevation') rows.push(['Elevation', fmtElev(num('elevation'), units)]);
  if (type === 'volume') {
    if (r.baseMode === 'survey') rows.push(['Cut (lower than compared survey)', fmtVol(num('cut'), units)], ['Fill (higher than compared survey)', fmtVol(num('fill'), units)]);
    else rows.push(['Above base (fill / stockpile)', fmtVol(num('fill'), units)], ['Below base (cut)', fmtVol(num('cut'), units)], ['Base elevation', `${fmtElev(num('baseElevation'), units)} (${r.baseMode})`]);
    rows.push(['Net', fmtVol(num('fill') - num('cut'), units)]);
  }
  return (
    <table className="table" style={{ fontSize: 13 }}>
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <td className="muted">{k}</td>
            <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{v}</td>
          </tr>
        ))}
        {type === 'volume' && (
          <tr>
            <td colSpan={2} className="small muted">
              Computed in the browser from the 3D surface{typeof r.cellSize === 'number' ? ` on a ${fmtLen(r.cellSize, units)} grid` : ''}. Accuracy depends on the model; verify quantities before paying or billing on them.
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

export function MeasureModal({
  type,
  points,
  scene,
  units,
  onClose,
  onSave,
}: {
  type: MeasureType;
  points: Vec3[];
  scene: SiteScene | null;
  units: Units;
  onClose: () => void;
  onSave: (v: { title: string; text: string; visibility: 'private' | 'shared'; color: string; volume?: VolumeResult }) => Promise<void>;
}) {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [visibility, setVisibility] = useState<'private' | 'shared'>('shared');
  const [mode, setMode] = useState<BaseMode>('average');
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);

  const color = type === 'volume' ? '#d4a017' : type === 'area' ? '#1f7a3a' : '#1f5fbf';
  const toM = (v: string) => (units === 'ft' ? parseFloat(v) * 0.3048 : parseFloat(v));
  const { volume, err } = useMemo((): { volume?: VolumeResult; err?: string } => {
    if (type !== 'volume' || !scene) return {};
    try {
      return { volume: polygonVolume(scene, points, mode, mode === 'custom' ? toM(custom) : undefined) };
    } catch (e) {
      return { err: errMsg(e) };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, scene, points, mode, custom, units]);
  const base = previewResult(type, points);
  const r: Record<string, number | string> = { ...base, ...(volume ? { cut: volume.cut, fill: volume.fill, baseElevation: volume.baseElevation, baseMode: volume.baseMode, cellSize: volume.cellSize } : {}) };
  return (
    <Modal
      title={`Save ${type === 'elevation' ? 'spot elevation' : type} measurement`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Discard
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || (type === 'volume' && !volume)}
            onClick={async () => {
              setBusy(true);
              await onSave({ title, text, visibility, color, volume });
              setBusy(false);
            }}
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <div className="stack">
        <MeasureSummary type={type} r={r} units={units} />
        {type === 'volume' && (
          <div className="form-grid">
            <Field label="Base plane">
              <select className="input" value={mode} onChange={(e) => setMode(e.target.value as BaseMode)}>
                <option value="average">Average of boundary points</option>
                <option value="lowest">Lowest boundary point</option>
                <option value="custom">Custom elevation</option>
              </select>
            </Field>
            {mode === 'custom' && (
              <Field label={`Base elevation (${units})`}>
                <input className="input" type="number" step="0.01" value={custom} onChange={(e) => setCustom(e.target.value)} />
              </Field>
            )}
            {volume && volume.coverage < 0.98 && <div className="small full" style={{ color: 'var(--warn-text, #8a5a00)' }}>Only {(volume.coverage * 100).toFixed(0)} % of the area has surface data; the volume may be understated.</div>}
          </div>
        )}
        {err && <div className="alert alert-danger">{err}</div>}
        <div className="form-grid">
          <Field label="Name" full>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={type === 'volume' ? 'e.g. Spoil stockpile A' : 'Optional'} autoFocus />
          </Field>
          <Field label="Notes" full>
            <textarea className="input" rows={2} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} />
          </Field>
          <Field label="Visible to">
            <select className="input" value={visibility} onChange={(e) => setVisibility(e.target.value as 'private' | 'shared')}>
              <option value="shared">Project team</option>
              <option value="private">Only me</option>
            </select>
          </Field>
        </div>
      </div>
    </Modal>
  );
}

// ================================================================== survey comparison

export function ComparePanel({
  scene,
  ready,
  datasetId,
  datasets,
  areas,
  units,
  canSave,
  onSaved,
}: {
  scene: SiteScene | null;
  ready: boolean;
  datasetId: string;
  datasets: DatasetSummary[];
  areas: Annotation[];
  units: Units;
  canSave: boolean;
  onSaved: (a: Annotation) => void;
}) {
  const toast = useToast();
  const others = datasets.filter((d) => d.id !== datasetId && d.status === 'ready' && (d.kinds ?? '').match(/model|pointcloud/));
  const [otherId, setOtherId] = useState(others[0]?.id ?? '');
  const [region, setRegion] = useState('');
  const [cell, setCell] = useState('auto');
  const [threshold, setThreshold] = useState('0.05');
  const [busy, setBusy] = useState<string | null>(null);
  const [res, setRes] = useState<CompareResult | null>(null);
  const heat = useRef<THREE.Object3D | null>(null);

  const clear = () => {
    if (heat.current && scene) {
      scene.overlays.remove(heat.current);
      disposeTree(heat.current);
      scene.invalidate();
    }
    heat.current = null;
    setRes(null);
  };
  useEffect(() => () => clear(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const other = others.find((d) => d.id === otherId);
  const otherIsNewer = other && (other.captured_on ?? '') > (datasets.find((d) => d.id === datasetId)?.captured_on ?? '');

  async function run() {
    if (!scene || !otherId) return;
    clear();
    setBusy('Loading the other survey…');
    try {
      const detail = await get<{ assets: SceneAsset[] }>(`/api/drone/datasets/${otherId}`);
      const g = await scene.loadCompare(detail.assets, (l, t) => setBusy(`Loading the other survey… ${Math.round((l / t) * 100)}%`));
      setBusy('Comparing surfaces…');
      await new Promise((r) => setTimeout(r, 30));
      const poly = areas.find((a) => a.id === region)?.geometry.points;
      const a = boundsRect(scene.bounds, scene.root);
      const b = boundsRect(new THREE.Box3().setFromObject(g), scene.root);
      let rect = intersect(a, b);
      if (rect && poly) rect = intersect(rect, rectOf(poly));
      if (!rect) throw new Error('The two surveys do not overlap. Both models must use the same coordinate system.');
      const area = (rect.maxX - rect.minX) * (rect.maxZ - rect.minZ);
      const cs = cell === 'auto' ? Math.min(2, Math.max(0.1, Math.sqrt(area / 250000))) : parseFloat(cell);
      const r = compareSurfaces(scene, g, rect, cs, parseFloat(threshold) || 0, poly);
      scene.clearCompare();
      const range = Math.max(0.25, r.maxAbs);
      const mat = new THREE.MeshBasicMaterial({ map: heatmapTexture(r, range), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
      const mesh = drapeMesh(r.surface, (u, v) => [rect!.minX + u * (rect!.maxX - rect!.minX), rect!.minZ + v * (rect!.maxZ - rect!.minZ)], Math.min(400, r.w + 1), Math.min(400, r.h + 1), mat, 0.08);
      heat.current = mesh;
      scene.overlays.add(mesh);
      scene.invalidate();
      setRes(r);
    } catch (e) {
      scene.clearCompare();
      toast(errMsg(e), true);
    }
    setBusy(null);
  }

  async function save() {
    if (!res || !scene) return;
    const poly = areas.find((a) => a.id === region)?.geometry.points;
    const rc = res.rect;
    const corners: Vec3[] =
      poly ??
      ([
        [rc.minX, rc.minZ],
        [rc.maxX, rc.minZ],
        [rc.maxX, rc.maxZ],
        [rc.minX, rc.maxZ],
      ].map(([x, z]) => {
        const c = Math.min(res.w - 1, Math.max(0, Math.floor((x - rc.minX) / res.cell)));
        const r = Math.min(res.h - 1, Math.max(0, Math.floor((z - rc.minZ) / res.cell)));
        const y = res.surface.data[r * res.w + c];
        return [x, Number.isNaN(y) ? 0 : y, z] as Vec3;
      }) as Vec3[]);
    try {
      const out = await post<{ item: Annotation }>(`/api/drone/datasets/${datasetId}/annotations`, {
        type: 'volume',
        geometry: { points: corners, closed: true },
        camera: scene.getView(),
        title: `Change since ${other ? fmtDate(other.captured_on) : 'other survey'}`,
        text: `Surface comparison with "${other?.name ?? 'other survey'}". Changes smaller than ${fmtLen(res.threshold, units)} ignored.`,
        color: '#6b3fa0',
        result: { cut: res.cut, fill: res.fill, baseElevation: 0, baseMode: 'survey', cellSize: res.cell, comparedDatasetId: otherId },
        clientId: CLIENT_ID,
      });
      onSaved(out.item);
      toast('Comparison saved as a volume record.');
    } catch (e) {
      toast(errMsg(e), true);
    }
  }

  if (!others.length) return <div className="small muted" style={{ padding: 12 }}>There is no other ready survey with a 3D model in this project to compare with.</div>;
  return (
    <div className="stack" style={{ padding: 12, gap: 10 }}>
      <div className="small muted">Shows how the ground changed between two surveys of the same site, and the cut and fill volumes. Both models must share a coordinate system (same ground control or georeferencing).</div>
      <Field label="Compare with">
        <select className="input input-sm" value={otherId} onChange={(e) => setOtherId(e.target.value)}>
          {others.map((d) => (
            <option key={d.id} value={d.id}>
              {fmtDate(d.captured_on)} — {d.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Area">
        <select className="input input-sm" value={region} onChange={(e) => setRegion(e.target.value)}>
          <option value="">Whole overlapping area</option>
          {areas.map((a) => (
            <option key={a.id} value={a.id}>
              {a.title ?? `${a.type === 'volume' ? 'Volume' : 'Area'} by ${a.created_by_name}`}
            </option>
          ))}
        </select>
      </Field>
      <div className="form-grid">
        <Field label="Grid">
          <select className="input input-sm" value={cell} onChange={(e) => setCell(e.target.value)}>
            <option value="auto">Automatic</option>
            <option value="0.25">0.25 m</option>
            <option value="0.5">0.5 m</option>
            <option value="1">1 m</option>
            <option value="2">2 m</option>
          </select>
        </Field>
        <Field label="Ignore under">
          <select className="input input-sm" value={threshold} onChange={(e) => setThreshold(e.target.value)}>
            <option value="0">Nothing</option>
            <option value="0.03">3 cm</option>
            <option value="0.05">5 cm</option>
            <option value="0.1">10 cm</option>
            <option value="0.25">25 cm</option>
          </select>
        </Field>
      </div>
      <div className="row" style={{ gap: 6 }}>
        <button className="btn btn-sm btn-primary" disabled={!ready || !!busy || !otherId} onClick={run}>
          {busy ? 'Working…' : 'Compare surfaces'}
        </button>
        {res && (
          <button className="btn btn-sm" onClick={clear}>
            Clear
          </button>
        )}
      </div>
      {busy && <div className="small muted">{busy}</div>}
      {res && (
        <>
          <div className="compare-legend" style={{ flexWrap: 'wrap' }}>
            <span>
              <i style={{ background: '#c82828' }} /> Lower in this survey (cut)
            </span>
            <span>
              <i style={{ background: '#235fc8' }} /> Higher in this survey (fill)
            </span>
          </div>
          <table className="table" style={{ fontSize: 13 }}>
            <tbody>
              <tr>
                <td className="muted">Cut</td>
                <td style={{ textAlign: 'right' }}>{fmtVol(res.cut, units)}</td>
                <td className="muted small" style={{ textAlign: 'right' }}>
                  {fmtArea(res.cutArea, units)}
                </td>
              </tr>
              <tr>
                <td className="muted">Fill</td>
                <td style={{ textAlign: 'right' }}>{fmtVol(res.fill, units)}</td>
                <td className="muted small" style={{ textAlign: 'right' }}>
                  {fmtArea(res.fillArea, units)}
                </td>
              </tr>
              <tr>
                <td className="muted">Net</td>
                <td style={{ textAlign: 'right' }}>{fmtVol(res.fill - res.cut, units)}</td>
                <td />
              </tr>
              <tr>
                <td className="muted">Largest change</td>
                <td style={{ textAlign: 'right' }}>{fmtLen(res.maxAbs, units)}</td>
                <td />
              </tr>
            </tbody>
          </table>
          <div className="small muted">
            “This survey” is the one open in the viewer{otherIsNewer ? ' (older than the compared one, so cut and fill are reversed in time)' : ''}. Grid {fmtLen(res.cell, units)}. Computed in your browser from the two models; verify quantities before paying or billing on them.
          </div>
          {canSave && (
            <button className="btn btn-sm" onClick={save}>
              Save as volume record
            </button>
          )}
        </>
      )}
    </div>
  );
}

// ================================================================== drawing overlays

export interface Overlay {
  id: string;
  name: string | null;
  transform: Similarity;
  crop: [number, number, number, number] | null;
  opacity: number;
  revision_id: string;
  file_id: string;
  page_index: number;
  page_width: number;
  page_height: number;
  revision: string;
  revision_status: string;
  sheet_id: string;
  sheet_number: string;
  sheet_title: string;
  current_revision_id: string | null;
  created_by_name: string;
}
export interface OverlayView {
  visible: boolean;
  opacity: number;
  tint: string;
  paper: boolean;
}
export const INKS: [string, string][] = [
  ['#111111', 'Black'],
  ['#ffffff', 'White'],
  ['#c0392b', 'Red'],
  ['#1f5fbf', 'Blue'],
  ['#e0b000', 'Yellow'],
];

export function useOverlays(datasetId: string) {
  return useQuery({ queryKey: ['drone-overlays', datasetId], queryFn: () => get<{ items: Overlay[]; canManage: boolean }>(`/api/drone/datasets/${datasetId}/overlays`) });
}

const pageCache = new Map<string, Promise<HTMLCanvasElement>>();
/** Renders (part of) a drawing page to a canvas, at most 4096 px on its long side. */
function renderPage(fileId: string, pageIndex: number, crop: [number, number, number, number] | null): Promise<HTMLCanvasElement> {
  const key = `${fileId}:${pageIndex}:${crop?.join(',') ?? ''}`;
  let p = pageCache.get(key);
  if (!p) {
    p = (async () => {
      const doc = await loadPdf(fileId);
      const page = await doc.getPage(pageIndex + 1);
      const vp = page.getViewport({ scale: 1 });
      const [x0, y0, x1, y1] = crop ?? [0, 0, vp.width, vp.height];
      const scale = Math.min(2.5, 4096 / Math.max(x1 - x0, y1 - y0));
      const canvas = document.createElement('canvas');
      await renderRegion(page, canvas, scale, x0, y0, (x1 - x0) * scale, (y1 - y0) * scale).promise;
      return canvas;
    })();
    pageCache.set(key, p);
    if (pageCache.size > 6) pageCache.delete(pageCache.keys().next().value!);
    p.catch(() => pageCache.delete(key));
  }
  return p;
}

/** Keeps the draped drawing meshes in the scene in step with the overlay list and view settings. */
export function useOverlayMeshes(scene: SiteScene | null, ready: boolean, items: Overlay[], views: Record<string, OverlayView>) {
  const meshes = useRef(new Map<string, { key: string; obj: THREE.Mesh }>());
  const grids = useRef(new Map<string, HeightGrid>());
  useEffect(() => {
    if (!scene || !ready) return;
    let cancelled = false;
    const wanted = new Set<string>();
    (async () => {
      for (const o of items) {
        const v = views[o.id];
        if (!v?.visible) continue;
        wanted.add(o.id);
        const geomKey = `${o.revision_id}:${JSON.stringify(o.transform)}:${o.crop?.join(',')}`;
        const key = `${geomKey}:${v.tint}:${v.paper}`;
        const have = meshes.current.get(o.id);
        if (have?.key === key) {
          (have.obj.material as THREE.ShaderMaterial).uniforms.opacity.value = v.opacity;
          continue;
        }
        const canvas = await renderPage(o.file_id, o.page_index, o.crop).catch(() => null);
        if (cancelled || !canvas) continue;
        const [x0, y0, x1, y1] = o.crop ?? [0, 0, o.page_width, o.page_height];
        const map = (u: number, vv: number) => applySimilarity(o.transform, x0 + u * (x1 - x0), y0 + vv * (y1 - y0));
        let g = grids.current.get(geomKey);
        if (!g) {
          const pts = [map(0, 0), map(1, 0), map(1, 1), map(0, 1)].map(([x, z]) => [x, 0, z] as Vec3);
          const rect = rectOf(pts);
          g = heightGrid(scene, rect, Math.max(0.1, Math.max(rect.maxX - rect.minX, rect.maxZ - rect.minZ) / 512));
          grids.current.set(geomKey, g);
        }
        const aspect = (x1 - x0) / (y1 - y0);
        const nu = Math.round(Math.min(240, 160 * Math.max(1, aspect)));
        const nv = Math.round(Math.min(240, 160 * Math.max(1, 1 / aspect)));
        const tex = new THREE.CanvasTexture(canvas);
        tex.anisotropy = scene.renderer.capabilities.getMaxAnisotropy();
        const mesh = drapeMesh(g, map, nu, nv, inkMaterial(tex, v.tint, v.opacity, v.paper), 0.05);
        if (have) {
          scene.overlays.remove(have.obj);
          disposeTree(have.obj);
        }
        meshes.current.set(o.id, { key, obj: mesh });
        scene.overlays.add(mesh);
      }
      for (const [id, m] of meshes.current)
        if (!wanted.has(id)) {
          scene.overlays.remove(m.obj);
          disposeTree(m.obj);
          meshes.current.delete(id);
        }
      scene.invalidate();
    })();
    return () => {
      cancelled = true;
    };
  }, [scene, ready, items, views]);
  useEffect(
    () => () => {
      for (const m of meshes.current.values()) disposeTree(m.obj);
      meshes.current.clear();
    },
    [],
  );
}

export function OverlaysPanel({
  datasetId,
  items,
  canManage,
  views,
  setView,
  units,
  onAdd,
  onRealign,
}: {
  datasetId: string;
  items: Overlay[];
  canManage: boolean;
  views: Record<string, OverlayView>;
  setView: (id: string, v: Partial<OverlayView>) => void;
  units: Units;
  onAdd: () => void;
  onRealign: (o: Overlay) => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  return (
    <div className="stack" style={{ padding: 12, gap: 10 }}>
      <div className="small muted">Drape drawing sheets over the drone map to check layout, grid lines and progress against the plans.</div>
      {!items.length && <div className="small muted">No drawing overlays yet.</div>}
      {items.map((o) => {
        const v = views[o.id] ?? { visible: true, opacity: o.opacity, tint: '#111111', paper: false };
        const scaleFtPerIn = (Math.hypot(o.transform.a, o.transform.b) * 72) / 0.3048;
        return (
          <div key={o.id} className="overlay-card">
            <div className="row" style={{ gap: 6 }}>
              <label className="row" style={{ gap: 6, flex: 1, minWidth: 0 }}>
                <input type="checkbox" checked={v.visible} onChange={(e) => setView(o.id, { visible: e.target.checked })} />
                <span className="truncate">
                  <strong>{o.sheet_number}</strong> {o.sheet_title}
                </span>
              </label>
              <span className="small muted">Rev {o.revision}</span>
            </div>
            {o.current_revision_id && o.current_revision_id !== o.revision_id && <div className="small" style={{ color: 'var(--danger)' }}>A newer revision of this sheet exists. Re-align it to use the current drawing.</div>}
            <div className="row small" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
              <label className="row" style={{ gap: 4 }}>
                Opacity
                <input type="range" min={0.1} max={1} step={0.05} value={v.opacity} onChange={(e) => setView(o.id, { opacity: parseFloat(e.target.value) })} />
              </label>
              <select className="input input-sm" style={{ width: 116 }} value={v.paper ? 'paper' : v.tint} onChange={(e) => (e.target.value === 'paper' ? setView(o.id, { paper: true }) : setView(o.id, { paper: false, tint: e.target.value }))} aria-label="Ink colour">
                {INKS.map(([c, l]) => (
                  <option key={c} value={c}>
                    {l} ink
                  </option>
                ))}
                <option value="paper">Paper</option>
              </select>
            </div>
            <div className="small muted" style={{ marginTop: 4 }} title="Derived from the alignment points; compare with the scale printed on the sheet">
              <Scale size={12} /> Aligned scale ≈ 1&quot; = {scaleFtPerIn.toFixed(1)} ft{units === 'm' ? ` (1:${Math.round(scaleFtPerIn * 12)})` : ''}
            </div>
            {canManage && (
              <div className="row" style={{ gap: 6, marginTop: 6 }}>
                <button
                  className="btn btn-sm"
                  onClick={async () => {
                    try {
                      await patch(`/api/drone/overlays/${o.id}`, { opacity: v.opacity });
                      toast('Default opacity saved.');
                      qc.invalidateQueries({ queryKey: ['drone-overlays', datasetId] });
                    } catch (e) {
                      toast(errMsg(e), true);
                    }
                  }}
                >
                  Save opacity
                </button>
                <button className="btn btn-sm" onClick={() => onRealign(o)}>
                  Re-align
                </button>
                <button
                  className="btn btn-sm btn-danger"
                  onClick={async () => {
                    if (!confirm(`Remove the ${o.sheet_number} overlay from this dataset?`)) return;
                    try {
                      await del(`/api/drone/overlays/${o.id}`);
                      qc.invalidateQueries({ queryKey: ['drone-overlays', datasetId] });
                    } catch (e) {
                      toast(errMsg(e), true);
                    }
                  }}
                >
                  Remove
                </button>
              </div>
            )}
          </div>
        );
      })}
      {canManage && (
        <button className="btn btn-sm" onClick={onAdd}>
          <Plus size={14} /> Add drawing overlay
        </button>
      )}
    </div>
  );
}

export interface AlignSource {
  overlayId?: string;
  revisionId: string;
  name: string;
  p1: [number, number];
  p2: [number, number];
  crop: [number, number, number, number] | null;
}

interface SheetRow {
  id: string;
  number: string;
  title: string;
  current_revision_id: string | null;
}

/** Step 1 of aligning: choose a sheet and pick two reference points (and optionally a crop) on it. */
export function AlignSourceModal({ projectId, initial, onClose, onNext }: { projectId: string; initial?: Overlay; onClose: () => void; onNext: (s: AlignSource) => void }) {
  const idx = useQuery({ queryKey: ['drawings', projectId], queryFn: () => get<{ sheets: SheetRow[] }>(`/api/drawings/projects/${projectId}`) });
  const sheets = (idx.data?.sheets ?? []).filter((s) => s.current_revision_id);
  const [sheetId, setSheetId] = useState(initial?.sheet_id ?? '');
  const sheet = useQuery({
    queryKey: ['sheet', sheetId],
    queryFn: () => get<{ revisions: { id: string; file_id: string; page_index: number; status: string; revision: string }[] }>(`/api/drawings/sheets/${sheetId}`),
    enabled: !!sheetId,
  });
  const rev = sheet.data?.revisions.find((r) => r.status === 'current');
  const canvas = useRef<HTMLCanvasElement>(null);
  const [scale, setScale] = useState(1);
  const [pts, setPts] = useState<[number, number][]>([]);
  const [crop, setCrop] = useState<[number, number, number, number] | null>(initial?.crop ?? null);
  const [mode, setMode] = useState<'points' | 'crop'>('points');
  const drag = useRef<[number, number] | null>(null);
  const [rendering, setRendering] = useState(false);

  useEffect(() => {
    if (!rev || !canvas.current) return;
    let cancelled = false;
    setRendering(true);
    (async () => {
      const doc = await loadPdf(rev.file_id);
      const page = await doc.getPage(rev.page_index + 1);
      const vp = page.getViewport({ scale: 1 });
      const s = Math.min(1100, window.innerWidth - 80) / vp.width;
      if (cancelled || !canvas.current) return;
      setScale(s);
      await renderRegion(page, canvas.current, s * Math.min(2, window.devicePixelRatio || 1)).promise;
      canvas.current.style.width = `${vp.width * s}px`;
      setRendering(false);
    })().catch(() => setRendering(false));
    return () => {
      cancelled = true;
    };
  }, [rev?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toPage = (e: React.PointerEvent): [number, number] => {
    const r = canvas.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / scale, (e.clientY - r.top) / scale];
  };
  const P = (p: [number, number]) => ({ left: p[0] * scale, top: p[1] * scale });
  return (
    <Modal
      title={initial ? `Re-align ${initial.sheet_number}` : 'Add drawing overlay'}
      wide
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!rev || pts.length < 2}
            onClick={() => {
              const s = sheets.find((x) => x.id === sheetId);
              onNext({ overlayId: initial?.id, revisionId: rev!.id, name: s ? `${s.number} ${s.title}` : 'Drawing', p1: pts[0], p2: pts[1], crop });
            }}
          >
            Next: pick the same points on the model
          </button>
        </>
      }
    >
      <div className="stack">
        <Field label="Drawing sheet (current revision)">
          <select
            className="input"
            value={sheetId}
            onChange={(e) => {
              setSheetId(e.target.value);
              setPts([]);
              setCrop(null);
            }}
          >
            <option value="">Choose a sheet…</option>
            {sheets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.number} — {s.title}
              </option>
            ))}
          </select>
        </Field>
        {rev && (
          <>
            <div className="row small" style={{ gap: 8, flexWrap: 'wrap' }}>
              <div className="seg">
                <button className={mode === 'points' ? 'active' : ''} onClick={() => setMode('points')}>
                  Reference points
                </button>
                <button className={mode === 'crop' ? 'active' : ''} onClick={() => setMode('crop')}>
                  <Layers size={13} /> Crop (optional)
                </button>
              </div>
              <span className="muted">
                {mode === 'points'
                  ? pts.length < 2
                    ? `Click point ${pts.length ? 'B' : 'A'} on a feature you can also see on the model (grid intersections or building corners work best, far apart).`
                    : 'Both points set. Click again to start over.'
                  : 'Drag a rectangle around the part of the sheet to show (leave out the title block).'}
              </span>
              {crop && (
                <button className="btn btn-sm btn-ghost" onClick={() => setCrop(null)}>
                  Clear crop
                </button>
              )}
            </div>
            <div className="align-page" style={{ cursor: 'crosshair' }}>
              <div style={{ position: 'relative', display: 'inline-block' }}>
                <canvas
                  ref={canvas}
                  style={{ display: 'block' }}
                  onPointerDown={(e) => {
                    const p = toPage(e);
                    if (mode === 'points') setPts((l) => (l.length >= 2 ? [p] : [...l, p]));
                    else {
                      drag.current = p;
                      setCrop([p[0], p[1], p[0], p[1]]);
                      (e.target as HTMLElement).setPointerCapture(e.pointerId);
                    }
                  }}
                  onPointerMove={(e) => {
                    if (mode !== 'crop' || !drag.current) return;
                    const p = toPage(e), d = drag.current;
                    setCrop([Math.min(d[0], p[0]), Math.min(d[1], p[1]), Math.max(d[0], p[0]), Math.max(d[1], p[1])]);
                  }}
                  onPointerUp={() => {
                    drag.current = null;
                    setCrop((c) => (c && c[2] - c[0] > 20 && c[3] - c[1] > 20 ? c : null));
                  }}
                />
                {crop && <div className="align-crop" style={{ left: crop[0] * scale, top: crop[1] * scale, width: (crop[2] - crop[0]) * scale, height: (crop[3] - crop[1]) * scale }} />}
                {pts.map((p, i) => (
                  <span key={i} className={`align-pt ${i ? 'b' : 'a'}`} style={P(p)}>
                    {i ? 'B' : 'A'}
                  </span>
                ))}
              </div>
              {rendering && <div className="small muted">Rendering sheet…</div>}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
