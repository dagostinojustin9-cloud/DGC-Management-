import { useEffect, useRef, useState } from 'react';
import { renderRegion, type PDFPageProxy } from './pdf';

export interface View {
  zoom: number; // screen px per page point
  x: number; // screen offset of page origin
  y: number;
}

export type CompareMode = 'overlay' | 'swipe';

interface Props {
  page: PDFPageProxy;
  size: { width: number; height: number }; // page size in points (scale 1)
  view: View;
  box: { w: number; h: number }; // container size in CSS px
  compare?: { page: PDFPageProxy; size: { width: number; height: number }; mode: CompareMode; swipe: number } | null;
  onRendered?: () => void;
}

type Task = { cancel: () => void; promise: Promise<unknown> };

const isSmallDevice = () => Math.min(screen.width, screen.height) < 820;

/**
 * Two-layer PDF renderer:
 *  - a base bitmap of the whole sheet (rendered once, scaled by CSS while panning/zooming)
 *  - a "detail" bitmap of just the visible area at full device resolution,
 *    re-rendered shortly after the view stops moving.
 * This keeps line work crisp at any zoom without allocating huge canvases (iPad/phone safe).
 *
 * Revision comparison:
 *  - overlay: both revisions are composited; unchanged linework is black, content only
 *    in the OLDER revision is red, content only in the NEWER (current view) is blue.
 *  - swipe: the older revision is shown on the right of a draggable divider.
 */
export function PdfLayer({ page, size, view, box, compare, onRendered }: Props) {
  const base = useRef<HTMLCanvasElement>(null);
  const base2 = useRef<HTMLCanvasElement>(null);
  const detail = useRef<HTMLCanvasElement>(null);
  const detail2 = useRef<HTMLCanvasElement>(null);
  const [baseScale, setBaseScale] = useState(1);
  const [region, setRegion] = useState<{ ox: number; oy: number; w: number; h: number } | null>(null);
  const tasks = useRef<Task[]>([]);
  const detailTasks = useRef<Task[]>([]);
  const mode = compare?.mode ?? null;

  // ---------------------------------------------------------- base render
  useEffect(() => {
    let cancelled = false;
    tasks.current.forEach((t) => t.cancel());
    tasks.current = [];
    const maxPx = isSmallDevice() ? 2400 : 4600;
    const s = Math.min(maxPx / Math.max(size.width, size.height), 3);
    setBaseScale(s);
    setRegion(null);
    (async () => {
      try {
        if (mode === 'overlay' && compare) {
          const a = document.createElement('canvas');
          const b = document.createElement('canvas');
          const ta = renderRegion(page, a, s);
          const tb = renderRegion(compare.page, b, s * (size.width / compare.size.width));
          tasks.current.push(ta, tb);
          await Promise.all([ta.promise, tb.promise]);
          if (cancelled || !base.current) return;
          composite(base.current, a, b);
        } else {
          const t = renderRegion(page, base.current!, s);
          tasks.current.push(t);
          if (mode === 'swipe' && compare && base2.current) {
            const t2 = renderRegion(compare.page, base2.current, s * (size.width / compare.size.width));
            tasks.current.push(t2);
            await t2.promise;
          }
          await t.promise;
        }
        if (!cancelled) onRendered?.();
      } catch (e) {
        if (!isCancel(e)) console.error(e);
      }
    })();
    return () => {
      cancelled = true;
      tasks.current.forEach((t) => t.cancel());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, compare?.page, mode, size.width, size.height]);

  // ---------------------------------------------------------- detail render (debounced)
  useEffect(() => {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const s = view.zoom * dpr;
    detailTasks.current.forEach((t) => t.cancel());
    if (s <= baseScale * 1.05) {
      setRegion(null);
      return;
    }
    const timer = setTimeout(async () => {
      const ox = Math.max(0, -view.x / view.zoom);
      const oy = Math.max(0, -view.y / view.zoom);
      const ex = Math.min(size.width, (box.w - view.x) / view.zoom);
      const ey = Math.min(size.height, (box.h - view.y) / view.zoom);
      const w = ex - ox;
      const h = ey - oy;
      if (w <= 0 || h <= 0) return;
      try {
        if (mode === 'overlay' && compare) {
          const a = document.createElement('canvas');
          const b = document.createElement('canvas');
          const k = size.width / compare.size.width;
          const ta = renderRegion(page, a, s, ox, oy, w * s, h * s);
          const tb = renderRegion(compare.page, b, s * k, ox / k, oy / k, w * s, h * s);
          detailTasks.current = [ta, tb];
          await Promise.all([ta.promise, tb.promise]);
          composite(detail.current!, a, b);
        } else {
          const t = renderRegion(page, detail.current!, s, ox, oy, w * s, h * s);
          detailTasks.current = [t];
          if (mode === 'swipe' && compare && detail2.current) {
            const k = size.width / compare.size.width;
            const t2 = renderRegion(compare.page, detail2.current, s * k, ox / k, oy / k, w * s, h * s);
            detailTasks.current.push(t2);
            await t2.promise;
          }
          await t.promise;
        }
        setRegion({ ox, oy, w, h });
      } catch (e) {
        if (!isCancel(e)) console.error(e);
      }
    }, 160);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.zoom, view.x, view.y, box.w, box.h, page, compare?.page, mode, baseScale]);

  const pageStyle = {
    position: 'absolute' as const,
    left: 0,
    top: 0,
    width: size.width * view.zoom,
    height: size.height * view.zoom,
    transform: `translate(${view.x}px, ${view.y}px)`,
    transformOrigin: '0 0',
    background: '#fff',
    boxShadow: '0 1px 6px rgba(0,0,0,.25)',
  };
  const detailStyle = region
    ? {
        position: 'absolute' as const,
        left: 0,
        top: 0,
        width: region.w * view.zoom,
        height: region.h * view.zoom,
        transform: `translate(${view.x + region.ox * view.zoom}px, ${view.y + region.oy * view.zoom}px)`,
        transformOrigin: '0 0',
      }
    : { display: 'none' };
  const swipeX = compare && mode === 'swipe' ? compare.swipe * box.w : 0;

  return (
    <>
      <canvas ref={base} style={pageStyle} aria-hidden />
      <canvas ref={detail} style={detailStyle} aria-hidden />
      {mode === 'swipe' && (
        <div style={{ position: 'absolute', inset: 0, clipPath: `inset(0 0 0 ${swipeX}px)`, pointerEvents: 'none' }}>
          <canvas ref={base2} style={pageStyle} aria-hidden />
          <canvas ref={detail2} style={detailStyle} aria-hidden />
        </div>
      )}
    </>
  );
}

function isCancel(e: unknown) {
  return !!e && typeof e === 'object' && 'name' in e && (e as { name: string }).name === 'RenderingCancelledException';
}

/** Overlay comparison: R = newer ink, B = older ink → black where equal, red = only old, blue = only new. */
function composite(target: HTMLCanvasElement, a: HTMLCanvasElement, b: HTMLCanvasElement) {
  const w = a.width;
  const h = a.height;
  target.width = w;
  target.height = h;
  const ctx = target.getContext('2d')!;
  const A = a.getContext('2d')!.getImageData(0, 0, w, h);
  const bctx = b.getContext('2d')!;
  const B = bctx.getImageData(0, 0, Math.min(w, b.width), Math.min(h, b.height));
  const out = ctx.createImageData(w, h);
  const ad = A.data;
  const bd = B.data;
  const od = out.data;
  const bw = B.width;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const la = (ad[i] * 0.3 + ad[i + 1] * 0.59 + ad[i + 2] * 0.11) / 255;
      let lb = 1;
      if (x < bw && y < B.height) {
        const j = (y * bw + x) * 4;
        lb = (bd[j] * 0.3 + bd[j + 1] * 0.59 + bd[j + 2] * 0.11) / 255;
      }
      const inkNew = 1 - la; // current revision (page)
      const inkOld = 1 - lb; // compared (older) revision
      od[i] = 255 * (1 - inkNew); // red channel survives where only old ink
      od[i + 1] = 255 * (1 - Math.max(inkNew, inkOld));
      od[i + 2] = 255 * (1 - inkOld); // blue channel survives where only new ink
      od[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
}
