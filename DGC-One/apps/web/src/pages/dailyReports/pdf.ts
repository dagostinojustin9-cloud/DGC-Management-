import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { fmtDate, fmtDateTime } from '../../lib/format';
import { fileUrl } from '../../lib/upload';
import type { ReportDetail } from './DailyReportsTab';

const MAROON = rgb(0x7a / 255, 0x1f / 255, 0x2b / 255);
const GRAY = rgb(0.35, 0.35, 0.35);
const LINE = rgb(0.8, 0.8, 0.8);
const W = 612;
const H = 792;
const M = 48;

/** Standard fonts only cover WinAnsi; replace anything else so the export never fails on a stray character. */
const clean = (s: string) => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/[^\x20-\x7e\xa0-\xff\n]/g, '?');

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of clean(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const t = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(t, size) > width && line) {
        out.push(line);
        line = word;
      } else line = t;
    }
    out.push(line);
  }
  return out;
}

/** Build the daily report PDF in the browser (photos included) and download it. */
export async function exportDailyReportPdf(d: ReportDetail) {
  const r = d.report;
  const doc = await PDFDocument.create();
  doc.setTitle(`Daily report ${r.report_date} - ${r.project_name}`);
  doc.setCreator('DGC One');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page: PDFPage = doc.addPage([W, H]);
  let y = H - M;
  let pageNo = 1;

  const footer = () => {
    page.drawText(clean(`${r.project_name} - Daily report ${r.report_date} - page ${pageNo}`), { x: M, y: 24, size: 8, font, color: GRAY });
    if (r.is_demo) page.drawText('FICTIONAL DEMONSTRATION DATA', { x: W - M - bold.widthOfTextAtSize('FICTIONAL DEMONSTRATION DATA', 8), y: 24, size: 8, font: bold, color: MAROON });
  };
  const ensure = (h: number) => {
    if (y - h < M) {
      footer();
      page = doc.addPage([W, H]);
      pageNo++;
      y = H - M;
    }
  };
  const text = (s: string, o: { size?: number; f?: PDFFont; color?: ReturnType<typeof rgb>; x?: number; width?: number } = {}) => {
    const size = o.size ?? 10;
    for (const line of wrap(s, o.f ?? font, size, o.width ?? W - 2 * M - (o.x ?? 0))) {
      ensure(size + 4);
      page.drawText(line, { x: M + (o.x ?? 0), y: y - size, size, font: o.f ?? font, color: o.color ?? rgb(0.1, 0.1, 0.1) });
      y -= size + 4;
    }
  };
  const heading = (s: string) => {
    ensure(30);
    y -= 8;
    page.drawText(clean(s.toUpperCase()), { x: M, y: y - 10, size: 9, font: bold, color: MAROON });
    y -= 14;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: LINE });
    y -= 6;
  };
  const table = (cols: { label: string; w: number; align?: 'right' }[], rows: string[][]) => {
    const row = (cells: string[], f: PDFFont) => {
      ensure(16);
      let x = M;
      cells.forEach((c, i) => {
        const col = cols[i];
        let s = clean(c);
        while (s && f.widthOfTextAtSize(s, 9) > col.w - 6) s = s.slice(0, -1);
        const tx = col.align === 'right' ? x + col.w - 6 - f.widthOfTextAtSize(s, 9) : x;
        page.drawText(s, { x: tx, y: y - 10, size: 9, font: f });
        x += col.w;
      });
      y -= 15;
    };
    row(cols.map((c) => c.label), bold);
    for (const r2 of rows) row(r2, font);
  };

  // Header
  page.drawRectangle({ x: 0, y: H - 6, width: W, height: 6, color: MAROON });
  page.drawText("D'AGOSTINO GENERAL CONTRACTORS, INC.", { x: M, y: y - 10, size: 9, font: bold, color: MAROON });
  y -= 30;
  text('Daily Report', { size: 20, f: bold });
  text(`${r.project_name}${r.project_number ? ` (${r.project_number})` : ''}`, { size: 12, f: bold });
  const addr = [r.project_address, r.project_city, r.project_state].filter(Boolean).join(', ');
  if (addr) text(addr, { color: GRAY });
  text(`${fmtDate(r.report_date)}  -  Status: ${r.status === 'rejected' ? 'returned' : r.status}`, { color: GRAY });

  const w = r.weather;
  heading('Weather');
  text(w ? [w.conditions, w.high != null ? `High ${w.high} F` : '', w.low != null ? `Low ${w.low} F` : '', w.precipitation ? `Precipitation: ${w.precipitation}` : '', w.wind ? `Wind: ${w.wind}` : '', w.impact && w.impact !== 'none' ? `Impact: ${w.impact === 'lost_day' ? 'lost day' : 'partial delay'}` : 'No weather impact'].filter(Boolean).join('  -  ') : 'Not recorded');

  const section = (title: string, body: string | null) => {
    if (!body?.trim()) return;
    heading(title);
    text(body);
  };
  section('Work performed', r.work_summary);
  section('Delays and issues', r.delays);

  heading('Labor');
  if (d.labor.length) {
    table([{ label: 'Name / company', w: 220 }, { label: 'Trade', w: 130 }, { label: 'Workers', w: 60, align: 'right' }, { label: 'Hours', w: 50, align: 'right' }, { label: 'Total', w: 56, align: 'right' }], d.labor.map((l) => [l.name, l.trade ?? '', String(l.workers), String(l.hours), String(Math.round(l.workers * l.hours * 100) / 100)]));
    const tw = d.labor.reduce((s, l) => s + l.workers, 0);
    const th = d.labor.reduce((s, l) => s + l.workers * l.hours, 0);
    text(`Total: ${tw} workers, ${Math.round(th * 10) / 10} worker-hours`, { f: bold });
  } else text('None recorded', { color: GRAY });

  if (d.equipment.length) {
    heading('Equipment');
    table([{ label: 'Equipment', w: 330 }, { label: 'Hours', w: 60, align: 'right' }, { label: 'Idle', w: 50 }, { label: 'Notes', w: 76 }], d.equipment.map((e) => [e.name, String(e.hours), e.idle ? 'Yes' : '', e.notes ?? '']));
  }
  section('Visitors and inspections', r.visitors);
  section('Deliveries', r.deliveries);
  section('Safety', r.safety_notes);

  heading('Sign-off');
  text(`Prepared by: ${r.submitted_by_name ?? r.created_by_name ?? '-'}${r.submitted_at ? `  (${fmtDateTime(r.submitted_at)})` : ''}`);
  text(`Approved by: ${r.approved_by_name ?? 'Not approved'}${r.approved_at ? `  (${fmtDateTime(r.approved_at)})` : ''}`);

  // Photos: two per row, fetched through the authenticated file endpoint.
  if (d.photos.length) {
    heading(`Photos (${d.photos.length})`);
    const cw = (W - 2 * M - 12) / 2;
    let col = 0;
    for (const p of d.photos) {
      try {
        const res = await fetch(fileUrl(p.file_id), { credentials: 'same-origin' });
        if (!res.ok) continue;
        const bytes = new Uint8Array(await res.arrayBuffer());
        const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
        const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8;
        if (!isPng && !isJpg) continue; // WebP/HEIC cannot be embedded by pdf-lib
        const img = isPng ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        const s = Math.min(cw / img.width, 170 / img.height);
        const h = img.height * s + (p.caption ? 14 : 0);
        if (col === 0) ensure(h + 10);
        const x = M + col * (cw + 12);
        page.drawImage(img, { x, y: y - img.height * s, width: img.width * s, height: img.height * s });
        if (p.caption) page.drawText(clean(p.caption).slice(0, 70), { x, y: y - img.height * s - 11, size: 8, font, color: GRAY });
        if (col === 1) y -= 196;
        col = 1 - col;
      } catch {
        /* skip photos that fail to load */
      }
    }
    if (col === 1) y -= 196;
  }
  footer();
  const bytes = await doc.save();
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `Daily report ${r.report_date} ${r.project_name.replace(/[^\w\- ]+/g, '')}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
