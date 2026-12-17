import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { fileUrl } from '../../lib/upload';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type { PDFDocumentProxy, PDFPageProxy };

/**
 * Loaded PDF documents, keyed by file id. Drawing sets are often one large
 * multi-page PDF, so the document is opened once and pages are rendered on
 * demand. PDF.js fetches byte ranges (the API supports HTTP Range), so a single
 * sheet of a 300 MB set does not require downloading the whole file.
 */
const docs = new Map<string, { promise: Promise<PDFDocumentProxy>; used: number }>();
const MAX_OPEN = 4;

function open(url: string) {
  return pdfjs.getDocument({
    url,
    isEvalSupported: false, // keep CSP strict: no eval in font rendering
    disableAutoFetch: true,
    rangeChunkSize: 1 << 20,
    withCredentials: true,
  }).promise;
}

export function loadPdf(fileId: string): Promise<PDFDocumentProxy> {
  const hit = docs.get(fileId);
  if (hit) {
    hit.used = Date.now();
    return hit.promise;
  }
  const promise = open(fileUrl(fileId));
  promise.catch(() => docs.delete(fileId));
  docs.set(fileId, { promise, used: Date.now() });
  if (docs.size > MAX_OPEN) {
    const oldest = [...docs.entries()].sort((a, b) => a[1].used - b[1].used)[0];
    docs.delete(oldest[0]);
    oldest[1].promise.then((d) => d.destroy()).catch(() => {});
  }
  return promise;
}

/** Open a local file (before upload) to read page count, sizes and title-block text. */
export function loadLocalPdf(data: ArrayBuffer): Promise<PDFDocumentProxy> {
  return pdfjs.getDocument({ data, isEvalSupported: false }).promise;
}

/** Page size in points with the page's own rotation applied — the markup coordinate space. */
export function pageSize(page: PDFPageProxy) {
  const v = page.getViewport({ scale: 1 });
  return { width: v.width, height: v.height };
}

/**
 * Render a page (or a region of it) to a canvas.
 * scale = output pixels per PDF point; (ox, oy) = top-left of the region in page points.
 */
export function renderRegion(page: PDFPageProxy, canvas: HTMLCanvasElement, scale: number, ox = 0, oy = 0, w?: number, h?: number) {
  const vp = page.getViewport({ scale });
  const width = Math.max(1, Math.round(w ?? vp.width));
  const height = Math.max(1, Math.round(h ?? vp.height));
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  const task = page.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -ox * scale, -oy * scale], background: '#ffffff' });
  return task;
}

/** Suggest a sheet number and title from the text of a page's title block. */
export async function guessSheetInfo(page: PDFPageProxy): Promise<{ number: string | null; title: string | null }> {
  const { width, height } = pageSize(page);
  const tc = await page.getTextContent();
  const vp = page.getViewport({ scale: 1 });
  type Item = { str: string; x: number; y: number; size: number };
  const items: Item[] = [];
  for (const it of tc.items) {
    if (!('str' in it) || !it.str.trim()) continue;
    const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
    items.push({ str: it.str.trim(), x, y, size: Math.hypot(it.transform[2], it.transform[3]) });
  }
  const sheetRe = /^[A-Z]{1,3}[-.\s]?\d{1,3}(?:\.\d{1,2})?[A-Z]?$/;
  // Title blocks sit along the right or bottom edge; prefer large text there.
  const inBlock = (i: Item) => i.x > width * 0.7 || i.y > height * 0.75;
  const nums = items.filter((i) => sheetRe.test(i.str) && inBlock(i)).sort((a, b) => b.size - a.size);
  const number = nums[0]?.str.replace(/\s/g, '') ?? null;
  let title: string | null = null;
  const label = items.find((i) => /^SHEET TITLE$|^DRAWING TITLE$|^TITLE$/i.test(i.str) && inBlock(i));
  if (label) {
    const below = items
      .filter((i) => i.y > label.y && i.y < label.y + 60 && Math.abs(i.x - label.x) < 40 && !/^SHEET$/i.test(i.str))
      .sort((a, b) => a.y - b.y)
      .slice(0, 2)
      .map((i) => i.str);
    if (below.length) title = titleCase(below.join(' '));
  }
  return { number, title };
}

function titleCase(s: string) {
  return s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
}
