import { useEffect, useRef, useState } from 'react';
import { loadPdf, pageSize, renderRegion, type PDFDocumentProxy } from '../pages/drawings/pdf';
import { Spinner } from './ui';

/** Read-only PDF preview: renders pages to canvases as they scroll into view. */
export function PdfPreview({ fileId, height = '72vh' }: { fileId: string; height?: string }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    setDoc(null);
    setErr(null);
    loadPdf(fileId)
      .then((d) => live && setDoc(d))
      .catch((e) => live && setErr(String(e?.message ?? e)));
    return () => {
      live = false;
    };
  }, [fileId]);
  if (err) return <div className="alert alert-danger" style={{ margin: 12 }}>This PDF could not be displayed ({err}). Download it to open it.</div>;
  if (!doc) return <div style={{ height, display: 'grid', placeItems: 'center' }}><Spinner /></div>;
  const n = Math.min(doc.numPages, 200);
  return (
    <div ref={wrap} style={{ height, overflow: 'auto', background: 'var(--surface-3)', padding: 12 }}>
      {Array.from({ length: n }, (_, i) => (
        <PdfPage key={i} doc={doc} index={i} root={wrap} />
      ))}
      {doc.numPages > n && <div className="small muted" style={{ textAlign: 'center' }}>Showing the first {n} of {doc.numPages} pages. Download the file to see all pages.</div>}
    </div>
  );
}

function PdfPage({ doc, index, root }: { doc: PDFDocumentProxy; index: number; root: React.RefObject<HTMLDivElement | null> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ratio, setRatio] = useState(11 / 8.5);
  const [visible, setVisible] = useState(index < 2);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && setVisible(true), { root: root.current, rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);
  useEffect(() => {
    if (!visible) return;
    let task: { cancel: () => void } | null = null;
    doc.getPage(index + 1).then((p) => {
      const sz = pageSize(p);
      setRatio(sz.height / sz.width);
      const width = (canvas.current?.parentElement?.clientWidth ?? 800) * Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.current) task = renderRegion(p, canvas.current, width / sz.width);
    });
    return () => task?.cancel();
  }, [visible, doc, index]);
  return (
    <div style={{ maxWidth: 1000, margin: '0 auto 12px', background: '#fff', boxShadow: 'var(--shadow-1)', aspectRatio: `1 / ${ratio}` }}>
      <canvas ref={canvas} style={{ width: '100%', height: '100%', display: 'block' }} aria-label={`Page ${index + 1}`} />
    </div>
  );
}
