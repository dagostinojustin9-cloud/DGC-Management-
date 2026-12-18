import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Circle,
  Cloud,
  Columns2,
  Download,
  Eye,
  EyeOff,
  Hand,
  Hash,
  Highlighter,
  Image as ImageIcon,
  Layers,
  Link2,
  Lock,
  Maximize,
  MessageSquare,
  Minus,
  MousePointer2,
  PanelRight,
  PenLine,
  Pentagon,
  Printer,
  Redo2,
  Ruler,
  Square,
  SquareDashed,
  Stamp,
  TriangleAlert,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, del, get, patch, post, put } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { CLIENT_ID, useRoom } from '../../lib/collab';
import { fmtDate, fmtDateTime, timeAgo } from '../../lib/format';
import { uploadFile, attachImagePreviews, fileUrl } from '../../lib/upload';
import { Avatar, Badge, Empty, ErrorBox, Field, Loading, Modal, Spinner, errMsg, useToast } from '../../components/ui';
import { usePeople } from '../projects/ProjectForm';
import { exportSheetWithMarkups } from './export';
import {
  COLORS,
  DEFAULT_STYLE,
  FREEHAND_TYPES,
  HitArea,
  MULTI_POINT_TYPES,
  MarkupShape,
  PIN_TYPES,
  STAMPS,
  TYPE_LABELS,
  dist,
  markupBounds,
  measurementText,
  round,
  simplify,
  type Markup,
  type MarkupStyle,
  type MarkupType,
  type Pt,
  type Scale,
  type StampKind,
} from './markups';
import { loadPdf, pageSize, type PDFPageProxy } from './pdf';
import { PdfLayer, type CompareMode, type View } from './PdfLayer';
import type { SheetSummary } from './DrawingsTab';

export interface Revision {
  id: string;
  revision: string;
  revision_date: string | null;
  description: string | null;
  file_id: string;
  page_index: number;
  page_width: number;
  page_height: number;
  thumb_file_id: string | null;
  status: 'pending' | 'current' | 'superseded' | 'rejected';
  scale_units_per_point: number | null;
  scale_unit: string | null;
  scale_label: string | null;
  created_at: string;
  decided_at: string | null;
  decision_note: string | null;
  uploaded_by_name: string | null;
  decided_by_name: string | null;
  markup_count: number;
}
interface SheetData {
  sheet: { id: string; project_id: string; number: string; title: string; discipline: string; current_revision_id: string | null; set_name: string | null };
  revisions: Revision[];
  permissions: { upload: boolean; approveRevisions: boolean; markup: boolean; approveMarkups: boolean };
}

type Tool = 'select' | 'pan' | 'calibrate' | MarkupType;

const TOOLS: { key: Tool; label: string; icon: LucideIcon; shortcut?: string; group: number; needsMarkup?: boolean }[] = [
  { key: 'select', label: 'Select', icon: MousePointer2, shortcut: 'V', group: 0 },
  { key: 'pan', label: 'Pan', icon: Hand, shortcut: 'H', group: 0 },
  { key: 'pen', label: 'Pen', icon: PenLine, shortcut: 'P', group: 1, needsMarkup: true },
  { key: 'highlighter', label: 'Highlighter', icon: Highlighter, group: 1, needsMarkup: true },
  { key: 'line', label: 'Line', icon: Minus, shortcut: 'L', group: 1, needsMarkup: true },
  { key: 'arrow', label: 'Arrow', icon: ArrowUpRight, shortcut: 'A', group: 1, needsMarkup: true },
  { key: 'rect', label: 'Rectangle', icon: Square, shortcut: 'R', group: 1, needsMarkup: true },
  { key: 'ellipse', label: 'Ellipse', icon: Circle, shortcut: 'E', group: 1, needsMarkup: true },
  { key: 'cloud', label: 'Revision cloud', icon: Cloud, shortcut: 'C', group: 1, needsMarkup: true },
  { key: 'polygon', label: 'Polygon (double-click to finish)', icon: Pentagon, group: 1, needsMarkup: true },
  { key: 'text', label: 'Text', icon: Type, shortcut: 'T', group: 2, needsMarkup: true },
  { key: 'callout', label: 'Callout (drag from the point to the note)', icon: MessageSquare, group: 2, needsMarkup: true },
  { key: 'stamp', label: 'Stamp', icon: Stamp, group: 2, needsMarkup: true },
  { key: 'issue', label: 'Issue pin', icon: TriangleAlert, shortcut: 'I', group: 2, needsMarkup: true },
  { key: 'photo', label: 'Photo pin', icon: ImageIcon, group: 2, needsMarkup: true },
  { key: 'link', label: 'Link to another sheet', icon: Link2, group: 2, needsMarkup: true },
  { key: 'measure_length', label: 'Measure length', icon: Ruler, shortcut: 'M', group: 3, needsMarkup: true },
  { key: 'measure_area', label: 'Measure area (double-click to finish)', icon: SquareDashed, group: 3, needsMarkup: true },
  { key: 'count', label: 'Count (Enter to finish)', icon: Hash, group: 3, needsMarkup: true },
];

const TWO_POINT: MarkupType[] = ['line', 'arrow', 'rect', 'ellipse', 'cloud', 'callout', 'measure_length', 'stamp', 'link'];
const NEEDS_DETAILS: MarkupType[] = ['text', 'callout', 'issue', 'photo', 'link'];

type Op = { kind: 'create'; m: Markup } | { kind: 'delete'; m: Markup } | { kind: 'update'; id: string; before: Partial<Markup>; after: Partial<Markup> };

interface Props {
  projectId: string;
  sheetId: string;
  sheets: SheetSummary[];
  /** When opened from a drawing document, the pages of that document (sheets is already filtered to them). */
  doc?: { key: string; name: string } | null;
}

/** Sheet numbers generated for untitled pages ("D3-P12") are internal; show "Page 12" instead. */
export function isAutoNumber(n: string) {
  return /^D\d+-P\d+$/i.test(n);
}

export function SheetViewer({ projectId, sheetId, sheets, doc }: Props) {
  const user = useUser();
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const sheetQ = useQuery({ queryKey: ['sheet', sheetId], queryFn: () => get<SheetData>(`/api/drawings/sheets/${sheetId}`) });
  const data = sheetQ.data;
  const revId = params.get('rev') ?? data?.sheet.current_revision_id ?? data?.revisions[0]?.id ?? null;
  const rev = data?.revisions.find((r) => r.id === revId) ?? null;
  const markupsQ = useQuery({
    queryKey: ['markups', revId],
    queryFn: () => get<{ items: Markup[] }>(`/api/drawings/revisions/${revId}/markups`),
    enabled: !!revId,
  });
  const markups = useMemo(() => markupsQ.data?.items ?? [], [markupsQ.data]);
  const perms = data?.permissions;
  const canMarkup = !!perms?.markup;

  // ---------------------------------------------------------- PDF page
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  useEffect(() => {
    if (!rev) return;
    let live = true;
    setPage(null);
    setPdfError(null);
    loadPdf(rev.file_id)
      .then((d) => d.getPage(rev.page_index + 1))
      .then((p) => live && setPage(p))
      .catch((e) => live && setPdfError(errMsg(e)));
    return () => {
      live = false;
    };
  }, [rev?.file_id, rev?.page_index, rev]);
  const size = useMemo(() => (page ? pageSize(page) : rev ? { width: rev.page_width, height: rev.page_height } : { width: 1, height: 1 }), [page, rev]);
  const scale: Scale = { unitsPerPoint: rev?.scale_units_per_point ?? null, unit: rev?.scale_unit ?? null };

  // ---------------------------------------------------------- compare
  const [compare, setCompare] = useState<{ revId: string; mode: CompareMode } | null>(null);
  const [comparePage, setComparePage] = useState<PDFPageProxy | null>(null);
  const [swipe, setSwipe] = useState(0.5);
  const compareRev = compare ? data?.revisions.find((r) => r.id === compare.revId) : null;
  useEffect(() => {
    if (!compareRev) return setComparePage(null);
    let live = true;
    loadPdf(compareRev.file_id)
      .then((d) => d.getPage(compareRev.page_index + 1))
      .then((p) => live && setComparePage(p))
      .catch((e) => toast(errMsg(e), true));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareRev?.id]);

  // ---------------------------------------------------------- view (zoom/pan)
  const box = useRef<HTMLDivElement>(null);
  const [boxSize, setBoxSize] = useState({ w: 800, h: 600 });
  const [view, setView] = useState<View>({ zoom: 0.3, x: 0, y: 0 });
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBoxSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, [sheetQ.isSuccess]);
  const fit = useCallback(() => {
    const z = Math.min(boxSize.w / size.width, boxSize.h / size.height) * 0.96;
    setView({ zoom: z, x: (boxSize.w - size.width * z) / 2, y: (boxSize.h - size.height * z) / 2 });
  }, [boxSize, size]);
  useEffect(() => {
    if (page && fitted.current !== `${sheetId}:${revId}` && boxSize.w > 50) {
      fitted.current = `${sheetId}:${revId}`;
      fit();
    }
  }, [page, sheetId, revId, fit, boxSize.w]);
  const zoomAt = useCallback((factor: number, cx: number, cy: number) => {
    setView((v) => {
      const z = Math.max(0.02, Math.min(40, v.zoom * factor));
      const k = z / v.zoom;
      return { zoom: z, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
    });
  }, []);
  const zoomTo = useCallback(
    (b: { x: number; y: number; w: number; h: number }) => {
      const pad = 80;
      const z = Math.min(4, Math.min(boxSize.w / (b.w + pad * 2), boxSize.h / (b.h + pad * 2)));
      setView({ zoom: z, x: boxSize.w / 2 - (b.x + b.w / 2) * z, y: boxSize.h / 2 - (b.y + b.h / 2) * z });
    },
    [boxSize],
  );

  // ---------------------------------------------------------- tools & state
  const [tool, setTool] = useState<Tool>('select');
  const [toolStyle, setToolStyle] = useState<Record<string, MarkupStyle>>({});
  const styleFor = (t: MarkupType): MarkupStyle => ({ ...DEFAULT_STYLE[t], ...toolStyle[t] });
  const [stampKind, setStampKind] = useState<StampKind>('approved');
  const [privateMode, setPrivateMode] = useState(false);
  const [draft, setDraft] = useState<{ type: MarkupType; points: Pt[] } | null>(null);
  const [selected, setSelected] = useState<string | null>(params.get('markup'));
  const [edit, setEdit] = useState<{ id: string; points: Pt[] } | null>(null);
  const [details, setDetails] = useState<{ type: MarkupType; points: Pt[] } | null>(null);
  const [calibrate, setCalibrate] = useState<Pt[] | null>(null);
  const [hidden, setHidden] = useState<{ all: boolean; types: Set<string>; authors: Set<string> }>({ all: false, types: new Set(), authors: new Set() });
  const [panel, setPanel] = useState<'markups' | 'revisions' | 'layers'>('markups');
  const [showSheets, setShowSheets] = useState(() => !!doc && sheets.length > 1 && window.innerWidth > 900);
  const href = (id: string) => `/projects/${projectId}/drawings/${id}${doc ? `?doc=${encodeURIComponent(doc.key)}` : ''}`;
  const [panelOpen, setPanelOpen] = useState(() => window.innerWidth > 900);
  useEffect(() => {
    if (selected && window.innerWidth <= 900) setPanelOpen(true);
  }, [selected]);
  const [busy, setBusy] = useState(false);
  const undoStack = useRef<Op[]>([]);
  const redoStack = useRef<Op[]>([]);
  const [, force] = useState(0);
  const isCurrentRev = rev?.status === 'current';

  // Deep link to a markup (?markup=)
  const deepLinked = useRef(false);
  useEffect(() => {
    const id = params.get('markup');
    if (!id || deepLinked.current || !markups.length || !page) return;
    const m = markups.find((x) => x.id === id);
    if (m) {
      deepLinked.current = true;
      setSelected(id);
      zoomTo(markupBounds(m, view.zoom));
    }
  }, [markups, page, params, zoomTo, view.zoom]);

  // ---------------------------------------------------------- real-time
  const { presence, connected } = useRoom(`sheet:${sheetId}`, (e) => {
    if ((e.clientId as string | undefined) === CLIENT_ID) return;
    if (e.type === 'markups.changed' || e.type === 'reconnect') qc.invalidateQueries({ queryKey: ['markups', revId] });
    if (e.type === 'comments.changed') {
      qc.invalidateQueries({ queryKey: ['markup-comments', e.markupId] });
      qc.invalidateQueries({ queryKey: ['markups', revId] });
    }
    if (e.type === 'revisions.changed' || e.type === 'reconnect') qc.invalidateQueries({ queryKey: ['sheet', sheetId] });
  });

  // ---------------------------------------------------------- persistence helpers
  const setList = (fn: (l: Markup[]) => Markup[]) => qc.setQueryData<{ items: Markup[] }>(['markups', revId], (d) => ({ items: fn(d?.items ?? []) }));

  async function createMarkup(input: Partial<Markup> & { type: MarkupType; geometry: { points: Pt[] } }, record = true): Promise<Markup | null> {
    if (!rev) return null;
    const tempId = `tmp_${Math.random().toString(36).slice(2)}`;
    const temp: Markup = {
      id: tempId,
      sheet_id: sheetId,
      revision_id: rev.id,
      type: input.type,
      geometry: input.geometry,
      style: input.style ?? {},
      text: input.text ?? null,
      visibility: input.visibility ?? 'shared',
      status: 'open',
      assignee_id: input.assignee_id ?? null,
      assignee_name: null,
      due_date: input.due_date ?? null,
      link_sheet_id: input.link_sheet_id ?? null,
      link_sheet_number: sheets.find((s) => s.id === input.link_sheet_id)?.number ?? null,
      approved_by_name: null,
      approved_at: null,
      carried_from: null,
      version: 1,
      created_by: user.id,
      created_by_name: user.name,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      comment_count: 0,
      pending: true,
    };
    setList((l) => [...l, temp]);
    try {
      const r = await post<{ item: Markup }>(`/api/drawings/revisions/${rev.id}/markups`, {
        type: input.type,
        geometry: input.geometry,
        style: input.style,
        text: input.text ?? null,
        visibility: input.visibility ?? 'shared',
        assigneeId: input.assignee_id ?? null,
        dueDate: input.due_date ?? null,
        linkSheetId: input.link_sheet_id ?? null,
        clientId: CLIENT_ID,
      });
      setList((l) => l.map((m) => (m.id === tempId ? r.item : m)));
      if (record) {
        undoStack.current.push({ kind: 'create', m: r.item });
        redoStack.current = [];
        force((n) => n + 1);
      }
      return r.item;
    } catch (e) {
      setList((l) => l.filter((m) => m.id !== tempId));
      toast(errMsg(e), true);
      return null;
    }
  }

  async function updateMarkup(m: Markup, changes: Partial<Markup>, record = true): Promise<boolean> {
    const before: Partial<Markup> = {};
    for (const k of Object.keys(changes) as (keyof Markup)[]) (before as Record<string, unknown>)[k] = m[k];
    setList((l) => l.map((x) => (x.id === m.id ? { ...x, ...changes } : x)));
    try {
      const body: Record<string, unknown> = { version: m.version, clientId: CLIENT_ID };
      if (changes.geometry) body.geometry = changes.geometry;
      if (changes.style) body.style = changes.style;
      if ('text' in changes) body.text = changes.text;
      if (changes.visibility) body.visibility = changes.visibility;
      if (changes.status) body.status = changes.status;
      if ('assignee_id' in changes) body.assigneeId = changes.assignee_id;
      if ('due_date' in changes) body.dueDate = changes.due_date;
      if ('link_sheet_id' in changes) body.linkSheetId = changes.link_sheet_id;
      const r = await patch<{ item: Markup }>(`/api/drawings/markups/${m.id}`, body);
      setList((l) => l.map((x) => (x.id === m.id ? r.item : x)));
      if (record) {
        undoStack.current.push({ kind: 'update', id: m.id, before, after: changes });
        redoStack.current = [];
        force((n) => n + 1);
      }
      return true;
    } catch (e) {
      qc.invalidateQueries({ queryKey: ['markups', revId] });
      toast(e instanceof ApiError && e.status === 409 ? 'Someone else changed this markup. Showing the latest version.' : errMsg(e), true);
      return false;
    }
  }

  async function deleteMarkup(m: Markup, record = true) {
    setList((l) => l.filter((x) => x.id !== m.id));
    if (selected === m.id) setSelected(null);
    try {
      await del(`/api/drawings/markups/${m.id}?clientId=${CLIENT_ID}`);
      if (record) {
        undoStack.current.push({ kind: 'delete', m });
        redoStack.current = [];
        force((n) => n + 1);
      }
    } catch (e) {
      qc.invalidateQueries({ queryKey: ['markups', revId] });
      toast(errMsg(e), true);
    }
  }

  const latest = (id: string) => (qc.getQueryData<{ items: Markup[] }>(['markups', revId])?.items ?? []).find((x) => x.id === id);

  async function undo() {
    const op = undoStack.current.pop();
    if (!op) return;
    if (op.kind === 'create') {
      const m = latest(op.m.id);
      if (m) await deleteMarkup(m, false);
      redoStack.current.push(op);
    } else if (op.kind === 'delete') {
      const re = await createMarkup({ ...op.m }, false);
      if (re) {
        rewriteIds(op.m.id, re.id);
        redoStack.current.push({ kind: 'delete', m: re });
      }
    } else {
      const m = latest(op.id);
      if (m && (await updateMarkup(m, op.before, false))) redoStack.current.push(op);
    }
    force((n) => n + 1);
  }
  async function redo() {
    const op = redoStack.current.pop();
    if (!op) return;
    if (op.kind === 'create') {
      const re = await createMarkup({ ...op.m }, false);
      if (re) {
        rewriteIds(op.m.id, re.id);
        undoStack.current.push({ kind: 'create', m: re });
      }
    } else if (op.kind === 'delete') {
      const m = latest(op.m.id);
      if (m) await deleteMarkup(m, false);
      undoStack.current.push(op);
    } else {
      const m = latest(op.id);
      if (m && (await updateMarkup(m, op.after, false))) undoStack.current.push(op);
    }
    force((n) => n + 1);
  }
  // A re-created markup has a new id; keep older history entries pointing at it.
  function rewriteIds(from: string, to: string) {
    for (const st of [undoStack.current, redoStack.current])
      for (const op of st) {
        if (op.kind === 'update' && op.id === from) op.id = to;
        if ((op.kind === 'create' || op.kind === 'delete') && op.m.id === from) op.m = { ...op.m, id: to };
      }
  }

  // ---------------------------------------------------------- pointer handling
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<
    | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
    | { kind: 'pinch'; d: number; cx: number; cy: number; zoom: number; vx: number; vy: number }
    | { kind: 'draw' }
    | { kind: 'move'; id: string; start: Pt; orig: Pt[]; moved: boolean }
    | { kind: 'handle'; id: string; index: number; orig: Pt[] }
    | null
  >(null);
  const spaceDown = useRef(false);

  const toPage = (e: { clientX: number; clientY: number }): Pt => {
    const r = box.current!.getBoundingClientRect();
    return [round((e.clientX - r.left - view.x) / view.zoom), round((e.clientY - r.top - view.y) / view.zoom)];
  };
  const local = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const editable = (m: Markup) => canMarkup && (m.created_by === user.id || !!perms?.approveMarkups) && (!m.approved_at || !!perms?.approveMarkups) && !m.pending;

  function onPointerDown(e: RPointerEvent<SVGSVGElement>) {
    if (!page) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    if (pointers.current.size === 2) {
      // Pinch-zoom with two fingers; cancels any drawing in progress.
      const [a, b] = [...pointers.current.values()];
      gesture.current = { kind: 'pinch', d: Math.hypot(b.x - a.x, b.y - a.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, zoom: view.zoom, vx: view.x, vy: view.y };
      if (draft && !MULTI_POINT_TYPES.includes(draft.type)) setDraft(null);
      return;
    }
    const p = local(e);
    const pt = toPage(e);
    const panTool = tool === 'pan' || e.button === 1 || spaceDown.current;
    if (panTool) {
      gesture.current = { kind: 'pan', sx: p.x, sy: p.y, vx: view.x, vy: view.y };
      return;
    }
    if (tool === 'select') {
      const target = (e.target as Element).closest('[data-mid],[data-handle]');
      const handle = target?.getAttribute('data-handle');
      if (handle && selected) {
        const m = markups.find((x) => x.id === selected);
        if (m && editable(m)) {
          gesture.current = { kind: 'handle', id: m.id, index: Number(handle), orig: m.geometry.points };
          return;
        }
      }
      const id = target?.getAttribute('data-mid');
      if (id) {
        setSelected(id);
        const m = markups.find((x) => x.id === id);
        if (m && editable(m)) gesture.current = { kind: 'move', id, start: pt, orig: m.geometry.points, moved: false };
        return;
      }
      setSelected(null);
      gesture.current = { kind: 'pan', sx: p.x, sy: p.y, vx: view.x, vy: view.y };
      return;
    }
    if (tool === 'calibrate') {
      const pts = [...(calibrate ?? []), pt];
      setCalibrate(pts);
      return;
    }
    if (!canMarkup) return;
    const type = tool as MarkupType;
    if (PIN_TYPES.includes(type) || type === 'text') {
      setDetails({ type, points: [pt] });
      return;
    }
    if (MULTI_POINT_TYPES.includes(type)) {
      if (type === 'count') setDraft((d) => (d && d.type === 'count' ? { type, points: [...d.points, pt] } : { type, points: [pt] }));
      else setDraft((d) => (d && d.type === type ? { type, points: [...d.points.slice(0, -1), pt, pt] } : { type, points: [pt, pt] }));
      return;
    }
    if (type === 'stamp') {
      const w = 220 / Math.max(view.zoom, 0.2) / 2;
      const hgt = w * 0.32;
      void createMarkup({ type, geometry: { points: [[pt[0] - w / 2, pt[1] - hgt / 2], [pt[0] + w / 2, pt[1] + hgt / 2]].map(([x, y]) => [round(x), round(y)] as Pt) }, style: { stamp: stampKind }, visibility: privateMode ? 'private' : 'shared' });
      return;
    }
    gesture.current = { kind: 'draw' };
    setDraft({ type, points: [pt, pt] });
  }

  function onPointerMove(e: RPointerEvent<SVGSVGElement>) {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, local(e));
    const g = gesture.current;
    if (g?.kind === 'pinch' && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      const z = Math.max(0.02, Math.min(40, (g.zoom * d) / g.d));
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const k = z / g.zoom;
      setView({ zoom: z, x: cx - (g.cx - g.vx) * k, y: cy - (g.cy - g.vy) * k });
      return;
    }
    if (g?.kind === 'pan') {
      const p = local(e);
      setView((v) => ({ ...v, x: g.vx + p.x - g.sx, y: g.vy + p.y - g.sy }));
      return;
    }
    const pt = toPage(e);
    if (g?.kind === 'move') {
      const dx = pt[0] - g.start[0];
      const dy = pt[1] - g.start[1];
      if (!g.moved && Math.hypot(dx, dy) * view.zoom < 3) return;
      g.moved = true;
      setEdit({ id: g.id, points: g.orig.map(([x, y]) => [round(x + dx), round(y + dy)] as Pt) });
      return;
    }
    if (g?.kind === 'handle') {
      setEdit({ id: g.id, points: g.orig.map((p, i) => (i === g.index ? pt : p)) });
      return;
    }
    if (draft) {
      if (FREEHAND_TYPES.includes(draft.type) && g?.kind === 'draw') setDraft({ ...draft, points: [...draft.points, pt] });
      else if (TWO_POINT.includes(draft.type) && g?.kind === 'draw') setDraft({ ...draft, points: [draft.points[0], pt] });
      else if (MULTI_POINT_TYPES.includes(draft.type) && draft.type !== 'count') setDraft({ ...draft, points: [...draft.points.slice(0, -1), pt] });
    }
  }

  async function onPointerUp(e: RPointerEvent<SVGSVGElement>) {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (pointers.current.size > 0) return;
    gesture.current = null;
    if ((g?.kind === 'move' && g.moved) || g?.kind === 'handle') {
      const m = markups.find((x) => x.id === g.id);
      const pts = edit?.id === g.id ? edit.points : null;
      setEdit(null);
      if (m && pts) await updateMarkup(m, { geometry: { ...m.geometry, points: pts } });
      return;
    }
    if (g?.kind === 'draw' && draft) {
      const d = draft;
      setDraft(null);
      let pts = d.points;
      if (FREEHAND_TYPES.includes(d.type)) pts = simplify(pts, 0.8 / view.zoom);
      if (pts.length < 2 || dist(pts[0], pts[pts.length - 1]) * view.zoom < 4) {
        if (!FREEHAND_TYPES.includes(d.type)) return; // ignore accidental clicks
      }
      if (NEEDS_DETAILS.includes(d.type)) {
        setDetails({ type: d.type, points: pts });
        return;
      }
      await createMarkup({ type: d.type, geometry: { points: pts }, style: styleFor(d.type), visibility: privateMode ? 'private' : 'shared' });
    }
  }

  async function finishMulti() {
    if (!draft || !MULTI_POINT_TYPES.includes(draft.type)) return;
    const pts = draft.type === 'count' ? draft.points : draft.points.slice(0, -1);
    const d = draft;
    setDraft(null);
    if ((d.type === 'count' && pts.length >= 1) || pts.length >= 3)
      await createMarkup({ type: d.type, geometry: { points: dedupe(pts), closed: d.type !== 'count' }, style: styleFor(d.type), visibility: privateMode ? 'private' : 'shared' });
  }

  function onWheel(e: React.WheelEvent) {
    const p = local(e);
    if (e.ctrlKey || e.metaKey || !e.shiftKey) {
      zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), p.x, p.y);
    } else {
      setView((v) => ({ ...v, x: v.x - e.deltaX - e.deltaY, y: v.y }));
    }
  }
  // Prevent page scroll / browser zoom while the wheel is over the sheet.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const h = (e: WheelEvent) => e.preventDefault();
    el.addEventListener('wheel', h, { passive: false });
    return () => el.removeEventListener('wheel', h);
  }, [sheetQ.isSuccess]);

  // ---------------------------------------------------------- keyboard
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]')) return;
      if (e.key === ' ') {
        spaceDown.current = true;
        e.preventDefault();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) void redo();
        else void undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        void redo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') {
        setDraft(null);
        setCalibrate(null);
        setSelected(null);
        setTool('select');
        return;
      }
      if (e.key === 'Enter') return void finishMulti();
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
        const m = markups.find((x) => x.id === selected);
        if (m && editable(m)) void deleteMarkup(m);
        return;
      }
      if (e.key === '+' || e.key === '=') return zoomAt(1.25, boxSize.w / 2, boxSize.h / 2);
      if (e.key === '-') return zoomAt(0.8, boxSize.w / 2, boxSize.h / 2);
      if (e.key === '0') return fit();
      const t2 = TOOLS.find((x) => x.shortcut?.toLowerCase() === e.key.toLowerCase());
      if (t2 && (!t2.needsMarkup || canMarkup)) {
        setTool(t2.key);
        setDraft(null);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ') spaceDown.current = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  });

  // Calibration completes after two clicks
  const [calModal, setCalModal] = useState<number | null>(null);
  useEffect(() => {
    if (calibrate && calibrate.length === 2) {
      setCalModal(dist(calibrate[0], calibrate[1]));
      setCalibrate(null);
      setTool('select');
    }
  }, [calibrate]);

  // ---------------------------------------------------------- derived
  const visibleMarkups = useMemo(
    () => (hidden.all ? [] : markups.filter((m) => !hidden.types.has(m.type) && !hidden.authors.has(m.created_by))),
    [markups, hidden],
  );
  const issueNumbers = useMemo(() => {
    const map = new Map<string, string>();
    markups
      .filter((m) => m.type === 'issue')
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .forEach((m, i) => map.set(m.id, String(i + 1)));
    return map;
  }, [markups]);
  const selectedMarkup = markups.find((m) => m.id === selected) ?? null;
  const idx = sheets.findIndex((s) => s.id === sheetId);
  const prevSheet = idx > 0 ? sheets[idx - 1] : null;
  const nextSheet = idx >= 0 && idx < sheets.length - 1 ? sheets[idx + 1] : null;

  async function doExport(print: boolean) {
    if (!rev || !page || !data) return;
    setBusy(true);
    try {
      const blob = await exportSheetWithMarkups({
        fileId: rev.file_id,
        pageIndex: rev.page_index,
        page,
        markups: visibleMarkups.filter((m) => !m.pending),
        scale,
        title: `${data.sheet.number} ${data.sheet.title} rev ${rev.revision}`,
        footer: `${data.sheet.number} rev ${rev.revision} · exported ${new Date().toLocaleString()} by ${user.name} · DGC One`,
      });
      const url = URL.createObjectURL(blob);
      if (print) {
        window.open(url, '_blank', 'noopener');
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = `${data.sheet.number}_rev${rev.revision}_markups.pdf`;
        a.click();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      toast(errMsg(e), true);
    }
    setBusy(false);
  }

  // ---------------------------------------------------------- render
  if (sheetQ.isLoading) return <Loading />;
  if (sheetQ.error) return <div className="page"><ErrorBox error={sheetQ.error} /></div>;
  if (!data || !rev) return <div className="page"><Empty title="This sheet has no revisions you can view." /></div>;

  const shownMarkups = visibleMarkups.map((m) => (edit && edit.id === m.id ? { ...m, geometry: { ...m.geometry, points: edit.points } } : m));
  const cursor = tool === 'pan' || spaceDown.current ? 'grab' : tool === 'select' ? 'default' : 'crosshair';

  return (
    <div className="viewer">
      <div className="viewer-top">
        <Link to={`/projects/${projectId}/drawings`} className="btn btn-sm btn-ghost" title="Back to drawings">
          <ArrowLeft size={15} />
        </Link>
        <button className="btn btn-sm btn-ghost" onClick={() => setShowSheets((s) => !s)} title={doc ? 'Pages' : 'Sheets'} aria-pressed={showSheets}>
          <Layers size={15} />
        </button>
        <button className="btn btn-sm btn-ghost btn-icon" disabled={!prevSheet} onClick={() => prevSheet && nav(href(prevSheet.id))} aria-label="Previous page">
          <ChevronLeft size={15} />
        </button>
        <div className="viewer-title">
          {doc ? (
            <>
              <strong className="truncate" style={{ maxWidth: 260 }}>{doc.name}</strong>{' '}
              <span className="muted">
                Page {idx + 1} of {sheets.length}
              </span>
              {!isAutoNumber(data.sheet.number) && <span className="hide-sm"> · {data.sheet.number} {data.sheet.title}</span>}
            </>
          ) : (
            <>
              <strong>{data.sheet.number}</strong> <span className="hide-sm">{data.sheet.title}</span>
            </>
          )}
        </div>
        <button className="btn btn-sm btn-ghost btn-icon" disabled={!nextSheet} onClick={() => nextSheet && nav(href(nextSheet.id))} aria-label="Next page">
          <ChevronRight size={15} />
        </button>
        <select
          className="input input-sm"
          style={{ width: 'auto' }}
          value={rev.id}
          aria-label="Revision"
          onChange={(e) => {
            const p = new URLSearchParams(params);
            p.set('rev', e.target.value);
            p.delete('markup');
            setParams(p, { replace: true });
            setSelected(null);
            setCompare(null);
          }}
        >
          {data.revisions.map((r) => (
            <option key={r.id} value={r.id}>
              Rev {r.revision} · {r.status === 'current' ? 'Current' : r.status === 'pending' ? 'Pending approval' : r.status === 'rejected' ? 'Rejected' : 'Superseded'}
            </option>
          ))}
        </select>
        {!isCurrentRev && <Badge tone={rev.status === 'pending' ? 'warn' : rev.status === 'rejected' ? 'danger' : undefined}>{rev.status === 'pending' ? 'Pending approval' : rev.status === 'rejected' ? 'Rejected' : 'Not current'}</Badge>}
        <div style={{ flex: 1 }} />
        <div className="presence hide-sm" title={connected ? 'Live: changes appear for everyone viewing this sheet' : 'Reconnecting…'}>
          <span className={`dot ${connected ? 'on' : ''}`} />
          {presence.slice(0, 5).map((p) => (
            <span key={p.userId} title={`${p.userName} is viewing`}>
              <Avatar name={p.userName} size={22} />
            </span>
          ))}
        </div>
        <button className={`btn btn-sm ${panelOpen ? 'btn-ghost' : ''}`} onClick={() => setPanelOpen((o) => !o)} title={panelOpen ? 'Hide side panel' : 'Show markups, revisions and layers'} aria-pressed={panelOpen}>
          <PanelRight size={15} />
        </button>
        <button className="btn btn-sm btn-ghost hide-sm" onClick={() => doExport(false)} disabled={busy || !page} title="Download PDF with markups">
          <Download size={15} />
        </button>
        <button className="btn btn-sm btn-ghost hide-sm" onClick={() => doExport(true)} disabled={busy || !page} title="Print (opens PDF with markups)">
          <Printer size={15} />
        </button>
      </div>

      <div className="viewer-body">
        {showSheets && (
          <aside className="viewer-sheets">
            <div className="small muted" style={{ padding: '8px 10px' }}>
              {doc ? `Pages (${sheets.length})` : 'Sheets'}
            </div>
            {sheets.map((s, i) => (
              <Link key={s.id} to={href(s.id)} className={`viewer-sheet ${s.id === sheetId ? 'active' : ''}`}>
                <strong>{doc && isAutoNumber(s.number) ? `Page ${i + 1}` : s.number}</strong>
                <span className="truncate">{doc && isAutoNumber(s.number) ? (/^(Sheet|Page) \d+$/.test(s.title) ? '' : s.title) : s.title}</span>
                {s.open_issues > 0 && <span className="small" style={{ color: 'var(--danger)' }}>{s.open_issues} open</span>}
              </Link>
            ))}
          </aside>
        )}

        <div className="viewer-tools" role="toolbar" aria-label="Markup tools">
          {TOOLS.map((t, i) => {
            const disabled = t.needsMarkup && !canMarkup;
            return (
              <span key={t.key} style={{ display: 'contents' }}>
                {i > 0 && TOOLS[i - 1].group !== t.group && <span className="sep" />}
                <button
                  className={`tool ${tool === t.key ? 'active' : ''}`}
                  title={`${t.label}${t.shortcut ? ` (${t.shortcut})` : ''}${disabled ? ' — you do not have markup permission' : ''}`}
                  aria-label={t.label}
                  aria-pressed={tool === t.key}
                  disabled={disabled}
                  onClick={() => {
                    setTool(t.key);
                    setDraft(null);
                  }}
                >
                  <t.icon size={17} />
                </button>
              </span>
            );
          })}
          <span className="sep" />
          <button className="tool" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!undoStack.current.length} onClick={() => void undo()}>
            <Undo2 size={17} />
          </button>
          <button className="tool" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" disabled={!redoStack.current.length} onClick={() => void redo()}>
            <Redo2 size={17} />
          </button>
        </div>

        <div className="viewer-stage-wrap">
          {/* tool options */}
          {tool !== 'select' && tool !== 'pan' && (
            <div className="viewer-options">
              {tool === 'calibrate' ? (
                <span className="small">Click two points a known distance apart{calibrate?.length === 1 ? ' — now click the second point' : ''}. Esc to cancel.</span>
              ) : (
                <>
                  <span className="small muted">{TYPE_LABELS[tool as MarkupType]}</span>
                  {tool === 'stamp' ? (
                    <select className="input input-sm" value={stampKind} onChange={(e) => setStampKind(e.target.value as StampKind)} style={{ width: 'auto' }}>
                      {Object.entries(STAMPS).map(([k, s]) => (
                        <option key={k} value={k}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    !PIN_TYPES.includes(tool as MarkupType) && (
                      <>
                        {COLORS.map((c) => (
                          <button
                            key={c}
                            className={`swatch ${styleFor(tool as MarkupType).color === c ? 'active' : ''}`}
                            style={{ background: c }}
                            aria-label={`Color ${c}`}
                            onClick={() => setToolStyle((s) => ({ ...s, [tool]: { ...s[tool], color: c } }))}
                          />
                        ))}
                        {!['text', 'count'].includes(tool) && (
                          <select
                            className="input input-sm"
                            style={{ width: 'auto' }}
                            aria-label="Line width"
                            value={styleFor(tool as MarkupType).width ?? 2}
                            onChange={(e) => setToolStyle((s) => ({ ...s, [tool]: { ...s[tool], width: Number(e.target.value) } }))}
                          >
                            {(tool === 'highlighter' ? [10, 18, 28] : [1, 2, 2.5, 4, 6]).map((w) => (
                              <option key={w} value={w}>
                                {w} pt
                              </option>
                            ))}
                          </select>
                        )}
                      </>
                    )
                  )}
                  {tool !== 'issue' && (
                    <label className="checkbox small" title="Private markups are only visible to you">
                      <input type="checkbox" checked={privateMode} onChange={(e) => setPrivateMode(e.target.checked)} /> Private
                    </label>
                  )}
                  {MULTI_POINT_TYPES.includes(tool as MarkupType) && draft && (
                    <button className="btn btn-sm btn-primary" onClick={() => void finishMulti()}>
                      Finish
                    </button>
                  )}
                  {(tool === 'measure_length' || tool === 'measure_area') && (
                    <span className="small muted">Scale: {rev.scale_label ?? (scale.unitsPerPoint ? 'calibrated' : 'not set')}</span>
                  )}
                </>
              )}
            </div>
          )}

          <div ref={box} className="viewer-stage" onWheel={onWheel}>
            {pdfError && <div className="alert alert-danger" style={{ position: 'absolute', top: 16, left: 16, right: 16 }}>Could not open the drawing: {pdfError}</div>}
            {!page && !pdfError && (
              <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>
                <Spinner />
              </div>
            )}
            {page && <PdfLayer page={page} size={size} view={view} box={boxSize} compare={compare && comparePage && compareRev ? { page: comparePage, size: pageSize(comparePage), mode: compare.mode, swipe } : null} />}
            <svg
              className="viewer-overlay"
              width={boxSize.w}
              height={boxSize.h}
              style={{ cursor, touchAction: 'none' }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onDoubleClick={() => void finishMulti()}
              onContextMenu={(e) => {
                if (draft) {
                  e.preventDefault();
                  void finishMulti();
                }
              }}
            >
              <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
                {!compare &&
                  shownMarkups.map((m) => (
                    <g key={m.id} data-mid={m.id} opacity={m.pending ? 0.6 : 1} className={m.visibility === 'private' ? 'mk-private' : undefined}>
                      <MarkupShape m={m} zoom={view.zoom} scale={scale} label={issueNumbers.get(m.id)} />
                      <HitArea m={m} zoom={view.zoom} />
                    </g>
                  ))}
                {draft && <MarkupShape m={{ id: 'draft', type: draft.type, geometry: { points: draft.points }, style: draft.type === 'stamp' ? { stamp: stampKind } : styleFor(draft.type), text: draft.type === 'text' ? 'Text' : '…', status: 'open', link_sheet_number: null }} zoom={view.zoom} scale={scale} />}
                {calibrate?.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r={5 / view.zoom} fill="#1f5fbf" />)}
                {selectedMarkup && !compare && <Selection m={shownMarkups.find((x) => x.id === selectedMarkup.id) ?? selectedMarkup} zoom={view.zoom} handles={editable(selectedMarkup)} />}
              </g>
            </svg>
            {compare && compare.mode === 'swipe' && (
              <div className="swipe-handle" style={{ left: swipe * boxSize.w }} onPointerDown={(e) => (e.currentTarget.setPointerCapture(e.pointerId), e.stopPropagation())} onPointerMove={(e) => e.buttons && setSwipe(Math.max(0, Math.min(1, local(e).x / boxSize.w)))}>
                <span>
                  Rev {rev.revision} | Rev {compareRev?.revision}
                </span>
              </div>
            )}
            {compare && compare.mode === 'overlay' && (
              <div className="compare-legend">
                <span><i style={{ background: '#1d1f22' }} /> Unchanged</span>
                <span><i style={{ background: '#0000ff' }} /> Only in Rev {rev.revision}</span>
                <span><i style={{ background: '#ff0000' }} /> Only in Rev {compareRev?.revision}</span>
              </div>
            )}
            <div className="viewer-zoom">
              <button className="btn btn-sm" onClick={() => zoomAt(0.8, boxSize.w / 2, boxSize.h / 2)} aria-label="Zoom out">
                <ZoomOut size={15} />
              </button>
              <span className="small" style={{ minWidth: 48, textAlign: 'center' }}>
                {Math.round(view.zoom * 100)}%
              </span>
              <button className="btn btn-sm" onClick={() => zoomAt(1.25, boxSize.w / 2, boxSize.h / 2)} aria-label="Zoom in">
                <ZoomIn size={15} />
              </button>
              <button className="btn btn-sm" onClick={fit} aria-label="Fit sheet" title="Fit (0)">
                <Maximize size={15} />
              </button>
            </div>
          </div>
        </div>

        <aside className="viewer-panel" hidden={!panelOpen}>
          {selectedMarkup ? (
            <MarkupPanel
              key={selectedMarkup.id}
              m={selectedMarkup}
              projectId={projectId}
              scale={scale}
              sheets={sheets}
              issueNo={issueNumbers.get(selectedMarkup.id)}
              canEdit={editable(selectedMarkup)}
              canComment={canMarkup}
              canResolve={canMarkup && (selectedMarkup.created_by === user.id || selectedMarkup.assignee_id === user.id || !!perms?.approveMarkups)}
              canApprove={!!perms?.approveMarkups && selectedMarkup.visibility === 'shared'}
              onClose={() => {
                setSelected(null);
                if (window.innerWidth <= 900) setPanelOpen(false);
              }}
              onUpdate={(ch) => updateMarkup(selectedMarkup, ch)}
              onDelete={() => deleteMarkup(selectedMarkup)}
              onApprove={async (approved) => {
                try {
                  await post(`/api/drawings/markups/${selectedMarkup.id}/approve`, { approved });
                  qc.invalidateQueries({ queryKey: ['markups', revId] });
                } catch (e) {
                  toast(errMsg(e), true);
                }
              }}
              onZoom={() => zoomTo(markupBounds(selectedMarkup, view.zoom))}
            />
          ) : (
            <>
              <nav className="tabs" style={{ margin: 0, padding: '0 8px' }}>
                {(['markups', 'revisions', 'layers'] as const).map((t) => (
                  <button key={t} className={`tab ${panel === t ? 'active' : ''}`} onClick={() => setPanel(t)}>
                    {t === 'markups' ? `Markups (${markups.length})` : t === 'revisions' ? 'Revisions' : 'Layers'}
                  </button>
                ))}
              </nav>
              <div className="viewer-panel-body">
                {panel === 'markups' && (
                  <MarkupList
                    markups={markups}
                    issueNumbers={issueNumbers}
                    scale={scale}
                    onPick={(m) => {
                      setSelected(m.id);
                      zoomTo(markupBounds(m, view.zoom));
                    }}
                  />
                )}
                {panel === 'revisions' && (
                  <RevisionsPanel
                    data={data}
                    rev={rev}
                    compare={compare}
                    onCompare={(c) => setCompare(c)}
                    onCalibrate={() => {
                      setTool('calibrate');
                      setCalibrate([]);
                    }}
                    canCalibrate={canMarkup}
                    onScale={async (unitsPerPoint, unit, label) => {
                      try {
                        await put(`/api/drawings/revisions/${rev.id}/scale`, { unitsPerPoint, unit, label });
                        qc.invalidateQueries({ queryKey: ['sheet', sheetId] });
                        toast('Scale saved');
                      } catch (e) {
                        toast(errMsg(e), true);
                      }
                    }}
                  />
                )}
                {panel === 'layers' && <LayersPanel markups={markups} hidden={hidden} setHidden={setHidden} />}
              </div>
            </>
          )}
        </aside>
      </div>

      {details && (
        <DetailsModal
          type={details.type}
          projectId={projectId}
          sheets={sheets.filter((s) => s.id !== sheetId)}
          onCancel={() => setDetails(null)}
          onSave={async (v) => {
            const d = details;
            setDetails(null);
            let fileId: string | null = null;
            if (v.photo) {
              try {
                const f = await uploadFile(v.photo, { purpose: 'attachment', projectId });
                if (v.photo.type.startsWith('image/')) await attachImagePreviews(f.id, v.photo, { thumb: 400, preview: 1600 }).catch(() => {});
                fileId = f.id;
              } catch (e) {
                toast(errMsg(e), true);
                return;
              }
            }
            const m = await createMarkup({
              type: d.type,
              geometry: { points: d.type === 'callout' ? d.points : d.points },
              style: styleFor(d.type),
              text: v.text || null,
              visibility: d.type === 'issue' ? 'shared' : privateMode ? 'private' : 'shared',
              assignee_id: v.assigneeId || null,
              due_date: v.dueDate || null,
              link_sheet_id: v.linkSheetId || null,
            });
            if (m && fileId) {
              await post(`/api/drawings/markups/${m.id}/comments`, { body: v.text || 'Photo', fileId, clientId: CLIENT_ID }).catch((e) => toast(errMsg(e), true));
              setList((l) => l.map((x) => (x.id === m.id ? { ...x, comment_count: x.comment_count + 1 } : x)));
            }
            if (m) setSelected(m.id);
          }}
        />
      )}
      {calModal !== null && (
        <CalibrateModal
          pagePoints={calModal}
          onCancel={() => setCalModal(null)}
          onSave={async (len, unit) => {
            setCalModal(null);
            try {
              await put(`/api/drawings/revisions/${rev.id}/scale`, { unitsPerPoint: len / calModal, unit, label: 'Calibrated' });
              qc.invalidateQueries({ queryKey: ['sheet', sheetId] });
              toast('Scale calibrated');
            } catch (e) {
              toast(errMsg(e), true);
            }
          }}
        />
      )}
    </div>
  );
}

function dedupe(pts: Pt[]): Pt[] {
  return pts.filter((p, i) => i === 0 || dist(p, pts[i - 1]) > 0.01);
}

function Selection({ m, zoom, handles }: { m: Markup; zoom: number; handles: boolean }) {
  const b = markupBounds(m, zoom);
  const pad = 4 / zoom;
  const hs = 8 / zoom;
  const showHandles = handles && !['pen', 'highlighter', 'issue', 'photo', 'text', 'count'].includes(m.type) && m.geometry.points.length <= 50;
  return (
    <g pointerEvents="none">
      <rect x={b.x - pad} y={b.y - pad} width={b.w + pad * 2} height={b.h + pad * 2} fill="none" stroke="#1f6feb" strokeWidth={1 / zoom} strokeDasharray={`${4 / zoom} ${3 / zoom}`} />
      {showHandles &&
        m.geometry.points.map((p, i) => (
          <rect key={i} data-handle={i} x={p[0] - hs / 2} y={p[1] - hs / 2} width={hs} height={hs} fill="#fff" stroke="#1f6feb" strokeWidth={1.5 / zoom} pointerEvents="all" style={{ cursor: 'move' }} />
        ))}
    </g>
  );
}

// ---------------------------------------------------------------- side panels

function MarkupList({ markups, issueNumbers, scale, onPick }: { markups: Markup[]; issueNumbers: Map<string, string>; scale: Scale; onPick: (m: Markup) => void }) {
  const [filter, setFilter] = useState<'all' | 'issues' | 'mine' | 'open'>('all');
  const user = useUser();
  const list = markups
    .filter((m) => (filter === 'issues' ? m.type === 'issue' : filter === 'mine' ? m.created_by === user.id : filter === 'open' ? m.type === 'issue' && m.status === 'open' : true))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return (
    <>
      <div className="row" style={{ padding: 8, gap: 6 }}>
        <select className="input input-sm" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} aria-label="Filter markups">
          <option value="all">All markups</option>
          <option value="issues">Issues</option>
          <option value="open">Open issues</option>
          <option value="mine">Created by me</option>
        </select>
      </div>
      {!list.length ? (
        <Empty title="No markups" >Choose a tool on the left to start marking up this sheet.</Empty>
      ) : (
        <ul className="list">
          {list.map((m) => (
            <li key={m.id} className="link" onClick={() => onPick(m)}>
              <span className="mk-dot" style={{ background: m.style.color ?? DEFAULT_STYLE[m.type]?.color ?? '#c0392b' }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="truncate">
                  {m.type === 'issue' ? `Issue ${issueNumbers.get(m.id)}` : TYPE_LABELS[m.type]}
                  {m.text ? ` · ${m.text}` : ''}
                  {measurementText(m, scale) && ` · ${measurementText(m, scale)}`}
                </div>
                <div className="small muted">
                  {m.created_by_name} · {timeAgo(m.updated_at)}
                  {m.comment_count > 0 && ` · ${m.comment_count} comment${m.comment_count === 1 ? '' : 's'}`}
                </div>
              </div>
              <div className="stack" style={{ gap: 2, alignItems: 'flex-end' }}>
                {m.type === 'issue' && <Badge tone={m.status === 'open' ? 'danger' : 'ok'}>{m.status === 'open' ? 'Open' : 'Resolved'}</Badge>}
                {m.visibility === 'private' && <Badge>Private</Badge>}
                {m.approved_at && <Badge tone="ok">Official</Badge>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function LayersPanel({ markups, hidden, setHidden }: { markups: Markup[]; hidden: { all: boolean; types: Set<string>; authors: Set<string> }; setHidden: (h: { all: boolean; types: Set<string>; authors: Set<string> }) => void }) {
  const types = [...new Set(markups.map((m) => m.type))];
  const authors = [...new Map(markups.map((m) => [m.created_by, m.created_by_name])).entries()];
  const toggle = (set: Set<string>, k: string) => {
    const n = new Set(set);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    return n;
  };
  return (
    <div style={{ padding: 12 }} className="stack">
      <button className="btn btn-sm" onClick={() => setHidden({ ...hidden, all: !hidden.all })}>
        {hidden.all ? <Eye size={14} /> : <EyeOff size={14} />} {hidden.all ? 'Show all markups' : 'Hide all markups'}
      </button>
      <div>
        <div className="label">By type</div>
        {types.map((t) => (
          <label key={t} className="checkbox">
            <input type="checkbox" checked={!hidden.types.has(t)} onChange={() => setHidden({ ...hidden, types: toggle(hidden.types, t) })} /> {TYPE_LABELS[t]}
          </label>
        ))}
      </div>
      <div>
        <div className="label">By author</div>
        {authors.map(([id, name]) => (
          <label key={id} className="checkbox">
            <input type="checkbox" checked={!hidden.authors.has(id)} onChange={() => setHidden({ ...hidden, authors: toggle(hidden.authors, id) })} /> {name}
          </label>
        ))}
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Hidden layers are also left out of PDF exports.
      </p>
    </div>
  );
}

function RevisionsPanel({
  data,
  rev,
  compare,
  onCompare,
  onCalibrate,
  canCalibrate,
  onScale,
}: {
  data: SheetData;
  rev: Revision;
  compare: { revId: string; mode: CompareMode } | null;
  onCompare: (c: { revId: string; mode: CompareMode } | null) => void;
  onCalibrate: () => void;
  canCalibrate: boolean;
  onScale: (unitsPerPoint: number | null, unit: string | null, label: string | null) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [deciding, setDeciding] = useState<{ r: Revision; decision: 'approve' | 'reject' } | null>(null);
  const [note, setNote] = useState('');
  const [carry, setCarry] = useState(true);
  const others = data.revisions.filter((r) => r.id !== rev.id);
  return (
    <div className="stack" style={{ padding: 12 }}>
      <div>
        <div className="label">Compare with another revision</div>
        {!others.length ? (
          <div className="small muted">There is only one revision of this sheet.</div>
        ) : (
          <div className="stack" style={{ gap: 6 }}>
            <select className="input input-sm" value={compare?.revId ?? ''} onChange={(e) => onCompare(e.target.value ? { revId: e.target.value, mode: compare?.mode ?? 'overlay' } : null)}>
              <option value="">No comparison</option>
              {others.map((r) => (
                <option key={r.id} value={r.id}>
                  Rev {r.revision} ({r.status})
                </option>
              ))}
            </select>
            {compare && (
              <div className="seg">
                <button className={compare.mode === 'overlay' ? 'active' : ''} onClick={() => onCompare({ ...compare, mode: 'overlay' })}>
                  Overlay
                </button>
                <button className={compare.mode === 'swipe' ? 'active' : ''} onClick={() => onCompare({ ...compare, mode: 'swipe' })}>
                  <Columns2 size={13} /> Swipe
                </button>
              </div>
            )}
            {compare && <div className="small muted">Markups are hidden while comparing.</div>}
          </div>
        )}
      </div>
      <div>
        <div className="label">Scale</div>
        <div className="small">{rev.scale_label ?? (rev.scale_units_per_point ? 'Calibrated' : 'Not set — measurements show paper size')}</div>
        {canCalibrate && (
          <div className="row row-wrap" style={{ marginTop: 6 }}>
            <select
              className="input input-sm"
              style={{ width: 'auto' }}
              value=""
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                const [kind, n] = v.split(':');
                // Architectural: n inches = 1 ft → 1 pt = 1/(72n) ft. Engineering: 1 in = n ft → 1 pt = n/72 ft.
                if (kind === 'arch') onScale(1 / (72 * Number(n)), 'ft', ARCH_SCALES.find((s) => s.v === Number(n))!.label);
                else if (kind === 'eng') onScale(Number(n) / 72, 'ft', `1" = ${n}'`);
              }}
            >
              <option value="">Set known scale…</option>
              <optgroup label="Architectural">
                {ARCH_SCALES.map((s) => (
                  <option key={s.v} value={`arch:${s.v}`}>
                    {s.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Engineering">
                {[10, 20, 30, 40, 50, 60, 100].map((n) => (
                  <option key={n} value={`eng:${n}`}>
                    1" = {n}'
                  </option>
                ))}
              </optgroup>
            </select>
            <button className="btn btn-sm" onClick={onCalibrate}>
              <Ruler size={13} /> Calibrate
            </button>
          </div>
        )}
      </div>
      <div>
        <div className="label">History</div>
        <ul className="list" style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)' }}>
          {data.revisions.map((r) => (
            <li key={r.id} style={{ background: r.id === rev.id ? 'var(--brand-tint)' : undefined }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="row">
                  <strong>Rev {r.revision}</strong>
                  <Badge tone={r.status === 'current' ? 'ok' : r.status === 'pending' ? 'warn' : r.status === 'rejected' ? 'danger' : undefined}>
                    {r.status === 'current' ? 'Current' : r.status === 'pending' ? 'Pending' : r.status === 'rejected' ? 'Rejected' : 'Superseded'}
                  </Badge>
                </div>
                <div className="small muted">
                  {fmtDate(r.revision_date ?? r.created_at)} · {r.uploaded_by_name}
                </div>
                {r.description && <div className="small">{r.description}</div>}
                {r.decision_note && (
                  <div className="small muted">
                    {r.decided_by_name}: “{r.decision_note}”
                  </div>
                )}
                {r.status === 'pending' && data.permissions.approveRevisions && (
                  <div className="row" style={{ marginTop: 6 }}>
                    <button className="btn btn-sm btn-primary" onClick={() => setDeciding({ r, decision: 'approve' })}>
                      Make current
                    </button>
                    <button className="btn btn-sm btn-danger" onClick={() => setDeciding({ r, decision: 'reject' })}>
                      Reject
                    </button>
                  </div>
                )}
              </div>
              <a className="btn btn-sm btn-ghost btn-icon" href={fileUrl(r.file_id, true)} aria-label={`Download revision ${r.revision} PDF`} title="Download original PDF">
                <Download size={14} />
              </a>
            </li>
          ))}
        </ul>
      </div>
      {deciding && (
        <Modal
          title={deciding.decision === 'approve' ? `Make revision ${deciding.r.revision} current` : `Reject revision ${deciding.r.revision}`}
          onClose={() => setDeciding(null)}
          footer={
            <>
              <button className="btn" onClick={() => setDeciding(null)}>
                Cancel
              </button>
              <button
                className={`btn ${deciding.decision === 'approve' ? 'btn-primary' : 'btn-danger'}`}
                onClick={async () => {
                  try {
                    const r = await post<{ carried: number }>(`/api/drawings/revisions/${deciding.r.id}/decision`, { decision: deciding.decision, note: note || null, carryForward: carry });
                    setDeciding(null);
                    setNote('');
                    qc.invalidateQueries({ queryKey: ['sheet', data.sheet.id] });
                    qc.invalidateQueries({ queryKey: ['drawings', data.sheet.project_id] });
                    qc.invalidateQueries({ queryKey: ['dashboard'] });
                    toast(deciding.decision === 'approve' ? `Revision is now current${r.carried ? ` · ${r.carried} markups carried forward` : ''}` : 'Revision rejected');
                  } catch (e) {
                    toast(errMsg(e), true);
                  }
                }}
              >
                {deciding.decision === 'approve' ? 'Make current' : 'Reject'}
              </button>
            </>
          }
        >
          <div className="stack">
            {deciding.decision === 'approve' && (
              <label className="checkbox">
                <input type="checkbox" checked={carry} onChange={(e) => setCarry(e.target.checked)} /> Copy open markups and issues from the current revision
              </label>
            )}
            <Field label={deciding.decision === 'reject' ? 'Reason (required)' : 'Note (optional)'}>
              <textarea className="input" value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

const ARCH_SCALES = [
  { v: 1 / 16, label: '1/16" = 1\'-0"' },
  { v: 3 / 32, label: '3/32" = 1\'-0"' },
  { v: 1 / 8, label: '1/8" = 1\'-0"' },
  { v: 3 / 16, label: '3/16" = 1\'-0"' },
  { v: 1 / 4, label: '1/4" = 1\'-0"' },
  { v: 3 / 8, label: '3/8" = 1\'-0"' },
  { v: 1 / 2, label: '1/2" = 1\'-0"' },
  { v: 3 / 4, label: '3/4" = 1\'-0"' },
  { v: 1, label: '1" = 1\'-0"' },
  { v: 1.5, label: '1-1/2" = 1\'-0"' },
  { v: 3, label: '3" = 1\'-0"' },
];

interface Comment {
  id: string;
  body: string;
  file_id: string | null;
  created_at: string;
  created_by: string;
  author_name: string;
  author_photo: string | null;
}

function MarkupPanel({
  m,
  projectId,
  scale,
  sheets,
  issueNo,
  canEdit,
  canComment,
  canResolve,
  canApprove,
  onClose,
  onUpdate,
  onDelete,
  onApprove,
  onZoom,
}: {
  m: Markup;
  projectId: string;
  scale: Scale;
  sheets: SheetSummary[];
  issueNo?: string;
  canEdit: boolean;
  canComment: boolean;
  canResolve: boolean;
  canApprove: boolean;
  onClose: () => void;
  onUpdate: (ch: Partial<Markup>) => Promise<boolean>;
  onDelete: () => void;
  onApprove: (approved: boolean) => void;
  onZoom: () => void;
}) {
  const user = useUser();
  const qc = useQueryClient();
  const toast = useToast();
  const people = usePeople(projectId);
  const comments = useQuery({ queryKey: ['markup-comments', m.id], queryFn: () => get<{ items: Comment[] }>(`/api/drawings/markups/${m.id}/comments`), enabled: !m.pending });
  const [text, setText] = useState(m.text ?? '');
  const [body, setBody] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [posting, setPosting] = useState(false);
  const meas = measurementText(m, scale);
  const color = m.style.color ?? DEFAULT_STYLE[m.type]?.color ?? '#c0392b';
  const hasText = ['text', 'callout', 'issue', 'photo', 'link'].includes(m.type);

  return (
    <div className="viewer-panel-body">
      <div className="row" style={{ padding: '10px 12px', borderBottom: '1px solid var(--border)' }}>
        <strong style={{ flex: 1 }}>{m.type === 'issue' ? `Issue ${issueNo ?? ''}` : TYPE_LABELS[m.type]}</strong>
        <button className="btn btn-sm btn-ghost" onClick={onZoom}>
          Zoom to
        </button>
        <button className="btn btn-sm btn-ghost" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <div className="stack" style={{ padding: 12, gap: 10 }}>
        <div className="small muted">
          {m.created_by_name} · {fmtDateTime(m.created_at)}
          {m.carried_from && ' · carried forward from the previous revision'}
        </div>
        <div className="row row-wrap" style={{ gap: 4 }}>
          {m.visibility === 'private' && (
            <Badge>
              <Lock size={11} /> Private — only you can see this
            </Badge>
          )}
          {m.approved_at && <Badge tone="ok">Official · approved by {m.approved_by_name}</Badge>}
          {m.type === 'issue' && <Badge tone={m.status === 'open' ? 'danger' : 'ok'}>{m.status === 'open' ? 'Open' : 'Resolved'}</Badge>}
        </div>
        {meas && (
          <div className="kv">
            <span className="muted small">{m.type === 'count' ? 'Count' : 'Measurement'}</span>
            <strong style={{ fontSize: 18 }}>{meas}</strong>
            {!scale.unitsPerPoint && m.type !== 'count' && <div className="small muted">Set the sheet scale in the Revisions tab for real-world units.</div>}
          </div>
        )}
        {hasText &&
          (canEdit ? (
            <Field label={m.type === 'issue' ? 'Description' : 'Text'}>
              <textarea className="input" value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== (m.text ?? '') && void onUpdate({ text: text || null })} rows={3} />
            </Field>
          ) : (
            m.text && <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{m.text}</p>
          ))}
        {m.type === 'link' && m.link_sheet_id && (
          <Link className="btn btn-sm" to={`/projects/${projectId}/drawings/${m.link_sheet_id}`}>
            Open sheet {m.link_sheet_number}
          </Link>
        )}
        {m.type === 'issue' && (
          <div className="form-grid">
            <Field label="Assigned to">
              {canEdit ? (
                <select className="input input-sm" value={m.assignee_id ?? ''} onChange={(e) => void onUpdate({ assignee_id: e.target.value || null })}>
                  <option value="">Unassigned</option>
                  {people.data?.items.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              ) : (
                <div>{m.assignee_name ?? 'Unassigned'}</div>
              )}
            </Field>
            <Field label="Due">
              {canEdit ? <input className="input input-sm" type="date" value={m.due_date ?? ''} onChange={(e) => void onUpdate({ due_date: e.target.value || null })} /> : <div>{fmtDate(m.due_date)}</div>}
            </Field>
          </div>
        )}
        {canEdit && !['issue', 'photo', 'stamp'].includes(m.type) && (
          <div className="row row-wrap" style={{ gap: 4 }}>
            {COLORS.map((c) => (
              <button key={c} className={`swatch ${color === c ? 'active' : ''}`} style={{ background: c }} aria-label={`Color ${c}`} onClick={() => void onUpdate({ style: { ...m.style, color: c } })} />
            ))}
          </div>
        )}
        <div className="row row-wrap">
          {m.type === 'issue' && canResolve && (
            <button className={`btn btn-sm ${m.status === 'open' ? 'btn-primary' : ''}`} onClick={() => void onUpdate({ status: m.status === 'open' ? 'resolved' : 'open' })}>
              {m.status === 'open' ? 'Resolve' : 'Reopen'}
            </button>
          )}
          {canEdit && m.created_by === user.id && m.type !== 'issue' && (
            <button className="btn btn-sm" onClick={() => void onUpdate({ visibility: m.visibility === 'private' ? 'shared' : 'private' })}>
              {m.visibility === 'private' ? 'Share with project' : 'Make private'}
            </button>
          )}
          {canApprove && (
            <button className="btn btn-sm" onClick={() => onApprove(!m.approved_at)}>
              {m.approved_at ? 'Remove official status' : 'Mark official'}
            </button>
          )}
          {canEdit && (
            <button
              className="btn btn-sm btn-danger"
              onClick={() => {
                if (confirm('Delete this markup?')) onDelete();
              }}
            >
              Delete
            </button>
          )}
        </div>
      </div>
      <div style={{ borderTop: '1px solid var(--border)' }}>
        <div className="label" style={{ padding: '10px 12px 0' }}>
          Comments
        </div>
        {comments.isLoading && !m.pending && <Loading />}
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
              {(c.created_by === user.id || canApprove) && (
                <button
                  className="btn btn-sm btn-ghost btn-icon"
                  aria-label="Delete comment"
                  onClick={async () => {
                    await del(`/api/drawings/comments/${c.id}`);
                    qc.invalidateQueries({ queryKey: ['markup-comments', m.id] });
                  }}
                >
                  ✕
                </button>
              )}
            </li>
          ))}
        </ul>
        {canComment && !m.pending && (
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
                await post(`/api/drawings/markups/${m.id}/comments`, { body: body.trim() || 'Photo', fileId, clientId: CLIENT_ID });
                setBody('');
                setPhoto(null);
                qc.invalidateQueries({ queryKey: ['markup-comments', m.id] });
                qc.setQueryData<{ items: Markup[] }>(['markups', m.revision_id], (d) => d && { items: d.items.map((x) => (x.id === m.id ? { ...x, comment_count: x.comment_count + 1 } : x)) });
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

function DetailsModal({
  type,
  projectId,
  sheets,
  onCancel,
  onSave,
}: {
  type: MarkupType;
  projectId: string;
  sheets: SheetSummary[];
  onCancel: () => void;
  onSave: (v: { text: string; assigneeId: string; dueDate: string; linkSheetId: string; photo: File | null }) => void;
}) {
  const [v, setV] = useState({ text: '', assigneeId: '', dueDate: '', linkSheetId: '' });
  const [photo, setPhoto] = useState<File | null>(null);
  const people = usePeople(projectId);
  const valid = type === 'link' ? !!v.linkSheetId : type === 'photo' ? !!photo : !!v.text.trim();
  return (
    <Modal
      title={type === 'issue' ? 'New issue' : type === 'photo' ? 'Attach a photo' : type === 'link' ? 'Link to sheet' : type === 'callout' ? 'Callout text' : 'Text'}
      onClose={onCancel}
      footer={
        <>
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!valid} onClick={() => onSave({ ...v, photo })}>
            Save
          </button>
        </>
      }
    >
      <div className="form-grid">
        {type === 'link' ? (
          <Field label="Sheet" full>
            <select className="input" value={v.linkSheetId} onChange={(e) => setV({ ...v, linkSheetId: e.target.value })} autoFocus>
              <option value="">Choose a sheet…</option>
              {sheets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.number} — {s.title}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <Field label={type === 'issue' ? 'Describe the issue' : type === 'photo' ? 'Caption (optional)' : 'Text'} full>
            <textarea
              className="input"
              rows={3}
              value={v.text}
              autoFocus
              maxLength={4000}
              onChange={(e) => setV({ ...v, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && valid) onSave({ ...v, photo });
              }}
            />
          </Field>
        )}
        {type === 'issue' && (
          <>
            <Field label="Assign to">
              <select className="input" value={v.assigneeId} onChange={(e) => setV({ ...v, assigneeId: e.target.value })}>
                <option value="">Unassigned</option>
                {people.data?.items.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Due date">
              <input className="input" type="date" value={v.dueDate} onChange={(e) => setV({ ...v, dueDate: e.target.value })} />
            </Field>
          </>
        )}
        {(type === 'photo' || type === 'issue') && (
          <Field label={type === 'photo' ? 'Photo' : 'Photo (optional)'} full>
            <input className="input" type="file" accept="image/*" capture="environment" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
          </Field>
        )}
      </div>
    </Modal>
  );
}

function CalibrateModal({ pagePoints, onCancel, onSave }: { pagePoints: number; onCancel: () => void; onSave: (len: number, unit: string) => void }) {
  const [ft, setFt] = useState('');
  const [inch, setInch] = useState('');
  const [unit, setUnit] = useState('ft');
  const [metric, setMetric] = useState('');
  const len = unit === 'ft' ? Number(ft || 0) + Number(inch || 0) / 12 : Number(metric || 0);
  return (
    <Modal
      title="Calibrate scale"
      onClose={onCancel}
      footer={
        <>
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!(len > 0)} onClick={() => onSave(len, unit)}>
            Save scale
          </button>
        </>
      }
    >
      <p className="small muted" style={{ marginTop: 0 }}>
        Enter the real-world length of the line you drew. All measurements on this revision will use it.
      </p>
      <div className="row row-wrap">
        <select className="input" style={{ width: 'auto' }} value={unit} onChange={(e) => setUnit(e.target.value)}>
          <option value="ft">Feet & inches</option>
          <option value="m">Meters</option>
          <option value="mm">Millimeters</option>
        </select>
        {unit === 'ft' ? (
          <>
            <input className="input" style={{ width: 90 }} type="number" min={0} placeholder="ft" value={ft} onChange={(e) => setFt(e.target.value)} autoFocus /> ft
            <input className="input" style={{ width: 90 }} type="number" min={0} max={11.99} step={0.25} placeholder="in" value={inch} onChange={(e) => setInch(e.target.value)} /> in
          </>
        ) : (
          <input className="input" style={{ width: 120 }} type="number" min={0} value={metric} onChange={(e) => setMetric(e.target.value)} autoFocus />
        )}
      </div>
      <div className="small muted" style={{ marginTop: 8 }}>
        Line length on paper: {(pagePoints / 72).toFixed(2)} in
      </div>
    </Modal>
  );
}
