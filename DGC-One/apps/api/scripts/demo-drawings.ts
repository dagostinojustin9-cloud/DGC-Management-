/**
 * Generates FICTIONAL demonstration construction drawings (original artwork,
 * drawn here with pdf-lib, free to use) and loads them into local R2 + D1.
 *
 *   npm run db:seed:drawings:local     (after db:seed:local)
 *
 * Output: a 4-sheet "Issued for Construction" set (revision 0) and a revision 1
 * package for the Riverside Medical Office Building (Demo) project, with a few
 * sample markups, so the viewer, revision comparison and approvals can be tried.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts, rgb, degrees, type PDFFont, type PDFPage } from 'pdf-lib';

const PROJECT = 'prj_demo_medical';
const OUT = join(process.cwd(), '.wrangler', 'demo');
mkdirSync(OUT, { recursive: true });

const W = 2592; // 36" x 24" (ARCH D) in points
const H = 1728;
const FT = 9; // 1/8" = 1'-0"  →  1 ft = 9 pt
const INK = rgb(0.1, 0.1, 0.12);
const LIGHT = rgb(0.45, 0.45, 0.5);
const RED = rgb(0.75, 0.1, 0.12);

interface Ctx {
  page: PDFPage;
  font: PDFFont;
  bold: PDFFont;
}
// Top-left based helpers (PDF space is bottom-left).
const Y = (y: number) => H - y;
function line(c: Ctx, x1: number, y1: number, x2: number, y2: number, t = 1, color = INK) {
  c.page.drawLine({ start: { x: x1, y: Y(y1) }, end: { x: x2, y: Y(y2) }, thickness: t, color });
}
function rect(c: Ctx, x: number, y: number, w: number, h: number, t = 1, color = INK, fill?: ReturnType<typeof rgb>) {
  c.page.drawRectangle({ x, y: Y(y + h), width: w, height: h, borderWidth: t, borderColor: color, color: fill });
}
function text(c: Ctx, s: string, x: number, y: number, size = 10, bold = false, color = INK) {
  c.page.drawText(s, { x, y: Y(y) - size * 0.8, size, font: bold ? c.bold : c.font, color });
}
function ctext(c: Ctx, s: string, cx: number, y: number, size = 10, bold = false, color = INK) {
  const f = bold ? c.bold : c.font;
  text(c, s, cx - f.widthOfTextAtSize(s, size) / 2, y, size, bold, color);
}
function circle(c: Ctx, cx: number, cy: number, r: number, t = 1) {
  c.page.drawCircle({ x: cx, y: Y(cy), size: r, borderWidth: t, borderColor: INK });
}
function arc(c: Ctx, cx: number, cy: number, r: number, a0: number, a1: number, t = 0.6) {
  const n = 16;
  for (let i = 0; i < n; i++) {
    const t0 = a0 + ((a1 - a0) * i) / n;
    const t1 = a0 + ((a1 - a0) * (i + 1)) / n;
    line(c, cx + r * Math.cos(t0), cy + r * Math.sin(t0), cx + r * Math.cos(t1), cy + r * Math.sin(t1), t, INK);
  }
}

function frame(c: Ctx, number: string, title: string, rev: string, revs: { rev: string; date: string; desc: string }[], scale: string) {
  rect(c, 36, 36, W - 72, H - 72, 2.5);
  const tbx = W - 36 - 300;
  line(c, tbx, 36, tbx, H - 36, 2);
  // Title block
  let y = 56;
  text(c, "D'AGOSTINO GENERAL", tbx + 16, y, 20, true);
  text(c, 'CONTRACTORS, INC.', tbx + 16, (y += 24), 20, true);
  text(c, 'DEMONSTRATION DATA — FICTIONAL', tbx + 16, (y += 30), 10, true, RED);
  line(c, tbx, (y += 22), W - 36, y, 1);
  text(c, 'PROJECT', tbx + 16, (y += 12), 8, false, LIGHT);
  text(c, 'RIVERSIDE MEDICAL OFFICE', tbx + 16, (y += 14), 14, true);
  text(c, 'BUILDING (DEMO)', tbx + 16, (y += 18), 14, true);
  text(c, '100 Example Avenue, Springfield (fictional)', tbx + 16, (y += 20), 9);
  text(c, 'Job No. DEMO-2601', tbx + 16, (y += 14), 9);
  line(c, tbx, (y += 20), W - 36, y, 1);
  text(c, 'REVISIONS', tbx + 16, (y += 12), 8, false, LIGHT);
  y += 14;
  text(c, 'REV', tbx + 16, y, 8, true);
  text(c, 'DATE', tbx + 56, y, 8, true);
  text(c, 'DESCRIPTION', tbx + 130, y, 8, true);
  for (const r of revs) {
    y += 14;
    text(c, r.rev, tbx + 20, y, 9);
    text(c, r.date, tbx + 56, y, 9);
    text(c, r.desc, tbx + 130, y, 9);
  }
  y = H - 330;
  line(c, tbx, y, W - 36, y, 1);
  text(c, 'NOT FOR CONSTRUCTION', tbx + 16, y + 14, 12, true, RED);
  text(c, 'Sample drawing generated for software', tbx + 16, y + 34, 9);
  text(c, 'demonstration. Not a real building.', tbx + 16, y + 46, 9);
  line(c, tbx, y + 70, W - 36, y + 70, 1);
  text(c, 'SCALE', tbx + 16, y + 82, 8, false, LIGHT);
  text(c, scale, tbx + 16, y + 96, 12, true);
  text(c, 'DRAWN BY', tbx + 160, y + 82, 8, false, LIGHT);
  text(c, 'DGC One (demo)', tbx + 160, y + 96, 10);
  line(c, tbx, y + 122, W - 36, y + 122, 1);
  text(c, 'SHEET TITLE', tbx + 16, y + 134, 8, false, LIGHT);
  const words = title.toUpperCase().split(' ');
  let l1 = '';
  let l2 = '';
  for (const w of words) (l1.length + w.length < 22 && !l2 ? (l1 += (l1 ? ' ' : '') + w) : (l2 += (l2 ? ' ' : '') + w));
  text(c, l1, tbx + 16, y + 150, 16, true);
  if (l2) text(c, l2, tbx + 16, y + 170, 16, true);
  line(c, tbx, y + 200, W - 36, y + 200, 1);
  text(c, 'SHEET', tbx + 16, y + 212, 8, false, LIGHT);
  text(c, number, tbx + 16, y + 226, 44, true);
  text(c, `REV ${rev}`, tbx + 200, y + 250, 14, true);
}

function grid(c: Ctx, ox: number, oy: number, xs: number[], ys: number[], labelsX: string[], labelsY: string[]) {
  const ext = 40;
  const x0 = ox + xs[0] * FT;
  const x1 = ox + xs[xs.length - 1] * FT;
  const y0 = oy + ys[0] * FT;
  const y1 = oy + ys[ys.length - 1] * FT;
  xs.forEach((gx, i) => {
    const x = ox + gx * FT;
    for (let y = y0 - ext; y < y1 + ext; y += 14) line(c, x, y, x, Math.min(y + 8, y1 + ext), 0.4, LIGHT);
    circle(c, x, y0 - ext - 14, 14, 1);
    ctext(c, labelsX[i], x, y0 - ext - 20, 12, true);
  });
  ys.forEach((gy, i) => {
    const y = oy + gy * FT;
    for (let x = x0 - ext; x < x1 + ext; x += 14) line(c, x, y, Math.min(x + 8, x1 + ext), y, 0.4, LIGHT);
    circle(c, x0 - ext - 14, y, 14, 1);
    ctext(c, labelsY[i], x0 - ext - 14, y - 6, 12, true);
  });
}

function wall(c: Ctx, ox: number, oy: number, x1: number, y1: number, x2: number, y2: number, thick = 0.5) {
  // Double-line wall, thickness in feet
  const t = (thick * FT) / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * t;
  const ny = (dx / len) * t;
  const ax = ox + x1 * FT;
  const ay = oy + y1 * FT;
  const bx = ox + x2 * FT;
  const by = oy + y2 * FT;
  line(c, ax + nx, ay + ny, bx + nx, by + ny, 1.2);
  line(c, ax - nx, ay - ny, bx - nx, by - ny, 1.2);
}

function door(c: Ctx, ox: number, oy: number, x: number, y: number, w: number, dir: 'n' | 's' | 'e' | 'w') {
  const px = ox + x * FT;
  const py = oy + y * FT;
  const r = w * FT;
  const map = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] } as const;
  const [dx, dy] = map[dir];
  line(c, px, py, px + dx * r, py + dy * r, 1);
  const base = Math.atan2(dy, dx);
  arc(c, px, py, r, base, base + (dir === 'n' || dir === 'w' ? Math.PI / 2 : -Math.PI / 2) * (dir === 'w' || dir === 's' ? -1 : 1));
}

function room(c: Ctx, ox: number, oy: number, x: number, y: number, name: string, num: string) {
  ctext(c, name.toUpperCase(), ox + x * FT, oy + y * FT - 8, 10, true);
  rect(c, ox + x * FT - 18, oy + y * FT + 6, 36, 14, 0.6);
  ctext(c, num, ox + x * FT, oy + y * FT + 9, 9);
}

function dimension(c: Ctx, ox: number, oy: number, x1: number, x2: number, y: number, label: string) {
  const a = ox + x1 * FT;
  const b = ox + x2 * FT;
  const yy = oy + y * FT;
  line(c, a, yy, b, yy, 0.5);
  line(c, a, yy - 6, a, yy + 6, 0.5);
  line(c, b, yy - 6, b, yy + 6, 0.5);
  line(c, a - 4, yy + 4, a + 4, yy - 4, 1);
  line(c, b - 4, yy + 4, b + 4, yy - 4, 1);
  ctext(c, label, (a + b) / 2, yy - 14, 9);
}

function northArrow(c: Ctx, x: number, y: number) {
  circle(c, x, y, 26, 1);
  c.page.drawSvgPath(`M 0 -24 L 10 14 L 0 6 L -10 14 Z`, { x, y: Y(y), color: INK, borderColor: INK });
  ctext(c, 'N', x, y - 46, 12, true);
}

function cloud(c: Ctx, x: number, y: number, w: number, h: number) {
  // Scalloped revision cloud: outward half-arcs along each edge.
  const r = 10;
  const P = Math.PI;
  for (let i = x; i < x + w - 1; i += r * 2) arc(c, i + r, y, r, P, 2 * P, 1.2);
  for (let j = y; j < y + h - 1; j += r * 2) arc(c, x + w, j + r, r, -P / 2, P / 2, 1.2);
  for (let i = x + w; i > x + 1; i -= r * 2) arc(c, i - r, y + h, r, 0, P, 1.2);
  for (let j = y + h; j > y + 1; j -= r * 2) arc(c, x, j - r, r, P / 2, (3 * P) / 2, 1.2);
  // delta
  const dx = x + w + 18;
  const dy = y - 6;
  c.page.drawSvgPath('M 0 -14 L 14 10 L -14 10 Z', { x: dx, y: Y(dy), borderColor: INK, borderWidth: 1.2 });
  ctext(c, '1', dx, dy - 4, 10, true);
}

// ---------------------------------------------------------------- Sheets

const OX = 560; // plan origin
const OY = 420;
const XS = [0, 24, 48, 72, 96, 120];
const YS = [0, 26, 54, 80];

function floorPlan(c: Ctx, rev1: boolean) {
  grid(c, OX, OY, XS, YS, ['A', 'B', 'C', 'D', 'E', 'F'], ['1', '2', '3', '4']);
  // Exterior walls (12")
  wall(c, OX, OY, 0, 0, 120, 0, 1);
  wall(c, OX, OY, 120, 0, 120, 80, 1);
  wall(c, OX, OY, 120, 80, 0, 80, 1);
  wall(c, OX, OY, 0, 80, 0, 0, 1);
  // Corridor
  wall(c, OX, OY, 0, 34, 104, 34);
  wall(c, OX, OY, 0, 42, 104, 42);
  // North rooms
  for (const x of [24, 40, 56, 72, 88]) wall(c, OX, OY, x, 0, x, 34);
  // South rooms
  const south = rev1 ? [24, 44, 64, 80] : [24, 48, 64, 80];
  for (const x of south) wall(c, OX, OY, x, 42, x, 80);
  wall(c, OX, OY, 104, 0, 104, 80);
  if (rev1) wall(c, OX, OY, 104, 58, 120, 58); // new lab partition
  // Doors
  for (const x of [28, 44, 60, 76, 92]) door(c, OX, OY, x, 34, 3, 'n');
  for (const x of [28, 52, 68, 84]) door(c, OX, OY, x, 42, 3, 's');
  door(c, OX, OY, 104, 38, 3, 'e');
  door(c, OX, OY, 58, 80, 6, 'n'); // main entry
  if (rev1) door(c, OX, OY, 108, 58, 3, 's');
  // Rooms
  room(c, OX, OY, 12, 17, 'Waiting', '101');
  room(c, OX, OY, 32, 17, 'Exam 1', '102');
  room(c, OX, OY, 48, 17, 'Exam 2', '103');
  room(c, OX, OY, 64, 17, 'Exam 3', '104');
  room(c, OX, OY, 80, 17, 'Exam 4', '105');
  room(c, OX, OY, 96, 17, 'Office', '106');
  room(c, OX, OY, 52, 38, 'Corridor', '110');
  room(c, OX, OY, 12, 61, 'Lobby', '120');
  room(c, OX, OY, rev1 ? 34 : 36, 61, 'Reception', '121');
  room(c, OX, OY, rev1 ? 54 : 56, 61, 'Restrooms', '122');
  room(c, OX, OY, 72, 61, 'Staff', '123');
  room(c, OX, OY, 92, 61, 'Storage', '124');
  room(c, OX, OY, 112, rev1 ? 30 : 40, 'Mech/Elec', '130');
  if (rev1) room(c, OX, OY, 112, 69, 'Lab', '131');
  // Dimensions
  dimension(c, OX, OY, 0, 120, -9, "120'-0\"");
  for (let i = 0; i < XS.length - 1; i++) dimension(c, OX, OY, XS[i], XS[i + 1], -3.5, "24'-0\"");
  northArrow(c, OX + 120 * FT + 140, OY + 80 * FT + 60);
  ctext(c, 'FIRST FLOOR PLAN', OX + 540, OY + 80 * FT + 90, 18, true);
  ctext(c, 'SCALE: 1/8" = 1\'-0"', OX + 540, OY + 80 * FT + 114, 11);
  // General notes
  const notes = [
    'GENERAL NOTES',
    '1. ALL DIMENSIONS ARE TO FACE OF STUD UNLESS NOTED OTHERWISE.',
    '2. VERIFY ALL DIMENSIONS IN FIELD PRIOR TO FABRICATION.',
    '3. PROVIDE BLOCKING FOR WALL-MOUNTED EQUIPMENT.',
    '4. DEMONSTRATION DRAWING — FICTIONAL BUILDING.',
  ];
  notes.forEach((n, i) => text(c, n, 1600, 160 + i * 18, i === 0 ? 12 : 10, i === 0));
  if (rev1) {
    cloud(c, OX + 102 * FT, OY + 50 * FT, 22 * FT, 32 * FT);
    cloud(c, OX + 40 * FT, OY + 40 * FT, 10 * FT, 42 * FT);
  }
}

function elevations(c: Ctx, rev1: boolean) {
  const draw = (oy: number, label: string, windows: number) => {
    const ox = 300;
    const w = 120 * FT;
    const h = 30 * FT;
    line(c, ox - 60, oy + h, ox + w + 60, oy + h, 2.5); // grade
    rect(c, ox, oy, w, h, 1.5);
    line(c, ox, oy + 4, ox + w, oy + 4, 0.6); // parapet cap
    for (let i = 0; i < windows; i++) {
      const wx = ox + 30 + i * ((w - 60) / windows);
      rect(c, wx, oy + 60, (w - 60) / windows - 30, 110, 0.9);
      line(c, wx, oy + 115, wx + (w - 60) / windows - 30, oy + 115, 0.4);
    }
    rect(c, ox + w / 2 - 40, oy + h - 100, 80, 100, 1.2); // entry
    // level markers
    for (const [lvl, yy] of [
      ["T.O. PARAPET  +30'-0\"", oy],
      ["FIRST FLOOR  +0'-0\"", oy + h],
    ] as [string, number][]) {
      line(c, ox + w + 20, yy, ox + w + 140, yy, 0.6);
      text(c, lvl, ox + w + 30, yy - 16, 9, true);
    }
    ctext(c, label, ox + w / 2, oy + h + 30, 16, true);
    ctext(c, 'SCALE: 1/8" = 1\'-0"', ox + w / 2, oy + h + 52, 10);
  };
  draw(200, 'SOUTH ELEVATION', rev1 ? 7 : 6);
  draw(900, 'NORTH ELEVATION', 5);
  text(c, 'EXTERIOR FINISH LEGEND', 1700, 200, 12, true);
  ['MP-1  METAL PANEL, DARK GRAY', 'BR-1  BRICK VENEER, RED', 'GL-1  INSULATED GLAZING', 'CS-1  CAST STONE BAND'].forEach((s, i) => text(c, s, 1700, 226 + i * 18, 10));
  if (rev1) cloud(c, 300 + 30, 250, 120 * FT - 60, 130);
}

function foundation(c: Ctx) {
  grid(c, OX, OY, XS, YS, ['A', 'B', 'C', 'D', 'E', 'F'], ['1', '2', '3', '4']);
  wall(c, OX, OY, 0, 0, 120, 0, 1.5);
  wall(c, OX, OY, 120, 0, 120, 80, 1.5);
  wall(c, OX, OY, 120, 80, 0, 80, 1.5);
  wall(c, OX, OY, 0, 80, 0, 0, 1.5);
  for (const gx of XS)
    for (const gy of YS) {
      const s = gx === 0 || gx === 120 || gy === 0 || gy === 80 ? 6 : 8;
      rect(c, OX + (gx - s / 2) * FT, OY + (gy - s / 2) * FT, s * FT, s * FT, 0.8);
      text(c, s === 8 ? 'F2' : 'F1', OX + gx * FT + 6, OY + gy * FT + 6, 8, true);
    }
  ctext(c, 'FOUNDATION PLAN', OX + 540, OY + 80 * FT + 90, 18, true);
  ctext(c, 'SCALE: 1/8" = 1\'-0"', OX + 540, OY + 80 * FT + 114, 11);
  text(c, 'FOOTING SCHEDULE', 1600, 160, 12, true);
  ['F1  6\'-0" x 6\'-0" x 1\'-6"  (6) #6 E.W.', 'F2  8\'-0" x 8\'-0" x 2\'-0"  (9) #7 E.W.', "SLAB: 5\" CONC. ON 10 MIL VAPOR RETARDER", 'f\'c = 4,000 PSI @ 28 DAYS (DEMO VALUE)'].forEach((s, i) =>
    text(c, s, 1600, 186 + i * 18, 10),
  );
}

function cover(c: Ctx) {
  ctext(c, 'RIVERSIDE MEDICAL OFFICE BUILDING', 1150, 260, 44, true);
  ctext(c, '(DEMONSTRATION PROJECT — FICTIONAL)', 1150, 320, 20, true, RED);
  ctext(c, 'ISSUED FOR CONSTRUCTION', 1150, 380, 22);
  rect(c, 300, 480, 820, 520, 1);
  text(c, 'SHEET INDEX', 320, 500, 14, true);
  [
    ['G-001', 'COVER SHEET'],
    ['A-101', 'FIRST FLOOR PLAN'],
    ['A-201', 'EXTERIOR ELEVATIONS'],
    ['S-101', 'FOUNDATION PLAN'],
  ].forEach(([n, t], i) => {
    text(c, n, 330, 540 + i * 26, 12, true);
    text(c, t, 440, 540 + i * 26, 12);
  });
  rect(c, 1200, 480, 900, 520, 1);
  text(c, 'PROJECT DATA', 1220, 500, 14, true);
  ['BUILDING AREA: 9,600 SF (DEMO)', 'CONSTRUCTION TYPE: II-B', 'OCCUPANCY: B (BUSINESS)', 'STORIES: 1', 'SPRINKLERED: YES (NFPA 13)'].forEach((s, i) => text(c, s, 1230, 540 + i * 26, 12));
  // Stylized vicinity sketch
  rect(c, 300, 1080, 820, 480, 1);
  text(c, 'VICINITY (SCHEMATIC, FICTIONAL)', 320, 1100, 12, true);
  line(c, 300, 1320, 1120, 1320, 6, LIGHT);
  line(c, 700, 1080, 700, 1560, 6, LIGHT);
  rect(c, 760, 1200, 140, 90, 2, RED);
  text(c, 'SITE', 800, 1236, 14, true, RED);
}

// ---------------------------------------------------------------- Build

async function build(pages: ((c: Ctx) => void)[], meta: Record<string, string>) {
  const doc = await PDFDocument.create();
  doc.setTitle(meta.title);
  doc.setAuthor('DGC One demonstration data');
  doc.setSubject('Fictional sample drawings for software demonstration');
  doc.setCreator('DGC One demo-drawings.ts');
  doc.setProducer('pdf-lib');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const p of pages) {
    const page = doc.addPage([W, H]);
    p({ page, font, bold });
    // faint diagonal watermark
    page.drawText('DEMO — NOT FOR CONSTRUCTION', { x: 700, y: 500, size: 90, font: bold, color: rgb(0.85, 0.85, 0.87), opacity: 0.25, rotate: degrees(20) });
  }
  return Buffer.from(await doc.save());
}

const REV0 = { rev: '0', date: '2026-03-02', desc: 'ISSUED FOR CONSTRUCTION' };
const REV1 = { rev: '1', date: '2026-05-18', desc: 'ASI-01' };

const set0 = await build(
  [
    (c) => (cover(c), frame(c, 'G-001', 'Cover Sheet', '0', [REV0], 'NONE')),
    (c) => (floorPlan(c, false), frame(c, 'A-101', 'First Floor Plan', '0', [REV0], '1/8" = 1\'-0"')),
    (c) => (elevations(c, false), frame(c, 'A-201', 'Exterior Elevations', '0', [REV0], '1/8" = 1\'-0"')),
    (c) => (foundation(c), frame(c, 'S-101', 'Foundation Plan', '0', [REV0], '1/8" = 1\'-0"')),
  ],
  { title: 'Riverside MOB (Demo) - IFC Set Rev 0' },
);
const set1 = await build(
  [
    (c) => (floorPlan(c, true), frame(c, 'A-101', 'First Floor Plan', '1', [REV0, REV1], '1/8" = 1\'-0"')),
    (c) => (elevations(c, true), frame(c, 'A-201', 'Exterior Elevations', '1', [REV0, REV1], '1/8" = 1\'-0"')),
  ],
  { title: 'Riverside MOB (Demo) - ASI-01 Rev 1' },
);

// ---------------------------------------------------------------- SQL + R2

const sql: string[] = [];
const q = (v: unknown) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const ins = (t: string, row: Record<string, unknown>) => sql.push(`INSERT INTO ${t} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(q).join(', ')});`);
const now = new Date().toISOString();
const ago = (days: number) => new Date(Date.now() - days * 86400000).toISOString();

sql.push(`DELETE FROM drone_overlays WHERE revision_id IN (SELECT id FROM drawing_revisions WHERE project_id = '${PROJECT}');`);
sql.push(`DELETE FROM markup_comments WHERE markup_id IN (SELECT id FROM markups WHERE project_id = '${PROJECT}');`);
sql.push(`DELETE FROM markups WHERE project_id = '${PROJECT}';`);
sql.push(`UPDATE drawing_sheets SET current_revision_id = NULL WHERE project_id = '${PROJECT}';`);
sql.push(`DELETE FROM drawing_revisions WHERE project_id = '${PROJECT}';`);
sql.push(`DELETE FROM sheet_views WHERE sheet_id IN (SELECT id FROM drawing_sheets WHERE project_id = '${PROJECT}');`);
sql.push(`DELETE FROM drawing_sheets WHERE project_id = '${PROJECT}';`);
sql.push(`DELETE FROM drawing_sets WHERE project_id = '${PROJECT}';`);
sql.push(`DELETE FROM files WHERE id IN ('fil_demo_dwg_set0', 'fil_demo_dwg_set1');`);

const files = [
  { id: 'fil_demo_dwg_set0', name: 'Riverside-MOB-IFC-Rev0 (Demo).pdf', buf: set0, by: 'usr_demo_pm', at: ago(60) },
  { id: 'fil_demo_dwg_set1', name: 'Riverside-MOB-ASI01-Rev1 (Demo).pdf', buf: set1, by: 'usr_demo_pm', at: ago(5) },
];
for (const f of files) {
  const key = `drawing/${PROJECT}/${f.id}.pdf`;
  const path = join(OUT, `${f.id}.pdf`);
  writeFileSync(path, f.buf);
  ins('files', {
    id: f.id,
    storage_key: key,
    project_id: PROJECT,
    purpose: 'drawing',
    original_name: f.name,
    content_type: 'application/pdf',
    extension: 'pdf',
    size_bytes: f.buf.length,
    sha256: createHash('sha256').update(f.buf).digest('hex'),
    status: 'ready',
    uploaded_by: f.by,
    created_at: f.at,
    completed_at: f.at,
  });
  execFileSync('npx', ['wrangler', 'r2', 'object', 'put', `dgc-one-files/${key}`, '--local', '--file', path, '--content-type', 'application/pdf'], { stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
}

ins('drawing_sets', { id: 'dset_demo_ifc', project_id: PROJECT, name: 'Issued for Construction (Demo)', issued_on: '2026-03-02', description: 'Fictional sample set', created_by: 'usr_demo_pm', created_at: ago(60) });
ins('drawing_sets', { id: 'dset_demo_asi1', project_id: PROJECT, name: 'ASI-01 (Demo)', issued_on: '2026-05-18', description: 'Lab added at grid E-F/3-4; revised south windows', created_by: 'usr_demo_pm', created_at: ago(5) });

const SCALE = 1 / FT; // feet per point
const sheets = [
  { id: 'sht_demo_g001', number: 'G-001', title: 'Cover Sheet', discipline: 'general', page: 0 },
  { id: 'sht_demo_a101', number: 'A-101', title: 'First Floor Plan', discipline: 'architectural', page: 1 },
  { id: 'sht_demo_a201', number: 'A-201', title: 'Exterior Elevations', discipline: 'architectural', page: 2 },
  { id: 'sht_demo_s101', number: 'S-101', title: 'Foundation Plan', discipline: 'structural', page: 3 },
];
sheets.forEach((s, i) => {
  ins('drawing_sheets', { id: s.id, project_id: PROJECT, set_id: 'dset_demo_ifc', number: s.number, title: s.title, discipline: s.discipline, current_revision_id: null, sort_order: i + 1, created_by: 'usr_demo_pm', created_at: ago(60), updated_at: ago(5) });
  const a101 = s.number === 'A-101';
  ins('drawing_revisions', {
    id: `rev_demo_${s.number.replace('-', '').toLowerCase()}_0`,
    sheet_id: s.id,
    project_id: PROJECT,
    revision: '0',
    revision_date: '2026-03-02',
    description: 'Issued for Construction',
    file_id: 'fil_demo_dwg_set0',
    page_index: s.page,
    page_width: W,
    page_height: H,
    status: a101 ? 'superseded' : 'current',
    scale_units_per_point: s.number === 'G-001' ? null : SCALE,
    scale_unit: s.number === 'G-001' ? null : 'ft',
    scale_label: s.number === 'G-001' ? null : '1/8" = 1\'-0"',
    uploaded_by: 'usr_demo_pm',
    created_at: ago(60),
    decided_by: 'usr_demo_pm',
    decided_at: ago(60),
  });
});
ins('drawing_revisions', {
  id: 'rev_demo_a101_1', sheet_id: 'sht_demo_a101', project_id: PROJECT, revision: '1', revision_date: '2026-05-18', description: 'ASI-01: Lab added, reception enlarged',
  file_id: 'fil_demo_dwg_set1', page_index: 0, page_width: W, page_height: H, status: 'current', scale_units_per_point: SCALE, scale_unit: 'ft', scale_label: '1/8" = 1\'-0"',
  uploaded_by: 'usr_demo_pm', created_at: ago(5), decided_by: 'usr_demo_pm', decided_at: ago(4),
});
ins('drawing_revisions', {
  id: 'rev_demo_a201_1', sheet_id: 'sht_demo_a201', project_id: PROJECT, revision: '1', revision_date: '2026-05-18', description: 'ASI-01: South elevation window revision',
  file_id: 'fil_demo_dwg_set1', page_index: 1, page_width: W, page_height: H, status: 'pending', scale_units_per_point: SCALE, scale_unit: 'ft', scale_label: '1/8" = 1\'-0"',
  uploaded_by: 'usr_demo_super', created_at: ago(2),
});
for (const s of sheets) {
  const cur = s.number === 'A-101' ? 'rev_demo_a101_1' : `rev_demo_${s.number.replace('-', '').toLowerCase()}_0`;
  sql.push(`UPDATE drawing_sheets SET current_revision_id = '${cur}' WHERE id = '${s.id}';`);
}

// Sample markups on A-101 rev 1 (coordinates in page points, top-left origin)
const P = (fx: number, fy: number): [number, number] => [OX + fx * FT, OY + fy * FT];
const mk = (id: string, type: string, points: [number, number][], extra: Record<string, unknown> = {}) =>
  ins('markups', {
    id,
    project_id: PROJECT,
    sheet_id: 'sht_demo_a101',
    revision_id: 'rev_demo_a101_1',
    type,
    geometry: JSON.stringify({ points }),
    style: JSON.stringify(extra.style ?? { color: '#c0392b', width: 2.5 }),
    text: extra.text ?? null,
    visibility: 'shared',
    status: extra.status ?? 'open',
    assignee_id: extra.assignee ?? null,
    due_date: extra.due ?? null,
    created_by: extra.by ?? 'usr_demo_super',
    created_at: extra.at ?? ago(3),
    updated_by: extra.by ?? 'usr_demo_super',
    updated_at: extra.at ?? ago(3),
  });
mk('mk_demo_1', 'issue', [P(80, 30)], { text: 'Door swing at Exam 4 conflicts with casework. Please confirm hardware set.', assignee: 'usr_demo_pm', due: new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10), style: { color: '#c0392b' } });
mk('mk_demo_2', 'cloud', [P(102, 50), P(124, 82)], { text: null, style: { color: '#c0392b', width: 2.5 }, by: 'usr_demo_pm' });
mk('mk_demo_3', 'callout', [P(113, 66), P(130, 92)], { text: 'Verify lab sink rough-in with plumbing (P-101).', style: { color: '#1f5fbf', width: 2, fontSize: 18 }, by: 'usr_demo_pm' });
mk('mk_demo_4', 'measure_length', [P(0, 34), P(104, 34)], { style: { color: '#1f7a3a', width: 2 }, by: 'usr_demo_foreman' });
mk('mk_demo_5', 'issue', [P(12, 70)], { text: 'Lobby floor box location — coordinate with furniture plan.', assignee: 'usr_demo_super', status: 'resolved', style: { color: '#c0392b' }, by: 'usr_demo_pm', at: ago(10) });
mk('mk_demo_6', 'rect', [P(24, 0), P(40, 34)], { style: { color: '#d4a017', width: 2, fill: '#f6d55c', opacity: 0.35 }, text: null, by: 'usr_demo_foreman' });
ins('markup_comments', { id: 'mkc_demo_1', markup_id: 'mk_demo_1', body: 'Casework shop drawings show a 24" base cabinet on the hinge side.', created_by: 'usr_demo_super', created_at: ago(3) });
ins('markup_comments', { id: 'mkc_demo_2', markup_id: 'mk_demo_1', body: 'Asked the architect. Likely reverse the swing — will confirm by Friday.', created_by: 'usr_demo_pm', created_at: ago(2) });
ins('markup_comments', { id: 'mkc_demo_3', markup_id: 'mk_demo_5', body: 'Moved 3 ft east per furniture plan rev B.', created_by: 'usr_demo_super', created_at: ago(9) });

writeFileSync(join(OUT, 'drawings.sql'), sql.join('\n') + '\n');
execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--local', '--file', join(OUT, 'drawings.sql')], { stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
console.log(`Demo drawings loaded (${now}).`);
