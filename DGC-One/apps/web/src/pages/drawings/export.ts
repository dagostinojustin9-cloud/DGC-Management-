import { LineCapStyle, PDFDocument, StandardFonts, degrees, rgb, type PDFPage, type PDFFont } from 'pdf-lib';
import { fileUrl } from '../../lib/upload';
import { DEFAULT_STYLE, STAMPS, arrowHead, bbox, cloudRadius, measurementText, textBox, type Markup, type Pt, type Scale } from './markups';
import type { PDFPageProxy } from './pdf';

const hex = (h: string) => {
  const n = parseInt(h.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

/**
 * Build a single-sheet PDF with markups drawn into the page as vector graphics.
 * Markup coordinates (viewport space) are converted to PDF user space through the
 * PDF.js viewport, so rotated pages and offset media boxes come out right.
 */
export async function exportSheetWithMarkups(opts: {
  fileId: string;
  pageIndex: number;
  page: PDFPageProxy;
  markups: Markup[];
  scale: Scale;
  title: string;
  footer: string;
}): Promise<Blob> {
  const src = await fetch(fileUrl(opts.fileId), { credentials: 'same-origin' }).then((r) => {
    if (!r.ok) throw new Error('Could not download the drawing.');
    return r.arrayBuffer();
  });
  const srcDoc = await PDFDocument.load(src, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  out.setTitle(opts.title);
  out.setProducer('DGC One');
  const [pg] = await out.copyPages(srcDoc, [opts.pageIndex]);
  out.addPage(pg);
  const font = await out.embedFont(StandardFonts.Helvetica);
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  const vp = opts.page.getViewport({ scale: 1 });
  const rot = ((opts.page.rotate % 360) + 360) % 360;
  const P = (p: Pt) => vp.convertToPdfPoint(p[0], p[1]) as [number, number];
  for (const m of opts.markups) drawMarkup(pg, m, P, rot, font, bold, opts.scale);
  // Footer stamp so printed copies are traceable.
  const [fx, fy] = P([12, vp.height - 10]);
  pg.drawText(opts.footer, { x: fx, y: fy, size: 7, font, color: rgb(0.35, 0.35, 0.4), rotate: degrees(rot) });
  const bytes = await out.save();
  return new Blob([bytes as BlobPart], { type: 'application/pdf' });
}

function drawMarkup(pg: PDFPage, m: Markup, P: (p: Pt) => [number, number], rot: number, font: PDFFont, bold: PDFFont, scale: Scale) {
  const st = { ...DEFAULT_STYLE[m.type], ...m.style };
  const color = hex(st.color ?? '#c0392b');
  const w = st.width ?? 2;
  const pts = m.geometry.points;
  const opacity = st.opacity ?? 1;
  const poly = (ps: Pt[], closed = false, fill?: string | null, fillOpacity = 0.3, thickness = w, col = color, strokeOpacity = 1) => {
    if (ps.length < 2) return;
    const q = ps.map(P);
    // drawSvgPath flips y; feed negated y with origin at 0,0 to land on PDF coordinates.
    const d = `M ${q[0][0]} ${-q[0][1]} ` + q.slice(1).map(([x, y]) => `L ${x} ${-y}`).join(' ') + (closed ? ' Z' : '');
    pg.drawSvgPath(d, {
      x: 0,
      y: 0,
      borderColor: col,
      borderWidth: thickness,
      borderOpacity: strokeOpacity,
      color: fill ? hex(fill) : undefined,
      opacity: fill ? fillOpacity : undefined,
      borderLineCap: LineCapStyle.Round,
    });
  };
  const text = (s: string, at: Pt, size: number, f = font, col = color) => {
    const [x, y] = P([at[0], at[1] + size]);
    pg.drawText(s, { x, y, size, font: f, color: col, rotate: degrees(rot) });
  };
  const rectPts = (b: { x: number; y: number; w: number; h: number }): Pt[] => [
    [b.x, b.y],
    [b.x + b.w, b.y],
    [b.x + b.w, b.y + b.h],
    [b.x, b.y + b.h],
  ];
  const ellipsePts = (b: { x: number; y: number; w: number; h: number }, n = 64): Pt[] =>
    Array.from({ length: n }, (_, i) => [b.x + b.w / 2 + (b.w / 2) * Math.cos((i / n) * 2 * Math.PI), b.y + b.h / 2 + (b.h / 2) * Math.sin((i / n) * 2 * Math.PI)] as Pt);

  switch (m.type) {
    case 'pen':
    case 'highlighter':
    case 'line':
      poly(pts, false, null, 0, w, color, opacity);
      break;
    case 'arrow':
      poly(pts.slice(0, 2));
      poly(arrowHead(pts[0], pts[1] ?? pts[0], Math.max(10, w * 5)), true, st.color ?? '#c0392b', 1);
      break;
    case 'rect':
    case 'link': {
      const b = bbox(pts);
      poly(rectPts(b), true, st.fill ?? null, st.opacity ?? 0.3);
      if (m.type === 'link') text(`→ ${m.link_sheet_number ?? ''}`, [b.x + 4, b.y - 18], 12, bold);
      break;
    }
    case 'ellipse':
      poly(ellipsePts(bbox(pts)), true, st.fill ?? null, st.opacity ?? 0.3);
      break;
    case 'polygon':
      poly(pts, true, st.fill ?? null, st.opacity ?? 0.3);
      break;
    case 'cloud': {
      const b = bbox(pts);
      const r = cloudRadius(b.w, b.h);
      const out: Pt[] = [];
      const edge = (x0: number, y0: number, x1: number, y1: number, nx: number, ny: number) => {
        const len = Math.hypot(x1 - x0, y1 - y0);
        const n = Math.max(1, Math.round(len / (2 * r)));
        for (let i = 0; i < n; i++) {
          const sx = x0 + ((x1 - x0) * i) / n;
          const sy = y0 + ((y1 - y0) * i) / n;
          const ex = x0 + ((x1 - x0) * (i + 1)) / n;
          const ey = y0 + ((y1 - y0) * (i + 1)) / n;
          const cx = (sx + ex) / 2;
          const cy = (sy + ey) / 2;
          const rr = Math.hypot(ex - sx, ey - sy) / 2;
          for (let k = 0; k <= 8; k++) {
            const a = Math.PI * (k / 8);
            // Half circle from start to end, bulging along the outward normal.
            const ux = (sx - cx) / rr;
            const uy = (sy - cy) / rr;
            out.push([cx + rr * (ux * Math.cos(a) + nx * Math.sin(a)), cy + rr * (uy * Math.cos(a) + ny * Math.sin(a))]);
          }
        }
      };
      edge(b.x, b.y, b.x + b.w, b.y, 0, -1);
      edge(b.x + b.w, b.y, b.x + b.w, b.y + b.h, 1, 0);
      edge(b.x + b.w, b.y + b.h, b.x, b.y + b.h, 0, 1);
      edge(b.x, b.y + b.h, b.x, b.y, -1, 0);
      poly(out, true);
      break;
    }
    case 'text': {
      const fs = st.fontSize ?? 18;
      (m.text ?? '').split('\n').forEach((l, i) => text(l, [pts[0][0], pts[0][1] + i * fs * 1.25], fs));
      break;
    }
    case 'callout': {
      const fs = st.fontSize ?? 18;
      const tb = textBox(m.text ?? '', fs);
      const box = pts[1] ?? pts[0];
      poly(rectPts({ x: box[0], y: box[1], w: tb.w, h: tb.h }), true, '#ffffff', 0.92);
      const cx = Math.max(box[0], Math.min(pts[0][0], box[0] + tb.w));
      const cy = Math.max(box[1], Math.min(pts[0][1], box[1] + tb.h));
      poly([[cx, cy], pts[0]]);
      poly(arrowHead([cx, cy], pts[0], Math.max(10, w * 5)), true, st.color ?? '#1f5fbf', 1);
      tb.lines.forEach((l, i) => text(l, [box[0] + fs * 0.4, box[1] + fs * 0.25 + i * fs * 1.25], fs));
      break;
    }
    case 'measure_length':
    case 'measure_area': {
      poly(pts, m.type === 'measure_area', m.type === 'measure_area' ? st.color ?? '#1f7a3a' : null, st.opacity ?? 0.15);
      const t = measurementText(m, scale) ?? '';
      const b = bbox(pts);
      text(t, [b.x + b.w / 2 - t.length * 4, b.y + b.h / 2 - 22], st.fontSize ?? 16, bold);
      break;
    }
    case 'count':
      pts.forEach((p, i) => {
        poly(ellipsePts({ x: p[0] - 9, y: p[1] - 9, w: 18, h: 18 }, 24), true, st.color ?? '#7d3c98', 0.85, 1);
        text(String(i + 1), [p[0] - 3.5, p[1] - 7], 10, bold, rgb(1, 1, 1));
      });
      break;
    case 'stamp': {
      const b = bbox(pts);
      const sk = STAMPS[st.stamp ?? 'approved'];
      const c = hex(sk.color);
      poly(rectPts(b), true, null, 0, 3, c);
      const size = Math.min(b.h * 0.45, (b.w / Math.max(6, sk.label.length)) * 1.6);
      text(sk.label, [b.x + (b.w - bold.widthOfTextAtSize(sk.label, size)) / 2, b.y + b.h / 2 - size * 0.65], size, bold, c);
      break;
    }
    case 'issue':
    case 'photo': {
      const p = pts[0];
      const c = m.type === 'photo' ? '#1f5fbf' : m.status === 'resolved' ? '#1e7a3c' : st.color ?? '#c0392b';
      poly(ellipsePts({ x: p[0] - 9, y: p[1] - 27, w: 18, h: 18 }, 24), true, c, 1, 1, hex(c));
      poly([p, [p[0] - 6, p[1] - 14], [p[0] + 6, p[1] - 14]], true, c, 1, 1, hex(c));
      if (m.text) text(m.text.slice(0, 80), [p[0] + 14, p[1] - 30], 9, font, hex(c));
      break;
    }
  }
}
