import type { ReactNode } from 'react';

/** Markups are stored in PDF page points (scale 1, top-left origin, page rotation applied). */
export type Pt = [number, number];

export type MarkupType =
  | 'pen'
  | 'highlighter'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'cloud'
  | 'polygon'
  | 'text'
  | 'callout'
  | 'measure_length'
  | 'measure_area'
  | 'count'
  | 'stamp'
  | 'issue'
  | 'photo'
  | 'link';

export type StampKind = 'approved' | 'rejected' | 'revise' | 'reviewed' | 'void' | 'for_information';

export interface MarkupStyle {
  color?: string;
  fill?: string | null;
  width?: number;
  opacity?: number;
  fontSize?: number;
  stamp?: StampKind;
}

export interface Markup {
  id: string;
  sheet_id: string;
  revision_id: string;
  type: MarkupType;
  geometry: { points: Pt[]; closed?: boolean };
  style: MarkupStyle;
  text: string | null;
  visibility: 'private' | 'shared';
  status: 'open' | 'resolved';
  assignee_id: string | null;
  assignee_name: string | null;
  due_date: string | null;
  link_sheet_id: string | null;
  link_sheet_number: string | null;
  approved_by_name: string | null;
  approved_at: string | null;
  carried_from: string | null;
  version: number;
  created_by: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  comment_count: number;
  /** client-only: true while the create request is in flight */
  pending?: boolean;
}

export interface Scale {
  unitsPerPoint: number | null;
  unit: string | null;
}

export const TYPE_LABELS: Record<MarkupType, string> = {
  pen: 'Pen',
  highlighter: 'Highlighter',
  line: 'Line',
  arrow: 'Arrow',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  cloud: 'Revision cloud',
  polygon: 'Polygon',
  text: 'Text',
  callout: 'Callout',
  measure_length: 'Length',
  measure_area: 'Area',
  count: 'Count',
  stamp: 'Stamp',
  issue: 'Issue',
  photo: 'Photo',
  link: 'Sheet link',
};

export const STAMPS: Record<StampKind, { label: string; color: string }> = {
  approved: { label: 'APPROVED', color: '#1e7a3c' },
  reviewed: { label: 'REVIEWED', color: '#1d5fa8' },
  revise: { label: 'REVISE & RESUBMIT', color: '#b8860b' },
  rejected: { label: 'REJECTED', color: '#b3261e' },
  void: { label: 'VOID', color: '#6d727a' },
  for_information: { label: 'FOR INFORMATION', color: '#4a4e55' },
};

export const COLORS = ['#c0392b', '#e67e22', '#d4a017', '#1f7a3a', '#1f5fbf', '#7d3c98', '#1d1f22'];

export const DEFAULT_STYLE: Partial<Record<MarkupType, MarkupStyle>> = {
  pen: { color: '#c0392b', width: 2.5 },
  highlighter: { color: '#d4a017', width: 18, opacity: 0.35 },
  line: { color: '#c0392b', width: 2.5 },
  arrow: { color: '#c0392b', width: 2.5 },
  rect: { color: '#c0392b', width: 2.5 },
  ellipse: { color: '#c0392b', width: 2.5 },
  cloud: { color: '#c0392b', width: 2.5 },
  polygon: { color: '#c0392b', width: 2.5 },
  text: { color: '#c0392b', fontSize: 18 },
  callout: { color: '#1f5fbf', width: 2, fontSize: 18 },
  measure_length: { color: '#1f7a3a', width: 2, fontSize: 16 },
  measure_area: { color: '#1f7a3a', width: 2, fill: '#1f7a3a', opacity: 0.15, fontSize: 16 },
  count: { color: '#7d3c98', width: 2 },
  stamp: { color: '#1e7a3c', stamp: 'approved' },
  issue: { color: '#c0392b' },
  photo: { color: '#1f5fbf' },
  link: { color: '#1f5fbf', width: 2 },
};

/** Tools that place a single point; others are dragged or clicked point-by-point. */
export const PIN_TYPES: MarkupType[] = ['issue', 'photo'];
export const MULTI_POINT_TYPES: MarkupType[] = ['polygon', 'measure_area', 'count'];
export const FREEHAND_TYPES: MarkupType[] = ['pen', 'highlighter'];

// ---------------------------------------------------------------- Geometry helpers

export const dist = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);

export function polyLength(pts: Pt[]) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]);
  return s;
}

export function polyArea(pts: Pt[]) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    s += x1 * y2 - x2 * y1;
  }
  return Math.abs(s) / 2;
}

export function bbox(pts: Pt[]) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Simplify freehand strokes (Ramer–Douglas–Peucker) so pen markups stay small. */
export function simplify(pts: Pt[], tol: number): Pt[] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let maxD = 0,
      idx = -1;
    const [ax, ay] = pts[a];
    const [bx, by] = pts[b];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((by - ay) * pts[i][0] - (bx - ax) * pts[i][1] + bx * ay - by * ax) / len;
      if (d > maxD) (maxD = d), (idx = i);
    }
    if (maxD > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return pts.filter((_, i) => keep[i]).map(([x, y]) => [round(x), round(y)] as Pt);
}

export const round = (n: number) => Math.round(n * 100) / 100;

export function fmtLength(points: number, s: Scale): string {
  if (!s.unitsPerPoint || !s.unit) return `${(points / 72).toFixed(2)} in (paper)`;
  const v = points * s.unitsPerPoint;
  if (s.unit === 'ft') {
    const ft = Math.floor(v);
    let inch = Math.round((v - ft) * 12 * 4) / 4;
    let f = ft;
    if (inch >= 12) (f += 1), (inch -= 12);
    return `${f}'-${inch % 1 === 0 ? inch : inch.toFixed(2).replace(/0$/, '')}"`;
  }
  return `${v.toFixed(s.unit === 'mm' ? 0 : 2)} ${s.unit}`;
}

export function fmtArea(pointsSq: number, s: Scale): string {
  if (!s.unitsPerPoint || !s.unit) return `${(pointsSq / 5184).toFixed(1)} sq in (paper)`;
  const v = pointsSq * s.unitsPerPoint * s.unitsPerPoint;
  const unit = s.unit === 'ft' ? 'sq ft' : s.unit === 'in' ? 'sq in' : s.unit === 'm' ? 'm²' : 'mm²';
  return `${v.toLocaleString('en-US', { maximumFractionDigits: s.unit === 'mm' ? 0 : 1 })} ${unit}`;
}

export function measurementText(m: Pick<Markup, 'type' | 'geometry'>, s: Scale): string | null {
  if (m.type === 'measure_length') return fmtLength(polyLength(m.geometry.points), s);
  if (m.type === 'measure_area') return fmtArea(polyArea(m.geometry.points), s);
  if (m.type === 'count') return `${m.geometry.points.length}`;
  return null;
}

function cloudPath(x: number, y: number, w: number, h: number, r: number) {
  // Clockwise around the rectangle with outward-bulging arcs.
  const seg = (len: number) => Math.max(1, Math.round(len / (2 * r)));
  let d = `M ${x} ${y}`;
  const nT = seg(w),
    nR = seg(h);
  const sx = w / nT,
    sy = h / nR;
  for (let i = 1; i <= nT; i++) d += ` A ${sx / 2} ${sx / 2} 0 0 1 ${x + i * sx} ${y}`;
  for (let i = 1; i <= nR; i++) d += ` A ${sy / 2} ${sy / 2} 0 0 1 ${x + w} ${y + i * sy}`;
  for (let i = 1; i <= nT; i++) d += ` A ${sx / 2} ${sx / 2} 0 0 1 ${x + w - i * sx} ${y + h}`;
  for (let i = 1; i <= nR; i++) d += ` A ${sy / 2} ${sy / 2} 0 0 1 ${x} ${y + h - i * sy}`;
  return d + ' Z';
}

export function cloudRadius(w: number, h: number) {
  return Math.max(4, Math.min(18, Math.min(Math.abs(w), Math.abs(h)) / 6));
}

export function arrowHead(a: Pt, b: Pt, size: number): Pt[] {
  const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const s = size;
  return [b, [b[0] - s * Math.cos(ang - 0.45), b[1] - s * Math.sin(ang - 0.45)], [b[0] - s * Math.cos(ang + 0.45), b[1] - s * Math.sin(ang + 0.45)]];
}

const ptsAttr = (pts: Pt[]) => pts.map((p) => p.join(',')).join(' ');

/** Approximate text box size in page units (used by callouts, text hit areas and export). */
export function textBox(text: string, fontSize: number) {
  const lines = (text || ' ').split('\n');
  const w = Math.max(...lines.map((l) => l.length)) * fontSize * 0.56 + fontSize * 0.8;
  const h = lines.length * fontSize * 1.25 + fontSize * 0.5;
  return { w, h, lines };
}

// ---------------------------------------------------------------- SVG rendering

interface ShapeProps {
  m: Pick<Markup, 'type' | 'geometry' | 'style' | 'text' | 'status' | 'link_sheet_number' | 'id'>;
  zoom: number;
  scale: Scale;
  /** for pins: number shown in the marker */
  label?: string;
}

/** Draws one markup in page coordinates. The parent <g> applies the zoom/pan transform. */
export function MarkupShape({ m, zoom, scale, label }: ShapeProps): ReactNode {
  const st = { ...DEFAULT_STYLE[m.type], ...m.style };
  const color = st.color ?? '#c0392b';
  const w = st.width ?? 2;
  const pts = m.geometry.points;
  const common = { stroke: color, strokeWidth: w, fill: 'none', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  const fs = st.fontSize ?? 18;
  const px = 1 / zoom; // one screen pixel in page units
  // Generous invisible stroke so thin markups are easy to tap.
  const hit = (el: ReactNode) => el;

  switch (m.type) {
    case 'pen':
    case 'highlighter':
      return hit(<polyline points={ptsAttr(pts)} {...common} strokeOpacity={st.opacity ?? 1} />);
    case 'line':
      return <line x1={pts[0][0]} y1={pts[0][1]} x2={pts[1]?.[0] ?? pts[0][0]} y2={pts[1]?.[1] ?? pts[0][1]} {...common} />;
    case 'arrow': {
      const b = pts[1] ?? pts[0];
      return (
        <>
          <line x1={pts[0][0]} y1={pts[0][1]} x2={b[0]} y2={b[1]} {...common} />
          <polygon points={ptsAttr(arrowHead(pts[0], b, Math.max(10, w * 5)))} fill={color} stroke={color} strokeWidth={w} strokeLinejoin="round" />
        </>
      );
    }
    case 'rect':
    case 'link': {
      const b = bbox(pts);
      return (
        <>
          <rect x={b.x} y={b.y} width={b.w} height={b.h} {...common} fill={st.fill ?? 'none'} fillOpacity={st.fill ? st.opacity ?? 0.3 : undefined} strokeDasharray={m.type === 'link' ? `${6} ${4}` : undefined} />
          {m.type === 'link' && (
            <text x={b.x + 4} y={b.y - 6} fontSize={Math.max(12, fs * 0.8)} fill={color} fontWeight={600}>
              → {m.link_sheet_number ?? 'sheet'}
            </text>
          )}
        </>
      );
    }
    case 'ellipse': {
      const b = bbox(pts);
      return <ellipse cx={b.x + b.w / 2} cy={b.y + b.h / 2} rx={b.w / 2} ry={b.h / 2} {...common} fill={st.fill ?? 'none'} fillOpacity={st.fill ? st.opacity ?? 0.3 : undefined} />;
    }
    case 'cloud': {
      const b = bbox(pts);
      return <path d={cloudPath(b.x, b.y, b.w, b.h, cloudRadius(b.w, b.h))} {...common} />;
    }
    case 'polygon':
      return <polygon points={ptsAttr(pts)} {...common} fill={st.fill ?? 'none'} fillOpacity={st.fill ? st.opacity ?? 0.3 : undefined} />;
    case 'text': {
      const { lines } = textBox(m.text ?? '', fs);
      return (
        <text x={pts[0][0]} y={pts[0][1] + fs} fontSize={fs} fill={color} fontFamily="IBM Plex Sans, Arial, sans-serif" style={{ whiteSpace: 'pre' }}>
          {lines.map((l, i) => (
            <tspan key={i} x={pts[0][0]} dy={i === 0 ? 0 : fs * 1.25}>
              {l || ' '}
            </tspan>
          ))}
        </text>
      );
    }
    case 'callout': {
      const anchor = pts[0];
      const box = pts[1] ?? pts[0];
      const tb = textBox(m.text ?? '', fs);
      const cx = Math.max(box[0], Math.min(anchor[0], box[0] + tb.w));
      const cy = Math.max(box[1], Math.min(anchor[1], box[1] + tb.h));
      return (
        <>
          <line x1={anchor[0]} y1={anchor[1]} x2={cx} y2={cy} {...common} />
          <polygon points={ptsAttr(arrowHead([cx, cy], anchor, Math.max(10, w * 5)))} fill={color} stroke={color} strokeWidth={w} />
          <rect x={box[0]} y={box[1]} width={tb.w} height={tb.h} fill="#ffffff" fillOpacity={0.92} stroke={color} strokeWidth={w} />
          <text x={box[0] + fs * 0.4} y={box[1] + fs * 1.05} fontSize={fs} fill={color} fontFamily="IBM Plex Sans, Arial, sans-serif">
            {tb.lines.map((l, i) => (
              <tspan key={i} x={box[0] + fs * 0.4} dy={i === 0 ? 0 : fs * 1.25}>
                {l || ' '}
              </tspan>
            ))}
          </text>
        </>
      );
    }
    case 'measure_length': {
      const a = pts[0];
      const b = pts[1] ?? pts[0];
      const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const tick = 8;
      const nx = -Math.sin(ang) * tick;
      const ny = Math.cos(ang) * tick;
      const txt = measurementText(m, scale) ?? '';
      const mx = (a[0] + b[0]) / 2;
      const my = (a[1] + b[1]) / 2;
      let deg = (ang * 180) / Math.PI;
      if (deg > 90 || deg < -90) deg += 180;
      return (
        <>
          <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} {...common} />
          <line x1={a[0] - nx} y1={a[1] - ny} x2={a[0] + nx} y2={a[1] + ny} {...common} />
          <line x1={b[0] - nx} y1={b[1] - ny} x2={b[0] + nx} y2={b[1] + ny} {...common} />
          <g transform={`translate(${mx} ${my}) rotate(${deg})`}>
            <rect x={-txt.length * fs * 0.3 - 4} y={-fs - 6} width={txt.length * fs * 0.6 + 8} height={fs + 4} fill="#ffffff" fillOpacity={0.85} />
            <text x={0} y={-6} fontSize={fs} textAnchor="middle" fill={color} fontWeight={600} fontFamily="IBM Plex Sans, Arial, sans-serif">
              {txt}
            </text>
          </g>
        </>
      );
    }
    case 'measure_area': {
      const b = bbox(pts);
      const txt = measurementText(m, scale) ?? '';
      return (
        <>
          <polygon points={ptsAttr(pts)} {...common} fill={st.fill ?? color} fillOpacity={st.opacity ?? 0.15} />
          <text x={b.x + b.w / 2} y={b.y + b.h / 2} fontSize={fs} textAnchor="middle" fill={color} fontWeight={600} fontFamily="IBM Plex Sans, Arial, sans-serif" paintOrder="stroke" stroke="#fff" strokeWidth={4}>
            {txt}
          </text>
        </>
      );
    }
    case 'count': {
      const r = 9;
      return (
        <>
          {pts.map((p, i) => (
            <g key={i}>
              <circle cx={p[0]} cy={p[1]} r={r} fill={color} fillOpacity={0.85} stroke="#fff" strokeWidth={1.5} />
              <text x={p[0]} y={p[1] + 4} fontSize={11} textAnchor="middle" fill="#fff" fontWeight={600}>
                {i + 1}
              </text>
            </g>
          ))}
        </>
      );
    }
    case 'stamp': {
      const b = bbox(pts);
      const sk = STAMPS[st.stamp ?? 'approved'];
      const size = Math.min(b.h * 0.45, (b.w / Math.max(6, sk.label.length)) * 1.6);
      return (
        <g opacity={0.9}>
          <rect x={b.x} y={b.y} width={b.w} height={b.h} fill="none" stroke={sk.color} strokeWidth={3} rx={4} />
          <rect x={b.x + 4} y={b.y + 4} width={b.w - 8} height={b.h - 8} fill="none" stroke={sk.color} strokeWidth={1} rx={2} />
          <text x={b.x + b.w / 2} y={b.y + b.h / 2 + size * 0.35} fontSize={size} textAnchor="middle" fill={sk.color} fontWeight={700} fontFamily="IBM Plex Sans, Arial, sans-serif" letterSpacing={1}>
            {sk.label}
          </text>
        </g>
      );
    }
    case 'issue':
    case 'photo': {
      // Pins keep a constant on-screen size.
      const r = 13 * px;
      const p = pts[0];
      const fill = m.type === 'photo' ? '#1f5fbf' : m.status === 'resolved' ? '#1e7a3c' : color;
      return (
        <g>
          <path d={`M ${p[0]} ${p[1]} l ${-r * 0.7} ${-r * 1.3} a ${r} ${r} 0 1 1 ${r * 1.4} 0 Z`} fill={fill} stroke="#fff" strokeWidth={1.5 * px} />
          <text x={p[0]} y={p[1] - r * 1.75} fontSize={12 * px} textAnchor="middle" fill="#fff" fontWeight={700} fontFamily="IBM Plex Sans, Arial, sans-serif">
            {m.type === 'photo' ? '▣' : label ?? '!'}
          </text>
        </g>
      );
    }
  }
}

/** Hit area: a transparent, thick version of the outline so thin lines are clickable. */
export function HitArea({ m, zoom }: { m: Pick<Markup, 'type' | 'geometry' | 'text' | 'style'>; zoom: number }): ReactNode {
  const pts = m.geometry.points;
  const fat = 12 / zoom;
  const p = { stroke: 'transparent', strokeWidth: fat, fill: 'transparent', pointerEvents: 'all' as const };
  const st = { ...DEFAULT_STYLE[m.type], ...m.style };
  switch (m.type) {
    case 'pen':
    case 'highlighter':
    case 'line':
    case 'arrow':
    case 'measure_length':
      return <polyline points={ptsAttr(pts)} {...p} fill="none" />;
    case 'text': {
      const tb = textBox(m.text ?? '', st.fontSize ?? 18);
      return <rect x={pts[0][0]} y={pts[0][1]} width={tb.w} height={tb.h} {...p} />;
    }
    case 'callout': {
      const tb = textBox(m.text ?? '', st.fontSize ?? 18);
      const b = pts[1] ?? pts[0];
      return (
        <>
          <rect x={b[0]} y={b[1]} width={tb.w} height={tb.h} {...p} />
          <polyline points={ptsAttr(pts)} {...p} fill="none" />
        </>
      );
    }
    case 'issue':
    case 'photo': {
      const r = 15 / zoom;
      return <circle cx={pts[0][0]} cy={pts[0][1] - r * 1.4} r={r * 1.2} {...p} />;
    }
    case 'count':
      return (
        <>
          {pts.map((q, i) => (
            <circle key={i} cx={q[0]} cy={q[1]} r={12} {...p} />
          ))}
        </>
      );
    case 'polygon':
    case 'measure_area':
      return <polygon points={ptsAttr(pts)} {...p} />;
    default: {
      const b = bbox(pts);
      return <rect x={b.x} y={b.y} width={b.w} height={b.h} {...p} fill={m.type === 'rect' || m.type === 'cloud' || m.type === 'ellipse' || m.type === 'link' ? 'none' : 'transparent'} />;
    }
  }
}

/** Bounding box of a markup in page units (for selection outline and zoom-to). */
export function markupBounds(m: Pick<Markup, 'type' | 'geometry' | 'text' | 'style'>, zoom: number) {
  const pts = m.geometry.points;
  const st = { ...DEFAULT_STYLE[m.type], ...m.style };
  if (m.type === 'text') {
    const tb = textBox(m.text ?? '', st.fontSize ?? 18);
    return { x: pts[0][0], y: pts[0][1], w: tb.w, h: tb.h };
  }
  if (m.type === 'callout') {
    const tb = textBox(m.text ?? '', st.fontSize ?? 18);
    const b = pts[1] ?? pts[0];
    return bbox([pts[0], b, [b[0] + tb.w, b[1] + tb.h]]);
  }
  if (m.type === 'issue' || m.type === 'photo') {
    const r = 13 / zoom;
    return { x: pts[0][0] - r, y: pts[0][1] - r * 2.6, w: r * 2, h: r * 2.6 };
  }
  const b = bbox(pts);
  const pad = m.type === 'count' ? 10 : 0;
  return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
}
