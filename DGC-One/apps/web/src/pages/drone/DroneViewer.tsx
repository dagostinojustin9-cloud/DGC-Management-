import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Box,
  Camera,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Hexagon,
  MapPin,
  Maximize,
  Mountain,
  MoveVertical,
  Ruler,
  Spline,
  MousePointer2,
  Move,
  PanelRight,
  Plus,
  Tag,
  TriangleAlert,
  View,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, del, get, patch, post } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { CLIENT_ID, useRoom } from '../../lib/collab';
import { fmtBytes, fmtDate, timeAgo } from '../../lib/format';
import { currentTheme } from '../../lib/theme';
import { attachImagePreviews, fileUrl, uploadFile } from '../../lib/upload';
import { Avatar, Badge, Empty, ErrorBox, Field, Loading, Modal, errMsg, useToast } from '../../components/ui';
import type { ProjectDetail } from '../projects/ProjectPage';
import { KIND_LABELS, NewDatasetModal, STATUS_LABELS, useDatasets, type DronePerms } from './DroneTab';
import { SiteScene, isViewable, type CameraView, type SceneAsset, type Vec3 } from './scene';
import { drawMeasures, labelAnchor, solveSimilarity, type MeasureShape } from './analysis';
import {
  AlignSourceModal,
  ComparePanel,
  MEASURE_TYPES,
  MeasureModal,
  MeasureSummary,
  OverlaysPanel,
  useOverlayMeshes,
  useOverlays,
  type AlignSource,
  type MeasureType,
  type Overlay,
  type OverlayView,
} from './DroneTools';
import { fmtLen, measureLabel, useUnits, type Units } from './units';

type AnnType = 'pin' | 'issue' | 'label';
export interface Annotation {
  id: string;
  dataset_id: string;
  type: AnnType | 'distance' | 'area' | 'volume' | 'elevation' | 'polyline';
  geometry: { points: Vec3[]; normal?: Vec3 };
  camera: CameraView | null;
  title: string | null;
  text: string | null;
  color: string;
  result: Record<string, number | string | null> | null;
  visibility: 'private' | 'shared';
  status: 'open' | 'resolved';
  assignee_id: string | null;
  assignee_name: string | null;
  due_date: string | null;
  version: number;
  created_by: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  comment_count: number;
}
interface DatasetDetail {
  dataset: {
    id: string;
    project_id: string;
    project_name: string;
    name: string;
    captured_on: string | null;
    aircraft: string | null;
    description: string | null;
    status: string;
    published: number;
    published_at: string | null;
    published_by_name: string | null;
    pilot_name: string | null;
    created_by_name: string | null;
    thumb_file_id: string | null;
    georef: { lat: number; lon: number; alt?: number; headingDeg?: number } | null;
  };
  assets: (SceneAsset & { created_at: string; scan_status: string })[];
  permissions: DronePerms;
}
interface Comment {
  id: string;
  body: string;
  file_id: string | null;
  created_at: string;
  created_by: string;
  author_name: string;
  author_photo: string | null;
}

type Tool = 'navigate' | AnnType | MeasureType | 'align';
const TOOLS: { id: Tool; label: string; key: string; icon: typeof MapPin }[] = [
  { id: 'navigate', label: 'Navigate (V)', key: 'v', icon: MousePointer2 },
  { id: 'pin', label: 'Pin note (P)', key: 'p', icon: MapPin },
  { id: 'issue', label: 'Issue (I)', key: 'i', icon: TriangleAlert },
  { id: 'label', label: 'Label (L)', key: 'l', icon: Tag },
];
const MEASURE_TOOLS: { id: MeasureType; label: string; key: string; icon: typeof MapPin }[] = [
  { id: 'distance', label: 'Distance (D)', key: 'd', icon: Ruler },
  { id: 'polyline', label: 'Path length (O)', key: 'o', icon: Spline },
  { id: 'area', label: 'Area (A)', key: 'a', icon: Hexagon },
  { id: 'volume', label: 'Volume (U)', key: 'u', icon: Mountain },
  { id: 'elevation', label: 'Spot elevation (E)', key: 'e', icon: MoveVertical },
];
const isMeasure = (t: string): t is MeasureType => (MEASURE_TYPES as string[]).includes(t);
const MEASURE_HINT: Record<MeasureType, string> = {
  distance: 'Click two points.',
  polyline: 'Click points along the path; double-click or press Enter to finish.',
  area: 'Click the corners; click the first point, double-click or press Enter to close.',
  volume: 'Click around the stockpile or pit; click the first point, double-click or press Enter to close.',
  elevation: 'Click a point.',
};
const TYPE_LABEL: Record<string, string> = { pin: 'Note', issue: 'Issue', label: 'Label', distance: 'Distance', area: 'Area', volume: 'Volume', elevation: 'Elevation', polyline: 'Polyline' };
const COLORS = ['#c0392b', '#d4a017', '#1f7a3a', '#1f5fbf', '#6b3fa0', '#2b2b2b'];

export default function DroneViewer({ projectId, datasetId, members }: { projectId: string; datasetId: string; members: ProjectDetail['members'] }) {
  const user = useUser();
  const toast = useToast();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const ds = useQuery({ queryKey: ['drone-dataset', datasetId], queryFn: () => get<DatasetDetail>(`/api/drone/datasets/${datasetId}`) });
  const anns = useQuery({ queryKey: ['drone-ann', datasetId], queryFn: () => get<{ items: Annotation[] }>(`/api/drone/datasets/${datasetId}/annotations`) });
  const all = useDatasets(projectId);

  const stageRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<SiteScene | null>(null);
  const pinRefs = useRef(new Map<string, HTMLElement>());
  const [progress, setProgress] = useState<{ loaded: number; total: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [tool, setTool] = useState<Tool>('navigate');
  const [selected, setSelected] = useState<string | null>(params.get('a'));
  const [draft, setDraft] = useState<{ type: AnnType; point: Vec3; normal?: Vec3 } | null>(null);
  const [editing, setEditing] = useState<Annotation | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [tab, setTab] = useState<'annotations' | 'compare' | 'overlays' | 'dataset'>('annotations');
  const [panelOpen, setPanelOpen] = useState(() => window.innerWidth > 900);
  const [showPins, setShowPins] = useState(true);
  const [showResolved, setShowResolved] = useState(false);
  const [cursor, setCursor] = useState<Vec3 | null>(null);
  const [adding, setAdding] = useState(false);
  const [units, setUnits] = useUnits();
  const [mdraft, setMdraft] = useState<Vec3[]>([]);
  const [pendingMeasure, setPendingMeasure] = useState<{ type: MeasureType; points: Vec3[] } | null>(null);
  const [alignModal, setAlignModal] = useState<{ initial?: Overlay } | null>(null);
  const [align, setAlign] = useState<(AlignSource & { m1?: Vec3 }) | null>(null);
  const [overlayViews, setOverlayViews] = useState<Record<string, OverlayView>>({});
  const overlays = useOverlays(datasetId);

  const viewable = useMemo(() => (ds.data?.assets ?? []).filter(isViewable), [ds.data]);
  const perms = ds.data?.permissions;
  const items = useMemo(() => anns.data?.items ?? [], [anns.data]);
  const visible = useMemo(() => items.filter((a) => showResolved || a.status === 'open' || a.id === selected), [items, showResolved, selected]);
  const sel = items.find((a) => a.id === selected) ?? null;
  const issueNo = useMemo(() => new Map(items.filter((a) => a.type === 'issue').map((a, i) => [a.id, i + 1])), [items]);

  // ---------------------------------------------------------------- real-time
  const { presence, connected } = useRoom(`drone:${datasetId}`, (e) => {
    if (e.type === 'reconnect') {
      qc.invalidateQueries({ queryKey: ['drone-ann', datasetId] });
      qc.invalidateQueries({ queryKey: ['drone-dataset', datasetId] });
      return;
    }
    if (e.clientId === CLIENT_ID) return;
    if (e.type === 'annotations.changed') qc.invalidateQueries({ queryKey: ['drone-ann', datasetId] });
    if (e.type === 'comments.changed') {
      qc.invalidateQueries({ queryKey: ['drone-comments', e.id] });
      qc.invalidateQueries({ queryKey: ['drone-ann', datasetId] });
    }
    if (e.type === 'dataset.changed') qc.invalidateQueries({ queryKey: ['drone-dataset', datasetId] });
    if (e.type === 'overlays.changed') qc.invalidateQueries({ queryKey: ['drone-overlays', datasetId] });
  });

  // Overlay view settings: visible by default with the saved opacity; adjustments are per viewer.
  const overlayItems = useMemo(() => overlays.data?.items ?? [], [overlays.data]);
  useEffect(() => {
    setOverlayViews((v) => {
      const next = { ...v };
      for (const o of overlayItems) if (!next[o.id]) next[o.id] = { visible: true, opacity: o.opacity, tint: '#111111', paper: false };
      return next;
    });
  }, [overlayItems]);
  useOverlayMeshes(ready ? sceneRef.current : null, ready, overlayItems, overlayViews);

  // ---------------------------------------------------------------- scene lifecycle
  const assetKey = viewable.map((a) => a.id).join(',');
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !viewable.length) return;
    let scene: SiteScene;
    try {
      scene = new SiteScene(el, currentTheme() === 'dark');
    } catch {
      setLoadError('This device or browser does not support WebGL, which is needed for the 3D viewer.');
      return;
    }
    sceneRef.current = scene;
    setReady(false);
    setLoadError(null);
    setProgress({ loaded: 0, total: 1 });
    scene
      .load(viewable, (loaded, total) => setProgress({ loaded, total }))
      .then(() => {
        setProgress(null);
        setReady(true);
      })
      .catch((e) => {
        setProgress(null);
        setLoadError(`The model could not be opened: ${errMsg(e)}`);
      });
    const onTheme = () => scene.setTheme(currentTheme() === 'dark');
    window.addEventListener('dgc-theme', onTheme);
    return () => {
      window.removeEventListener('dgc-theme', onTheme);
      scene.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetKey]);

  // Pins are HTML elements positioned after each render (crisp, accessible, clickable).
  const visibleRef = useRef(visible);
  visibleRef.current = showPins ? visible : [];
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    s.onRender = () => {
      const shown = new Set<string>();
      for (const a of visibleRef.current) {
        const el = pinRefs.current.get(a.id);
        if (!el) continue;
        const p = s.project(labelAnchor(a.type, a.geometry.points));
        el.style.transform = `translate(${p.x}px, ${p.y}px)`;
        el.style.display = p.visible ? '' : 'none';
        shown.add(a.id);
      }
      for (const [id, el] of pinRefs.current) if (!shown.has(id)) el.style.display = 'none';
    };
    s.invalidate();
  }, [ready, visible, showPins]);

  // Measurement lines (saved and in progress) are drawn in the scene itself.
  useEffect(() => {
    const s = sceneRef.current;
    if (!s || !ready) return;
    const shapes: MeasureShape[] = (showPins ? visible : [])
      .filter((a) => isMeasure(a.type) && a.type !== 'elevation')
      .map((a) => ({ id: a.id, points: a.geometry.points, closed: a.type === 'area' || a.type === 'volume', color: a.color, selected: a.id === selected }));
    const pts = pendingMeasure?.points ?? mdraft;
    if (pts.length) {
      const t = pendingMeasure?.type ?? tool;
      const closedType = t === 'area' || t === 'volume';
      shapes.push({ id: 'draft', points: pendingMeasure || !cursor ? pts : [...pts, cursor], closed: closedType && !!pendingMeasure, color: '#e67e22' });
    }
    if (align?.m1) shapes.push({ id: 'align', points: cursor ? [align.m1, cursor] : [align.m1], closed: false, color: '#c0392b', dashed: true });
    drawMeasures(s.helpers, shapes);
    s.invalidate();
  }, [ready, visible, showPins, selected, mdraft, cursor, tool, pendingMeasure, align]);

  // Deep link / selection → fly to the saved view.
  const flown = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || !sel || flown.current === sel.id) return;
    flown.current = sel.id;
    if (sel.camera) sceneRef.current?.setView(sel.camera);
    else sceneRef.current?.focus(labelAnchor(sel.type, sel.geometry.points));
  }, [ready, sel]);
  useEffect(() => {
    const p = new URLSearchParams(params);
    if (selected) p.set('a', selected);
    else p.delete('a');
    if (p.toString() !== params.toString()) setParams(p, { replace: true });
    if (selected) setPanelOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = TOOLS.find((x) => x.key === e.key.toLowerCase());
      const m = MEASURE_TOOLS.find((x) => x.key === e.key.toLowerCase());
      if (!ready) return;
      if (e.key === 'Enter' && isMeasure(tool)) {
        e.preventDefault();
        finishMeasure();
      }
      else if (e.key === 'Backspace' && mdraft.length) {
        e.preventDefault();
        setMdraft((d) => d.slice(0, -1));
      }
      else if (t && (t.id === 'navigate' || perms?.annotate)) selectTool(t.id);
      else if (m && perms?.measure) selectTool(m.id);
      else if (e.key === 'f') sceneRef.current?.fit();
      else if (e.key === 't') sceneRef.current?.topView();
      else if (e.key === 'Escape') {
        selectTool('navigate');
        setSelected(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function selectTool(t: Tool) {
    setTool(t);
    setMoving(null);
    setMdraft([]);
    if (t !== 'align') setAlign(null);
  }

  /** Completes a multi-point measurement (double-click, Enter or closing the shape). */
  function finishMeasure(extra?: Vec3[]) {
    if (!isMeasure(tool)) return;
    const raw = [...mdraft, ...(extra ?? [])];
    const pts = raw.filter((p, i) => i === 0 || Math.hypot(p[0] - raw[i - 1][0], p[1] - raw[i - 1][1], p[2] - raw[i - 1][2]) > 1e-3);
    const min = tool === 'distance' || tool === 'polyline' ? 2 : tool === 'elevation' ? 1 : 3;
    if (pts.length < min) {
      if (pts.length) toast(`Add at least ${min} points.`, true);
      return;
    }
    setPendingMeasure({ type: tool, points: pts });
    setMdraft([]);
  }

  // ---------------------------------------------------------------- pointer
  const down = useRef<{ x: number; y: number } | null>(null);
  const hoverTimer = useRef(0);
  function onPointerDown(e: React.PointerEvent) {
    down.current = { x: e.clientX, y: e.clientY };
  }
  async function onPointerUp(e: React.PointerEvent) {
    const d = down.current;
    down.current = null;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5 || e.button !== 0) return;
    const s = sceneRef.current;
    if (!s || !ready) return;
    if (tool === 'navigate' && !moving) return;
    const hit = s.pick(e.clientX, e.clientY);
    if (!hit) {
      toast('Click on the model surface.', true);
      return;
    }
    if (tool === 'align' && align) {
      if (!align.m1) return setAlign({ ...align, m1: hit.point });
      await saveAlignment(align, align.m1, hit.point);
      return;
    }
    if (isMeasure(tool)) {
      if (pendingMeasure) return;
      if (tool === 'elevation') return setPendingMeasure({ type: 'elevation', points: [hit.point] });
      if (tool === 'distance' && mdraft.length === 1) return finishMeasure([hit.point]);
      if ((tool === 'area' || tool === 'volume') && mdraft.length >= 3) {
        const first = s.project(mdraft[0]);
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        if (Math.hypot(first.x - (e.clientX - r.left), first.y - (e.clientY - r.top)) < 12) return finishMeasure();
      }
      setMdraft((d) => [...d, hit.point]);
      return;
    }
    if (moving) {
      const a = items.find((x) => x.id === moving);
      setMoving(null);
      if (a) await update(a, { geometry: { points: [hit.point], normal: hit.normal } });
      return;
    }
    setDraft({ type: tool as AnnType, point: hit.point, normal: hit.normal });
  }

  async function saveAlignment(src: AlignSource, m1: Vec3, m2: Vec3) {
    try {
      const t = solveSimilarity(src.p1, src.p2, [m1[0], m1[2]], [m2[0], m2[2]]);
      if (src.overlayId) await patch(`/api/drone/overlays/${src.overlayId}`, { transform: t, crop: src.crop });
      else await post(`/api/drone/datasets/${datasetId}/overlays`, { revisionId: src.revisionId, name: src.name, transform: t, crop: src.crop, opacity: 0.8 });
      qc.invalidateQueries({ queryKey: ['drone-overlays', datasetId] });
      if (src.overlayId) setOverlayViews((v) => ({ ...v, [src.overlayId!]: { ...v[src.overlayId!], visible: true } }));
      const ftPerIn = (Math.hypot(t.a, t.b) * 72) / 0.3048;
      toast(`Overlay aligned. Check the scale: 1" on the sheet = ${ftPerIn.toFixed(1)} ft on the model.`);
      setTab('overlays');
      setPanelOpen(true);
    } catch (e) {
      toast(errMsg(e), true);
    }
    selectTool('navigate');
  }
  function onPointerMove(e: React.PointerEvent) {
    if (!ready || (down.current && Math.hypot(e.clientX - down.current.x, e.clientY - down.current.y) > 5)) return;
    const now = performance.now();
    if (now - hoverTimer.current < 120) return;
    hoverTimer.current = now;
    const hit = sceneRef.current?.pick(e.clientX, e.clientY);
    setCursor(hit?.point ?? null);
  }

  // ---------------------------------------------------------------- mutations
  const setAnn = (fn: (l: Annotation[]) => Annotation[]) => qc.setQueryData<{ items: Annotation[] }>(['drone-ann', datasetId], (d) => d && { items: fn(d.items) });

  async function create(v: AnnForm) {
    if (!draft) return;
    try {
      const r = await post<{ item: Annotation }>(`/api/drone/datasets/${datasetId}/annotations`, {
        type: draft.type,
        geometry: { points: [draft.point], normal: draft.normal },
        camera: sceneRef.current?.getView() ?? null,
        title: v.title || null,
        text: v.text || null,
        color: v.color,
        visibility: draft.type === 'issue' ? 'shared' : v.visibility,
        assigneeId: draft.type === 'issue' ? v.assigneeId || null : null,
        dueDate: draft.type === 'issue' ? v.dueDate || null : null,
        clientId: CLIENT_ID,
      });
      setAnn((l) => [...l, r.item]);
      setDraft(null);
      setTool('navigate');
      flown.current = r.item.id;
      setSelected(r.item.id);
    } catch (e) {
      toast(errMsg(e), true);
    }
  }

  async function saveMeasure(v: { title: string; text: string; visibility: 'private' | 'shared'; color: string; volume?: { cut: number; fill: number; baseElevation: number; baseMode: string; cellSize: number } }) {
    if (!pendingMeasure) return;
    try {
      const r = await post<{ item: Annotation }>(`/api/drone/datasets/${datasetId}/annotations`, {
        type: pendingMeasure.type,
        geometry: { points: pendingMeasure.points, closed: pendingMeasure.type === 'area' || pendingMeasure.type === 'volume' },
        camera: sceneRef.current?.getView() ?? null,
        title: v.title || null,
        text: v.text || null,
        color: v.color,
        visibility: v.visibility,
        result: v.volume ? { cut: v.volume.cut, fill: v.volume.fill, baseElevation: v.volume.baseElevation, baseMode: v.volume.baseMode, cellSize: v.volume.cellSize } : null,
        clientId: CLIENT_ID,
      });
      setAnn((l) => [...l, r.item]);
      setPendingMeasure(null);
      selectTool('navigate');
      flown.current = r.item.id;
      setSelected(r.item.id);
      setTab('annotations');
    } catch (e) {
      toast(errMsg(e), true);
    }
  }

  async function update(a: Annotation, changes: Record<string, unknown>) {
    try {
      const r = await patch<{ item: Annotation }>(`/api/drone/annotations/${a.id}`, { ...changes, version: a.version, clientId: CLIENT_ID });
      setAnn((l) => l.map((x) => (x.id === a.id ? r.item : x)));
      return true;
    } catch (e) {
      toast(errMsg(e), true);
      if (e instanceof ApiError && e.status === 409) qc.invalidateQueries({ queryKey: ['drone-ann', datasetId] });
      return false;
    }
  }

  async function remove(a: Annotation) {
    if (!confirm(`Delete this ${TYPE_LABEL[a.type].toLowerCase()}?`)) return;
    try {
      await del(`/api/drone/annotations/${a.id}?clientId=${CLIENT_ID}`);
      setAnn((l) => l.filter((x) => x.id !== a.id));
      setSelected(null);
    } catch (e) {
      toast(errMsg(e), true);
    }
  }

  if (ds.isLoading) return <Loading />;
  if (ds.error) return <ErrorBox error={ds.error} />;
  const { dataset, assets } = ds.data!;
  const canEdit = (a: Annotation) => a.created_by === user.id || !!perms?.publish;
  const others = (all.data?.items ?? []).filter((x) => x.status === 'ready' || x.id === datasetId);

  return (
    <div className="viewer">
      <div className="viewer-top">
        <Link className="btn btn-sm btn-ghost" to={`/projects/${projectId}/drone`} title="Back to drone datasets">
          <ArrowLeft size={15} />
        </Link>
        <select className="input input-sm" style={{ maxWidth: 320 }} value={datasetId} onChange={(e) => nav(`/projects/${projectId}/drone/${e.target.value}`)} aria-label="Dataset">
          {others.map((x) => (
            <option key={x.id} value={x.id}>
              {fmtDate(x.captured_on)} — {x.name}
            </option>
          ))}
        </select>
        {!dataset.published && <Badge tone="info">Not published</Badge>}
        {dataset.status !== 'ready' && <Badge tone="warn">{STATUS_LABELS[dataset.status]}</Badge>}
        <div style={{ flex: 1 }} />
        <select className="input input-sm" style={{ width: 92 }} value={units} onChange={(e) => setUnits(e.target.value as Units)} aria-label="Units" title="Measurement units">
          <option value="m">Metric</option>
          <option value="ft">US (ft)</option>
        </select>
        <div className="presence hide-sm" title={connected ? 'Live: changes appear for everyone viewing this dataset' : 'Reconnecting…'}>
          <span className={`dot ${connected ? 'on' : ''}`} />
          {presence.slice(0, 5).map((p) => (
            <span key={p.userId} title={`${p.userName} is viewing`}>
              <Avatar name={p.userName} size={22} />
            </span>
          ))}
        </div>
        <button className={`btn btn-sm ${panelOpen ? 'btn-ghost' : ''}`} onClick={() => setPanelOpen((o) => !o)} title={panelOpen ? 'Hide side panel' : 'Show annotations and dataset details'} aria-pressed={panelOpen}>
          <PanelRight size={15} />
        </button>
      </div>

      <div className="viewer-body">
        <div className="viewer-tools" role="toolbar" aria-label="3D tools">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              className={`tool ${tool === t.id ? 'active' : ''}`}
              title={t.id !== 'navigate' && !perms?.annotate ? `${t.label} — you do not have permission to annotate` : t.label}
              aria-label={t.label}
              aria-pressed={tool === t.id}
              disabled={!ready || (t.id !== 'navigate' && !perms?.annotate)}
              onClick={() => selectTool(t.id)}
            >
              <t.icon size={17} />
            </button>
          ))}
          <div className="sep" />
          {MEASURE_TOOLS.map((t) => (
            <button
              key={t.id}
              className={`tool ${tool === t.id ? 'active' : ''}`}
              title={!perms?.measure ? `${t.label} — you do not have permission to measure` : t.label}
              aria-label={t.label}
              aria-pressed={tool === t.id}
              disabled={!ready || !perms?.measure}
              onClick={() => selectTool(t.id)}
            >
              <t.icon size={17} />
            </button>
          ))}
          <div className="sep" />
          <button className="tool" title="Fit model (F)" aria-label="Fit model" disabled={!ready} onClick={() => sceneRef.current?.fit()}>
            <Maximize size={17} />
          </button>
          <button className="tool" title="Top view (T)" aria-label="Top view" disabled={!ready} onClick={() => sceneRef.current?.topView()}>
            <View size={17} />
          </button>
          <button className={`tool ${showPins ? '' : 'active'}`} title={showPins ? 'Hide annotations' : 'Show annotations'} aria-label="Toggle annotations" disabled={!ready} onClick={() => setShowPins((s) => !s)}>
            {showPins ? <Eye size={17} /> : <EyeOff size={17} />}
          </button>
        </div>

        <div className="viewer-stage-wrap">
          {(tool !== 'navigate' || moving) && (
            <div className="viewer-options">
              <span className="small">
                {moving
                  ? 'Click the model to place the annotation at its new location.'
                  : tool === 'align'
                    ? align?.m1
                      ? 'Now click point B (the same feature as B on the drawing).'
                      : 'Click point A on the model (the same feature as A on the drawing).'
                    : isMeasure(tool)
                      ? MEASURE_HINT[tool]
                      : `Click the model to place a ${TYPE_LABEL[tool].toLowerCase()}.`}{' '}
                Drag to orbit, right-drag to pan, scroll to zoom. Esc to cancel.
              </span>
              {isMeasure(tool) && mdraft.length > 0 && (
                <>
                  <button className="btn btn-sm" onClick={() => setMdraft((d) => d.slice(0, -1))}>
                    Undo point
                  </button>
                  {tool !== 'distance' && (
                    <button className="btn btn-sm btn-primary" onClick={() => finishMeasure()}>
                      Finish
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          <div className="viewer-stage drone-stage" style={{ cursor: tool !== 'navigate' || moving ? 'crosshair' : 'grab' }}>
            {viewable.length ? (
              <div ref={stageRef} className="drone-canvas" onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerMove={onPointerMove} onPointerLeave={() => setCursor(null)} onDoubleClick={() => finishMeasure()} />
            ) : (
              <NoViewable status={dataset.status} assets={assets} canUpload={!!perms?.upload} onAdd={() => setAdding(true)} />
            )}
            {ready && (
              <div className={`drone-pins ${tool !== 'navigate' || moving ? 'passive' : ''}`} aria-label="Annotations">
                {visible.map((a) => (
                  <button
                    key={a.id}
                    ref={(el) => {
                      if (el) pinRefs.current.set(a.id, el);
                      else pinRefs.current.delete(a.id);
                    }}
                    className={`drone-pin type-${a.type} ${a.id === selected ? 'selected' : ''} ${a.status === 'resolved' ? 'resolved' : ''} ${a.visibility === 'private' ? 'private' : ''}`}
                    style={{ ['--pin' as string]: a.color, display: 'none' }}
                    onClick={(e) => {
                      e.stopPropagation();
                      flown.current = null;
                      setSelected(a.id);
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    title={a.title ?? a.text ?? TYPE_LABEL[a.type]}
                  >
                    {isMeasure(a.type) ? (
                      <span className="drone-measure" style={{ borderColor: a.color }}>
                        {a.title ? <b>{a.title}: </b> : null}
                        {measureLabel(a.type, a.result, units)}
                      </span>
                    ) : a.type === 'label' ? (
                      <span className="drone-label">{a.title ?? a.text ?? 'Label'}</span>
                    ) : (
                      <span className="drone-pin-head">{a.type === 'issue' ? issueNo.get(a.id) : <MapPin size={12} />}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
            {progress && (
              <div className="drone-loading">
                <div>Loading model… {progress.total > 1 ? `${fmtBytes(progress.loaded)} of ${fmtBytes(progress.total)}` : ''}</div>
                <div className="progress" style={{ width: 220, marginTop: 6 }}>
                  <div className="bar" style={{ width: `${Math.min(100, (progress.loaded / progress.total) * 100)}%` }} />
                </div>
              </div>
            )}
            {loadError && (
              <div className="drone-loading">
                <div className="alert alert-danger" style={{ maxWidth: 420 }}>
                  {loadError}
                </div>
              </div>
            )}
            {ready && cursor && (
              <div className="drone-readout small" aria-live="off">
                X {fmtLen(cursor[0], units)} · Y {fmtLen(cursor[2], units)} · Elev {fmtLen(cursor[1], units)}
                {mdraft.length > 0 && (tool === 'distance' || tool === 'polyline') ? ` · segment ${fmtLen(Math.hypot(cursor[0] - mdraft[mdraft.length - 1][0], cursor[1] - mdraft[mdraft.length - 1][1], cursor[2] - mdraft[mdraft.length - 1][2]), units)}` : ''}
              </div>
            )}
          </div>
        </div>

        <aside className="viewer-panel" hidden={!panelOpen}>
          <div className="tabs" style={{ padding: '0 8px' }}>
            <button className={`tab ${tab === 'annotations' ? 'active' : ''}`} onClick={() => setTab('annotations')}>
              Annotations ({items.length})
            </button>
            <button className={`tab ${tab === 'compare' ? 'active' : ''}`} onClick={() => setTab('compare')}>
              Compare
            </button>
            {(overlayItems.length > 0 || overlays.data?.canManage) && (
              <button className={`tab ${tab === 'overlays' ? 'active' : ''}`} onClick={() => setTab('overlays')}>
                Overlays
              </button>
            )}
            <button className={`tab ${tab === 'dataset' ? 'active' : ''}`} onClick={() => setTab('dataset')}>
              Dataset
            </button>
          </div>
          <div className="viewer-panel-body">
            {tab === 'annotations' &&
              (sel ? (
                <AnnotationPanel
                  key={sel.id}
                  a={sel}
                  issueNo={issueNo.get(sel.id)}
                  units={units}
                  members={members}
                  canEdit={canEdit(sel)}
                  canResolve={!!perms?.annotate && (canEdit(sel) || sel.assignee_id === user.id)}
                  canComment={!!perms?.annotate}
                  canModerate={!!perms?.publish}
                  projectId={projectId}
                  onBack={() => setSelected(null)}
                  onUpdate={(c) => update(sel, c)}
                  onEdit={() => setEditing(sel)}
                  onDelete={() => remove(sel)}
                  onGoTo={() => (sel.camera ? sceneRef.current?.setView(sel.camera) : sceneRef.current?.focus(labelAnchor(sel.type, sel.geometry.points)))}
                  onSaveView={() => sceneRef.current && update(sel, { camera: sceneRef.current.getView() }).then((ok) => ok && toast('Saved view updated.'))}
                  onMove={() => {
                    selectTool('navigate');
                    setMoving(sel.id);
                  }}
                />
              ) : (
                <AnnotationList items={items} showResolved={showResolved} setShowResolved={setShowResolved} issueNo={issueNo}
                onSelect={(id) => {
                  flown.current = null;
                  setSelected(id);
                }} canAnnotate={!!perms?.annotate && ready} onStart={(t) => selectTool(t)} units={units} />
              ))}
            {tab === 'compare' && (
              <ComparePanel
                scene={ready ? sceneRef.current : null}
                ready={ready}
                datasetId={datasetId}
                datasets={all.data?.items ?? []}
                areas={items.filter((a) => a.type === 'area' || (a.type === 'volume' && a.result?.baseMode !== 'survey'))}
                units={units}
                canSave={!!perms?.measure}
                onSaved={(a) => setAnn((l) => [...l, a])}
              />
            )}
            {tab === 'overlays' && (
              <OverlaysPanel
                datasetId={datasetId}
                items={overlayItems}
                canManage={!!overlays.data?.canManage}
                views={overlayViews}
                setView={(id, v) => setOverlayViews((all) => ({ ...all, [id]: { ...all[id], ...v } }))}
                units={units}
                onAdd={() => setAlignModal({})}
                onRealign={(o) => setAlignModal({ initial: o })}
              />
            )}
            {tab === 'dataset' && (
              <DatasetPanel
                d={ds.data!}
                ready={ready}
                onAdd={() => setAdding(true)}
                onThumb={async () => {
                  const blob = await sceneRef.current?.snapshot();
                  if (!blob) return;
                  try {
                    const f = await uploadFile(new File([blob], 'thumbnail.jpg', { type: 'image/jpeg' }), { purpose: 'drone', projectId });
                    await patch(`/api/drone/datasets/${datasetId}`, { thumbFileId: f.id });
                    qc.invalidateQueries({ queryKey: ['drone', projectId] });
                    toast('Thumbnail updated.');
                  } catch (e) {
                    toast(errMsg(e), true);
                  }
                }}
                onChanged={() => {
                  qc.invalidateQueries({ queryKey: ['drone-dataset', datasetId] });
                  qc.invalidateQueries({ queryKey: ['drone', projectId] });
                }}
                onDeleted={() => {
                  qc.invalidateQueries({ queryKey: ['drone', projectId] });
                  nav(`/projects/${projectId}/drone`);
                }}
              />
            )}
          </div>
        </aside>
      </div>

      {draft && <AnnotationModal type={draft.type} members={members} onClose={() => setDraft(null)} onSave={create} />}
      {editing && (
        <AnnotationModal
          type={editing.type}
          initial={editing}
          members={members}
          canChangeVisibility={editing.created_by === user.id}
          onClose={() => setEditing(null)}
          onSave={async (v) => {
            const ok = await update(editing, {
              title: v.title || null,
              text: v.text || null,
              color: v.color,
              ...(editing.type !== 'issue' && editing.created_by === user.id ? { visibility: v.visibility } : {}),
              ...(editing.type === 'issue' ? { assigneeId: v.assigneeId || null, dueDate: v.dueDate || null } : {}),
            });
            if (ok) setEditing(null);
          }}
        />
      )}
      {adding && <NewDatasetModal projectId={projectId} datasetId={datasetId} onClose={() => setAdding(false)} />}
      {pendingMeasure && <MeasureModal type={pendingMeasure.type} points={pendingMeasure.points} scene={sceneRef.current} units={units} onClose={() => setPendingMeasure(null)} onSave={saveMeasure} />}
      {alignModal && (
        <AlignSourceModal
          projectId={projectId}
          initial={alignModal.initial}
          onClose={() => setAlignModal(null)}
          onNext={(src) => {
            setAlignModal(null);
            selectTool('align');
            setAlign(src);
            // Hide the overlay being re-aligned so the model is visible underneath.
            if (src.overlayId) setOverlayViews((v) => ({ ...v, [src.overlayId!]: { ...v[src.overlayId!], visible: false } }));
          }}
        />
      )}
    </div>
  );
}

function NoViewable({ status, assets, canUpload, onAdd }: { status: string; assets: DatasetDetail['assets']; canUpload: boolean; onAdd: () => void }) {
  const raw = assets.filter((a) => a.kind === 'raw_image').length;
  return (
    <div style={{ display: 'grid', placeItems: 'center', height: '100%', padding: 20 }}>
      <div style={{ background: 'var(--surface)', borderRadius: 'var(--radius)', maxWidth: 520, padding: 8 }}>
        <Empty icon={<Box size={28} />} title={status === 'awaiting_processing' ? 'Waiting for processed outputs' : 'Nothing to display yet'}>
          {status === 'awaiting_processing' ? (
            <>
              This dataset has {raw} raw photo{raw === 1 ? '' : 's'}. DGC One stores photos but does not run photogrammetry. Process them in your mapping software (WebODM, Pix4D, DroneDeploy, Metashape or similar), then add the exported model (GLB/OBJ/PLY) and orthophoto here.
            </>
          ) : assets.length ? (
            'The files in this dataset are not in a format the browser can display (GLB/glTF, OBJ, PLY or PNG/JPEG orthophoto). They can be downloaded from the Dataset tab.'
          ) : (
            'No files have been added to this dataset.'
          )}
          {canUpload && (
            <div style={{ marginTop: 10 }}>
              <button className="btn btn-primary" onClick={onAdd}>
                <Plus size={15} /> Add files
              </button>
            </div>
          )}
        </Empty>
      </div>
    </div>
  );
}

function AnnotationList({
  items,
  showResolved,
  setShowResolved,
  issueNo,
  onSelect,
  canAnnotate,
  onStart,
  units,
}: {
  units: Units;
  items: Annotation[];
  showResolved: boolean;
  setShowResolved: (v: boolean) => void;
  issueNo: Map<string, number>;
  onSelect: (id: string) => void;
  canAnnotate: boolean;
  onStart: (t: AnnType) => void;
}) {
  const [filter, setFilter] = useState<'all' | 'measure' | AnnType>('all');
  const list = items.filter((a) => (showResolved || a.status === 'open') && (filter === 'all' || a.type === filter || (filter === 'measure' && isMeasure(a.type))));
  return (
    <div>
      <div className="row" style={{ padding: 8, gap: 6, flexWrap: 'wrap' }}>
        <select className="input input-sm" value={filter} onChange={(e) => setFilter(e.target.value as 'all' | AnnType)} aria-label="Type">
          <option value="all">All types</option>
          <option value="issue">Issues</option>
          <option value="pin">Notes</option>
          <option value="label">Labels</option>
          <option value="measure">Measurements</option>
        </select>
        <label className="row small" style={{ gap: 4 }}>
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Show resolved
        </label>
      </div>
      {!list.length ? (
        <div className="muted small" style={{ padding: 12 }}>
          {items.length ? 'No annotations match the filter.' : 'No annotations yet.'}
          {canAnnotate && (
            <div className="row" style={{ marginTop: 8, gap: 6 }}>
              <button className="btn btn-sm" onClick={() => onStart('pin')}>
                <MapPin size={14} /> Add a note
              </button>
              <button className="btn btn-sm" onClick={() => onStart('issue')}>
                <TriangleAlert size={14} /> Report an issue
              </button>
            </div>
          )}
        </div>
      ) : (
        <ul className="list">
          {list.map((a) => (
            <li key={a.id} style={{ cursor: 'pointer' }} onClick={() => onSelect(a.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onSelect(a.id)}>
              <span className="drone-list-dot" style={{ background: a.color }}>
                {a.type === 'issue' ? issueNo.get(a.id) : ''}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="truncate" style={{ fontWeight: 500, textDecoration: a.status === 'resolved' ? 'line-through' : undefined }}>
                  {a.title ?? a.text ?? TYPE_LABEL[a.type]}
                </div>
                <div className="small muted">
                  {isMeasure(a.type) ? `${measureLabel(a.type, a.result, units)} · ` : ''}
                  {TYPE_LABEL[a.type]} · {a.created_by_name} · {timeAgo(a.created_at)}
                  {a.assignee_name ? ` · → ${a.assignee_name}` : ''}
                  {a.comment_count ? ` · ${a.comment_count} comment${a.comment_count === 1 ? '' : 's'}` : ''}
                </div>
              </div>
              {a.visibility === 'private' && <Badge>Private</Badge>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AnnotationPanel({
  a,
  issueNo,
  units,
  members,
  canEdit,
  canResolve,
  canComment,
  canModerate,
  projectId,
  onBack,
  onUpdate,
  onEdit,
  onDelete,
  onGoTo,
  onSaveView,
  onMove,
}: {
  a: Annotation;
  issueNo?: number;
  units: Units;
  members: ProjectDetail['members'];
  canEdit: boolean;
  canResolve: boolean;
  canComment: boolean;
  canModerate: boolean;
  projectId: string;
  onBack: () => void;
  onUpdate: (c: Record<string, unknown>) => Promise<boolean>;
  onEdit: () => void;
  onDelete: () => void;
  onGoTo: () => void;
  onSaveView: () => void;
  onMove: () => void;
}) {
  const user = useUser();
  const toast = useToast();
  const qc = useQueryClient();
  const comments = useQuery({ queryKey: ['drone-comments', a.id], queryFn: () => get<{ items: Comment[] }>(`/api/drone/annotations/${a.id}/comments`) });
  const [body, setBody] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [posting, setPosting] = useState(false);
  const p = a.geometry.points[0];
  return (
    <div>
      <div className="row" style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', gap: 6 }}>
        <button className="btn btn-sm btn-ghost" onClick={onBack}>
          <ArrowLeft size={14} /> All
        </button>
        <div style={{ flex: 1 }} />
        <button className="btn btn-sm" onClick={onGoTo} title={a.camera ? 'Return to the saved camera view' : 'Centre on this annotation'}>
          <Crosshair size={14} /> Go to
        </button>
      </div>
      <div className="stack" style={{ padding: 12, gap: 10 }}>
        <div>
          <div className="row" style={{ gap: 6 }}>
            <span className="drone-list-dot" style={{ background: a.color }}>
              {a.type === 'issue' ? issueNo : ''}
            </span>
            <strong style={{ flex: 1 }}>{a.title ?? TYPE_LABEL[a.type]}</strong>
            {a.status === 'resolved' && <Badge tone="ok">Resolved</Badge>}
            {a.visibility === 'private' && <Badge>Private</Badge>}
          </div>
          <div className="small muted" style={{ marginTop: 2 }}>
            {TYPE_LABEL[a.type]} by {a.created_by_name}, {timeAgo(a.created_at)}
          </div>
        </div>
        {a.text && <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{a.text}</p>}
        {isMeasure(a.type) && <MeasureSummary type={a.type} r={a.result} units={units} />}
        {a.type === 'issue' && (
          <div className="form-grid">
            <Field label="Assigned to">
              {canEdit ? (
                <select className="input input-sm" value={a.assignee_id ?? ''} onChange={(e) => void onUpdate({ assigneeId: e.target.value || null })}>
                  <option value="">Unassigned</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              ) : (
                <div>{a.assignee_name ?? 'Unassigned'}</div>
              )}
            </Field>
            <Field label="Due">
              {canEdit ? <input className="input input-sm" type="date" value={a.due_date ?? ''} onChange={(e) => void onUpdate({ dueDate: e.target.value || null })} /> : <div>{fmtDate(a.due_date)}</div>}
            </Field>
          </div>
        )}
        {!isMeasure(a.type) && (
          <div className="small muted">
            Location: X {fmtLen(p[0], units)}, Y {fmtLen(p[2], units)}, elevation {fmtLen(p[1], units)} (model coordinates)
          </div>
        )}
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {canResolve && !isMeasure(a.type) && (
            <button className="btn btn-sm" onClick={() => void onUpdate({ status: a.status === 'open' ? 'resolved' : 'open' })}>
              {a.status === 'open' ? 'Mark resolved' : 'Reopen'}
            </button>
          )}
          {canEdit && (
            <>
              <button className="btn btn-sm" onClick={onEdit}>
                Edit
              </button>
              {!isMeasure(a.type) && (
                <button className="btn btn-sm" onClick={onMove} title="Pick a new location on the model">
                  <Move size={14} /> Move
                </button>
              )}
              <button className="btn btn-sm" onClick={onSaveView} title="Save the current camera position as this annotation's view">
                <Camera size={14} /> Save view
              </button>
              <button className="btn btn-sm btn-danger" onClick={onDelete}>
                Delete
              </button>
            </>
          )}
        </div>
      </div>
      <div style={{ borderTop: '1px solid var(--border)' }}>
        <div className="label" style={{ padding: '10px 12px 0' }}>
          Comments
        </div>
        {comments.isLoading && <Loading />}
        <ul className="list">
          {comments.data?.items.map((c) => (
            <li key={c.id}>
              <Avatar name={c.author_name} url={c.author_photo} size={24} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="small">
                  <strong>{c.author_name}</strong> <span className="muted">{timeAgo(c.created_at)}</span>
                </div>
                <div style={{ whiteSpace: 'pre-wrap' }}>{c.body}</div>
                {c.file_id && (
                  <a href={fileUrl(c.file_id)} target="_blank" rel="noreferrer">
                    <img src={`/api/files/${c.file_id}/thumb`} alt="Attached photo" style={{ maxWidth: '100%', maxHeight: 160, marginTop: 4, borderRadius: 3, border: '1px solid var(--border)' }} onError={(e) => ((e.target as HTMLImageElement).style.display = 'none')} />
                    <div className="small">View attachment</div>
                  </a>
                )}
              </div>
              {(c.created_by === user.id || canModerate) && (
                <button
                  className="btn btn-sm btn-ghost btn-icon"
                  aria-label="Delete comment"
                  onClick={async () => {
                    await del(`/api/drone/comments/${c.id}`).catch((e) => toast(errMsg(e), true));
                    qc.invalidateQueries({ queryKey: ['drone-comments', a.id] });
                  }}
                >
                  ✕
                </button>
              )}
            </li>
          ))}
        </ul>
        {canComment && (
          <form
            className="stack"
            style={{ padding: 12, gap: 6 }}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!body.trim() && !photo) return;
              setPosting(true);
              try {
                let fileId: string | null = null;
                if (photo) {
                  const f = await uploadFile(photo, { purpose: 'attachment', projectId });
                  if (photo.type.startsWith('image/')) await attachImagePreviews(f.id, photo, { thumb: 400, preview: 1600 }).catch(() => {});
                  fileId = f.id;
                }
                await post(`/api/drone/annotations/${a.id}/comments`, { body: body.trim() || 'Photo', fileId, clientId: CLIENT_ID });
                setBody('');
                setPhoto(null);
                qc.invalidateQueries({ queryKey: ['drone-comments', a.id] });
                qc.setQueryData<{ items: Annotation[] }>(['drone-ann', a.dataset_id], (d) => d && { items: d.items.map((x) => (x.id === a.id ? { ...x, comment_count: x.comment_count + 1 } : x)) });
              } catch (err) {
                toast(errMsg(err), true);
              }
              setPosting(false);
            }}
          >
            <textarea className="input" placeholder="Add a comment" value={body} onChange={(e) => setBody(e.target.value)} rows={2} maxLength={4000} />
            <div className="row">
              <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                <ImageIcon size={14} /> {photo ? photo.name.slice(0, 18) : 'Photo'}
                <input type="file" hidden accept="image/*,.pdf" capture="environment" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
              </label>
              <div style={{ flex: 1 }} />
              <button className="btn btn-sm btn-primary" disabled={posting || (!body.trim() && !photo)}>
                {posting ? 'Posting…' : 'Post'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

interface AnnForm {
  title: string;
  text: string;
  color: string;
  visibility: 'private' | 'shared';
  assigneeId: string;
  dueDate: string;
}

function AnnotationModal({ type, initial, members, canChangeVisibility = true, onClose, onSave }: { type: string; initial?: Annotation; members: ProjectDetail['members']; canChangeVisibility?: boolean; onClose: () => void; onSave: (v: AnnForm) => Promise<void> | void }) {
  const [v, setV] = useState<AnnForm>({
    title: initial?.title ?? '',
    text: initial?.text ?? '',
    color: initial?.color ?? (type === 'issue' ? '#c0392b' : type === 'label' ? '#1f7a3a' : '#1f5fbf'),
    visibility: initial?.visibility ?? 'shared',
    assigneeId: initial?.assignee_id ?? '',
    dueDate: initial?.due_date ?? '',
  });
  const [busy, setBusy] = useState(false);
  const valid = type === 'label' ? !!v.title.trim() : !!(v.title.trim() || v.text.trim());
  return (
    <Modal
      title={`${initial ? 'Edit' : 'New'} ${TYPE_LABEL[type].toLowerCase()}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || !valid}
            onClick={async () => {
              setBusy(true);
              await onSave(v);
              setBusy(false);
            }}
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={type === 'label' ? 'Label text' : 'Title'} full>
          <input className="input" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} maxLength={200} autoFocus />
        </Field>
        {type !== 'label' && (
          <Field label="Description" full>
            <textarea className="input" rows={3} value={v.text} onChange={(e) => setV({ ...v, text: e.target.value })} maxLength={4000} />
          </Field>
        )}
        {type === 'issue' && (
          <>
            <Field label="Assign to">
              <select className="input" value={v.assigneeId} onChange={(e) => setV({ ...v, assigneeId: e.target.value })}>
                <option value="">Unassigned</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Due date">
              <input className="input" type="date" value={v.dueDate} onChange={(e) => setV({ ...v, dueDate: e.target.value })} />
            </Field>
          </>
        )}
        <Field label="Colour">
          <div className="row" style={{ gap: 4 }}>
            {COLORS.map((c) => (
              <button key={c} type="button" className={`swatch ${v.color === c ? 'active' : ''}`} style={{ background: c }} onClick={() => setV({ ...v, color: c })} aria-label={`Colour ${c}`} />
            ))}
          </div>
        </Field>
        {type !== 'issue' && (
          <Field label="Visible to" hint="Private notes are only visible to you.">
            <select className="input" value={v.visibility} onChange={(e) => setV({ ...v, visibility: e.target.value as 'private' | 'shared' })} disabled={!!initial && !canChangeVisibility}>
              <option value="shared">Project team</option>
              <option value="private">Only me</option>
            </select>
          </Field>
        )}
        {!initial && <div className="small muted full">The current camera position is saved with it, so others can jump to the same view.</div>}
      </div>
    </Modal>
  );
}

function DatasetPanel({ d, ready, onAdd, onThumb, onChanged, onDeleted }: { d: DatasetDetail; ready: boolean; onAdd: () => void; onThumb: () => void; onChanged: () => void; onDeleted: () => void }) {
  const toast = useToast();
  const { dataset: x, assets, permissions: p } = d;
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      if (ok) toast(ok);
      onChanged();
    } catch (e) {
      toast(errMsg(e), true);
    }
    setBusy(false);
  };
  const raw = assets.filter((a) => a.kind === 'raw_image');
  const outputs = assets.filter((a) => a.kind !== 'raw_image');
  return (
    <div className="stack" style={{ padding: 12, gap: 12 }}>
      <div>
        <strong>{x.name}</strong>
        <div className="small muted">
          Flown {fmtDate(x.captured_on)}
          {x.pilot_name ? ` by ${x.pilot_name}` : ''}
          {x.aircraft ? ` · ${x.aircraft}` : ''}
        </div>
        {x.description && <p className="small" style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap' }}>{x.description}</p>}
        <div className="small muted" style={{ marginTop: 4 }}>
          {x.published ? `Published ${fmtDate(x.published_at)}${x.published_by_name ? ` by ${x.published_by_name}` : ''}` : 'Not published — only uploaders and publishers can see it.'}
        </div>
        {x.georef && (
          <div className="small muted">
            Georeference: {x.georef.lat.toFixed(5)}, {x.georef.lon.toFixed(5)}
          </div>
        )}
      </div>
      {(p.publish || p.upload) && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {p.publish && (
            <button className={`btn btn-sm ${x.published ? '' : 'btn-primary'}`} disabled={busy || (!x.published && x.status !== 'ready')} title={!x.published && x.status !== 'ready' ? 'Add a processed model, orthophoto or point cloud first' : undefined} onClick={() => run(() => post(`/api/drone/datasets/${x.id}/publish`, { published: !x.published }), x.published ? 'Unpublished.' : 'Published. Project members were notified.')}>
              {x.published ? 'Unpublish' : 'Publish to project'}
            </button>
          )}
          {p.upload && (
            <button className="btn btn-sm" onClick={onAdd} disabled={busy}>
              <Plus size={14} /> Add files
            </button>
          )}
          {p.upload && (
            <button className="btn btn-sm" onClick={onThumb} disabled={busy || !ready} title="Use the current 3D view as the dataset thumbnail">
              <Camera size={14} /> Set thumbnail
            </button>
          )}
          {p.publish && (
            <button
              className="btn btn-sm btn-danger"
              disabled={busy}
              onClick={async () => {
                if (!confirm(`Delete "${x.name}"? Its annotations will no longer be available.`)) return;
                try {
                  await del(`/api/drone/datasets/${x.id}`);
                  toast('Dataset deleted.');
                  onDeleted();
                } catch (e) {
                  toast(errMsg(e), true);
                }
              }}
            >
              Delete
            </button>
          )}
        </div>
      )}
      <div>
        <div className="label">Files</div>
        <AssetList items={outputs} canRemove={p.upload} onRemove={(id) => run(() => del(`/api/drone/datasets/${x.id}/assets/${id}`))} />
        {raw.length > 0 && (
          <details style={{ marginTop: 6 }}>
            <summary className="small">
              {raw.length} raw photo{raw.length === 1 ? '' : 's'} ({fmtBytes(raw.reduce((s, a) => s + a.size_bytes, 0))})
            </summary>
            <AssetList items={raw} canRemove={p.upload} onRemove={(id) => run(() => del(`/api/drone/datasets/${x.id}/assets/${id}`))} />
          </details>
        )}
      </div>
      <div className="small muted">
        Measurements here are in the model's own units (metres for glTF). Accuracy depends on the processing and ground control used to create the model; verify critical dimensions in the field.
      </div>
    </div>
  );
}

function AssetList({ items, canRemove, onRemove }: { items: DatasetDetail['assets']; canRemove: boolean; onRemove: (id: string) => void }) {
  if (!items.length) return <div className="small muted">None</div>;
  return (
    <ul className="list" style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)' }}>
      {items.map((a) => (
        <li key={a.id} style={{ alignItems: 'center' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="truncate small" title={a.original_name}>
              {a.original_name}
            </div>
            <div className="small muted">
              {KIND_LABELS[a.kind]} · {fmtBytes(a.size_bytes)}
              {!isViewable(a) && a.kind !== 'raw_image' ? ' · download only' : ''}
              {a.scan_status === 'infected' ? ' · blocked by malware scan' : ''}
            </div>
          </div>
          <a className="btn btn-sm btn-ghost btn-icon" href={fileUrl(a.file_id, true)} title="Download" aria-label={`Download ${a.original_name}`}>
            <Download size={14} />
          </a>
          {canRemove && (
            <button
              className="btn btn-sm btn-ghost btn-icon"
              title="Remove from dataset"
              aria-label={`Remove ${a.original_name}`}
              onClick={() => confirm(`Remove ${a.original_name} from this dataset?`) && onRemove(a.id)}
            >
              ✕
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
