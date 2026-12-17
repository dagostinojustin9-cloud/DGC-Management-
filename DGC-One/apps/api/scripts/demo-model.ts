/**
 * Generates FICTIONAL demonstration drone-mapping outputs for the demo medical office project
 * and loads them into the LOCAL dev database and bucket.
 *
 * Nothing here comes from a real site or a real flight. The terrain, excavation, stockpiles,
 * structures and the "orthophoto" are produced procedurally by this script, so the output is
 * free to use, modify and redistribute (no third-party data or licensed models).
 *
 * Two surveys of the same site (same local coordinate frame) are produced so Phase 5 can
 * compare them:
 *   Survey 1 (week 6)  — mass excavation in progress, large spoil stockpile, excavator.
 *   Survey 2 (week 10) — pit complete, slab-on-grade partly poured, first steel columns,
 *                        stockpile reduced, topsoil pile added.
 *
 * Frame: glTF convention, metres, +Y up, X east, Z south. Site extent 200 m x 150 m.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const PROJECT = 'prj_demo_medical';
const OUT = join(process.cwd(), '.wrangler', 'demo');
mkdirSync(OUT, { recursive: true });

const SX = 200; // metres
const SZ = 150;
const STEP = 1; // terrain grid spacing (m)

// ------------------------------------------------------------------ noise
function hash(x: number, y: number, s = 0) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function vnoise(x: number, y: number, s = 0) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash(xi, yi, s), b = hash(xi + 1, yi, s), c = hash(xi, yi + 1, s), d = hash(xi + 1, yi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const fbm = (x: number, y: number, s = 0) => vnoise(x, y, s) * 0.5 + vnoise(x * 2.1, y * 2.1, s + 1) * 0.3 + vnoise(x * 4.3, y * 4.3, s + 2) * 0.2;

// ------------------------------------------------------------------ site definition
type Survey = 1 | 2;
// Building footprint matches the demo foundation plan (S-101): 120 ft x 80 ft, grid A-F / 1-4.
const FTM = 0.3048;
const BLDG = { x: 76, z: 58 }; // grid A-1 in model metres (x east, z south)
const GX = [0, 24, 48, 72, 96, 120].map((f) => f * FTM); // grid lines A-F
const GZ = [0, 26, 54, 80].map((f) => f * FTM); // grid lines 1-4
const PIT = { x0: BLDG.x - 6, x1: BLDG.x + GX[5] + 6, z0: BLDG.z - 6, z1: BLDG.z + GZ[3] + 6, floor: 0.4 }; // excavation incl. working space
const SLAB = { x0: BLDG.x - 0.3, x1: BLDG.x + GX[3], z0: BLDG.z - 0.3, z1: BLDG.z + GZ[3] + 0.3 }; // grid A-D poured by survey 2
const ROAD: [number, number][] = [[0, 118], [40, 112], [62, 100], [72, 92]]; // haul road centreline
const PARK = { x0: 6, x1: 46, z0: 124, z1: 146 };
const TRAILER = { x: 22, z: 103, w: 14, d: 3.6, h: 3.2 };
const stockpiles = (s: Survey) =>
  s === 1
    ? [{ x: 34, z: 40, r: 16, h: 6.5, kind: 'spoil' }]
    : [
        { x: 34, z: 40, r: 11, h: 3.8, kind: 'spoil' },
        { x: 168, z: 118, r: 12, h: 4.2, kind: 'topsoil' },
      ];

const base = (x: number, z: number) => 2.2 + 0.012 * x + 0.008 * z + 0.7 * Math.sin(x / 31) * Math.cos(z / 23) + 0.25 * (fbm(x / 18, z / 18, 7) - 0.5);

function distRect(x: number, z: number, r: { x0: number; x1: number; z0: number; z1: number }) {
  const dx = Math.max(r.x0 - x, 0, x - r.x1);
  const dz = Math.max(r.z0 - z, 0, z - r.z1);
  return Math.hypot(dx, dz);
}
function distSeg(px: number, pz: number, a: [number, number], b: [number, number]) {
  const vx = b[0] - a[0], vz = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((px - a[0]) * vx + (pz - a[1]) * vz) / (vx * vx + vz * vz)));
  return Math.hypot(px - (a[0] + t * vx), pz - (a[1] + t * vz));
}
const roadDist = (x: number, z: number) => Math.min(...ROAD.slice(1).map((b, i) => distSeg(x, z, ROAD[i], b)));

function height(x: number, z: number, s: Survey) {
  let h = base(x, z);
  // Excavation with 1.5:1 side slopes; survey 1 is ~70 % dug (east part still shallower).
  const d = distRect(x, z, PIT);
  let floor = PIT.floor + d / 1.5;
  if (s === 1 && x > 105) floor = Math.max(floor, PIT.floor + 1.4 + (x - 105) * 0.05);
  h = Math.min(h, floor);
  if (s === 2 && distRect(x, z, SLAB) === 0) h = PIT.floor + 0.15; // slab on grade
  // Haul road: graded to a smooth ramp into the pit.
  const rd = roadDist(x, z);
  if (rd < 4) h = h * 0.6 + (base(x, z) - 0.15) * 0.4 - (x > 60 ? (x - 60) * 0.08 : 0) * (1 - rd / 4);
  for (const p of stockpiles(s)) {
    const r = Math.hypot(x - p.x, z - p.z) / p.r;
    if (r < 1) h = Math.max(h, base(p.x, p.z) + p.h * (1 - Math.pow(r, 1.6)) + 0.15 * (fbm(x / 2, z / 2, 3) - 0.5));
  }
  return h;
}

type RGB = [number, number, number];
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const GRASS: RGB = [92, 118, 62];
const GRASS2: RGB = [128, 140, 78];
const DIRT: RGB = [140, 108, 78];
const DIRT_DARK: RGB = [105, 80, 58];
const TOPSOIL: RGB = [78, 60, 44];
const GRAVEL: RGB = [158, 150, 136];
const ASPHALT: RGB = [62, 64, 66];
const CONCRETE: RGB = [196, 194, 188];

/** Top-down colour (the procedural "orthophoto"). */
function color(x: number, z: number, s: Survey): RGB {
  const n = fbm(x / 6, z / 6, 11);
  let c = mix(GRASS, GRASS2, n);
  const disturbed = distRect(x, z, { x0: PIT.x0 - 14, x1: PIT.x1 + 10, z0: PIT.z0 - 12, z1: PIT.z1 + 10 });
  if (disturbed < 3) c = mix(DIRT, c, Math.max(0, disturbed / 3) * (0.6 + 0.4 * n));
  // silt fence (dark line) around the disturbed area
  if (Math.abs(disturbed - 3.2) < 0.18 && (Math.floor(x + z) % 3) !== 0) c = [40, 40, 40];
  const pd = distRect(x, z, PIT);
  if (pd < 6) c = mix(DIRT_DARK, DIRT, Math.min(1, pd / 6) * 0.8 + 0.2 * n);
  if (pd === 0) c = mix(DIRT_DARK, [92, 72, 52], n);
  if (s === 2 && distRect(x, z, SLAB) === 0) {
    c = mix(CONCRETE, [178, 176, 170], fbm(x / 3, z / 3, 4));
    if (GX.some((g) => Math.abs(x - BLDG.x - g) < 0.1) || GZ.some((g) => Math.abs(z - BLDG.z - g) < 0.1)) c = [150, 148, 142]; // saw cuts on grid lines
  }
  // standing water in the NE corner of the pit in survey 2
  if (s === 2 && x > PIT.x1 - 9 && z < PIT.z0 + 7 && pd === 0 && fbm(x / 3, z / 3, 9) > 0.45) c = [70, 86, 92];
  const rd = roadDist(x, z);
  if (rd < 4) c = mix(GRAVEL, c, Math.max(0, (rd - 3) / 1) * 1);
  if (rd < 3.5 && Math.abs(rd - 1.6) < 0.35) c = mix(c, [120, 112, 100], 0.6); // tyre tracks
  if (distRect(x, z, PARK) === 0) {
    c = mix(ASPHALT, [74, 76, 78], n);
    if (((x - PARK.x0) % 2.8) < 0.12 && z > PARK.z0 + 1 && z < PARK.z0 + 6.5) c = [225, 225, 220];
    if (((x - PARK.x0) % 2.8) < 0.12 && z > PARK.z1 - 6.5 && z < PARK.z1 - 1) c = [225, 225, 220];
  }
  for (const p of stockpiles(s)) {
    const r = Math.hypot(x - p.x, z - p.z) / p.r;
    if (r < 1.05) c = mix(p.kind === 'topsoil' ? TOPSOIL : mix(DIRT, DIRT_DARK, 0.4), c, Math.max(0, (r - 0.95) / 0.1));
  }
  // structures seen from above
  if (Math.abs(x - TRAILER.x) < TRAILER.w / 2 && Math.abs(z - TRAILER.z) < TRAILER.d / 2) c = [232, 232, 228];
  if (s === 2) for (const [cx, cz] of columns()) if (Math.abs(x - cx) < 0.25 && Math.abs(z - cz) < 0.25) c = [70, 72, 80];
  const g = (hash(Math.floor(x * 8), Math.floor(z * 8), 5) - 0.5) * 14; // pixel grain
  return [c[0] + g, c[1] + g, c[2] + g].map((v) => Math.max(0, Math.min(255, Math.round(v)))) as RGB;
}

function columns(): [number, number][] {
  const out: [number, number][] = [];
  for (const gx of GX.slice(0, 4)) for (const gz of GZ) out.push([BLDG.x + gx, BLDG.z + gz]);
  return out;
}

// ------------------------------------------------------------------ PNG
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function png(w: number, h: number, px: (x: number, y: number) => RGB) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b] = px(x, y);
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ------------------------------------------------------------------ meshes
interface Mesh {
  pos: number[];
  nrm: number[];
  uv?: number[];
  col?: number[];
  idx: number[];
}

function terrainMesh(s: Survey): Mesh {
  const nx = SX / STEP + 1, nz = SZ / STEP + 1;
  const H = new Float64Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) H[j * nx + i] = height(i * STEP, j * STEP, s);
  const at = (i: number, j: number) => H[Math.max(0, Math.min(nz - 1, j)) * nx + Math.max(0, Math.min(nx - 1, i))];
  const m: Mesh = { pos: [], nrm: [], uv: [], idx: [] };
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      m.pos.push(i * STEP, at(i, j), j * STEP);
      const dx = (at(i + 1, j) - at(i - 1, j)) / (2 * STEP);
      const dz = (at(i, j + 1) - at(i, j - 1)) / (2 * STEP);
      const l = Math.hypot(dx, 1, dz);
      m.nrm.push(-dx / l, 1 / l, -dz / l);
      m.uv!.push((i * STEP) / SX, (j * STEP) / SZ);
    }
  for (let j = 0; j < nz - 1; j++)
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      m.idx.push(a, c, b, b, c, d); // counter-clockwise seen from +Y
    }
  return m;
}

function box(m: Mesh, cx: number, y0: number, cz: number, w: number, h: number, d: number, rgb: RGB, rotY = 0) {
  const col = rgb.map((v) => Math.pow(v / 255, 2.2)); // glTF vertex colours are linear
  const cs = Math.cos(rotY), sn = Math.sin(rotY);
  const P = (x: number, y: number, z: number) => [cx + x * cs - z * sn, y0 + y, cz + x * sn + z * cs];
  const N = (x: number, y: number, z: number) => [x * cs - z * sn, y, x * sn + z * cs];
  const hw = w / 2, hd = d / 2;
  const faces: [number[], number[][]][] = [
    [[0, 1, 0], [[-hw, h, -hd], [-hw, h, hd], [hw, h, hd], [hw, h, -hd]]],
    [[0, 0, 1], [[-hw, 0, hd], [hw, 0, hd], [hw, h, hd], [-hw, h, hd]]],
    [[0, 0, -1], [[hw, 0, -hd], [-hw, 0, -hd], [-hw, h, -hd], [hw, h, -hd]]],
    [[1, 0, 0], [[hw, 0, hd], [hw, 0, -hd], [hw, h, -hd], [hw, h, hd]]],
    [[-1, 0, 0], [[-hw, 0, -hd], [-hw, 0, hd], [-hw, h, hd], [-hw, h, -hd]]],
  ];
  for (const [n, q] of faces) {
    const o = m.pos.length / 3;
    for (const v of q) {
      m.pos.push(...P(v[0], v[1], v[2]));
      m.nrm.push(...N(n[0], n[1], n[2]));
      m.col!.push(...col);
    }
    m.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }
}

function propsMesh(s: Survey): Mesh {
  const m: Mesh = { pos: [], nrm: [], col: [], idx: [] };
  const g = (x: number, z: number) => height(x, z, s);
  // Site office trailer on blocks
  box(m, TRAILER.x, g(TRAILER.x, TRAILER.z) + 0.4, TRAILER.z, TRAILER.w, TRAILER.h, TRAILER.d, [232, 232, 228]);
  // Storage containers
  box(m, 52, g(52, 128), 128, 6.1, 2.6, 2.44, [140, 52, 42]);
  box(m, 52, g(52, 132), 132, 6.1, 2.6, 2.44, [52, 88, 120]);
  // Parked pickups
  for (const [i, c] of ([[0, [200, 200, 200]], [2, [40, 40, 44]], [3, [150, 30, 30]]] as [number, RGB][])) box(m, PARK.x0 + 1.4 + i * 2.8, g(PARK.x0 + 1.4 + i * 2.8, PARK.z0 + 3.5) + 0.3, PARK.z0 + 3.5, 1.9, 1.6, 5.4, c);
  if (s === 1) {
    // Excavator loading at the east end of the pit
    const ex = 111, ez = 70, y = g(ex, ez);
    box(m, ex, y, ez, 3.4, 1.0, 4.6, [40, 40, 40]); // tracks
    box(m, ex, y + 1.0, ez, 3.0, 1.2, 3.6, [222, 170, 30], 0.5); // house
    box(m, ex - 0.6, y + 2.2, ez + 0.6, 1.0, 1.4, 1.2, [222, 170, 30], 0.5); // cab
    box(m, ex + 3.0, y + 1.6, ez + 2.0, 5.0, 0.6, 0.6, [210, 160, 28], 0.5); // boom
    // Dump truck on the haul road
    const tx = 52, tz = 106, ty = g(tx, tz);
    box(m, tx, ty + 0.5, tz, 2.5, 1.8, 7.5, [190, 40, 30], -0.3);
  } else {
    for (const [cx, cz] of columns()) box(m, cx, PIT.floor + 0.15, cz, 0.3, 4.3, 0.3, [70, 72, 80]);
    // Concrete pump + truck at slab edge
    box(m, 127, g(127, 70), 70, 2.5, 3.2, 9, [230, 230, 230], 0.1);
    // Rebar bundles staged on the pad
    for (let k = 0; k < 4; k++) box(m, 108 + k * 1.2, PIT.floor + 0.05, 80, 0.8, 0.4, 6, [120, 70, 50]);
  }
  return m;
}

// ------------------------------------------------------------------ GLB writer
function glb(terrain: Mesh, props: Mesh, texture: Buffer, name: string) {
  const parts: Buffer[] = [];
  let offset = 0;
  const views: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const addView = (buf: Buffer, target?: number) => {
    const pad = (4 - (buf.length % 4)) % 4;
    parts.push(buf, Buffer.alloc(pad));
    views.push({ buffer: 0, byteOffset: offset, byteLength: buf.length, ...(target ? { target } : {}) });
    offset += buf.length + pad;
    return views.length - 1;
  };
  const f32 = (a: number[], n: number, withMinMax = false) => {
    const buf = Buffer.from(new Float32Array(a).buffer);
    const acc: Record<string, unknown> = { bufferView: addView(buf, 34962), componentType: 5126, count: a.length / n, type: n === 2 ? 'VEC2' : 'VEC3' };
    if (withMinMax) {
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < a.length; i += 3) for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], Math.fround(a[i + k]));
        max[k] = Math.max(max[k], Math.fround(a[i + k]));
      }
      Object.assign(acc, { min, max });
    }
    accessors.push(acc);
    return accessors.length - 1;
  };
  const u32 = (a: number[]) => {
    accessors.push({ bufferView: addView(Buffer.from(new Uint32Array(a).buffer), 34963), componentType: 5125, count: a.length, type: 'SCALAR' });
    return accessors.length - 1;
  };
  const tPrim = { attributes: { POSITION: f32(terrain.pos, 3, true), NORMAL: f32(terrain.nrm, 3), TEXCOORD_0: f32(terrain.uv!, 2) }, indices: u32(terrain.idx), material: 0 };
  const pPrim = { attributes: { POSITION: f32(props.pos, 3, true), NORMAL: f32(props.nrm, 3), COLOR_0: f32(props.col!, 3) }, indices: u32(props.idx), material: 1 };
  const imgView = addView(texture);
  const json = {
    asset: {
      version: '2.0',
      generator: 'DGC One demo-model.ts',
      copyright: 'Procedurally generated fictional demonstration data. Free to use.',
      extras: { units: 'metres', up: '+Y', fictional: true },
    },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [
      { name: `${name} terrain`, mesh: 0 },
      { name: `${name} structures`, mesh: 1 },
    ],
    meshes: [
      { name: 'terrain', primitives: [tPrim] },
      { name: 'structures', primitives: [pPrim] },
    ],
    materials: [
      { name: 'orthophoto', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 } },
      { name: 'painted', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.85 } },
    ],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }],
    images: [{ bufferView: imgView, mimeType: 'image/png' }],
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: offset }],
  };
  let js = Buffer.from(JSON.stringify(json), 'utf8');
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const bin = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  const ch = (len: number, type: number) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  return Buffer.concat([header, ch(js.length, 0x4e4f534a), js, ch(bin.length, 0x004e4942), bin]);
}

// ------------------------------------------------------------------ build + load
const TEX_W = 1600, TEX_H = 1200; // 0.125 m / px
const sql: string[] = [];
const q = (v: unknown) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const ins = (t: string, row: Record<string, unknown>) => sql.push(`INSERT INTO ${t} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(q).join(', ')});`);
const ago = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
const day = (days: number) => ago(days).slice(0, 10);

const datasets = [
  { id: 'dds_demo_s1', survey: 1 as Survey, name: 'Week 6 — Mass excavation (Demo)', daysAgo: 28 },
  { id: 'dds_demo_s2', survey: 2 as Survey, name: 'Week 10 — Slab and first steel (Demo)', daysAgo: 3 },
];

sql.push(`DELETE FROM drone_overlays WHERE project_id = '${PROJECT}';`);
sql.push(`DELETE FROM annotation_3d_comments WHERE annotation_id IN (SELECT id FROM annotations_3d WHERE project_id = '${PROJECT}');`);
sql.push(`DELETE FROM annotations_3d WHERE project_id = '${PROJECT}';`);
sql.push(`DELETE FROM drone_assets WHERE dataset_id IN (SELECT id FROM drone_datasets WHERE project_id = '${PROJECT}');`);
sql.push(`DELETE FROM drone_datasets WHERE project_id = '${PROJECT}';`);
sql.push(`DELETE FROM files WHERE id LIKE 'fil_demo_drone_%';`);

function putFile(id: string, name: string, ext: string, type: string, buf: Buffer, at: string, extra: Record<string, unknown> = {}) {
  const key = `drone/${PROJECT}/${id}.${ext}`;
  const path = join(OUT, `${id}.${ext}`);
  writeFileSync(path, buf);
  ins('files', {
    id, storage_key: key, project_id: PROJECT, purpose: 'drone', original_name: name, content_type: type, extension: ext, size_bytes: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex'), status: 'ready', uploaded_by: 'usr_demo_drone', created_at: at, completed_at: at, ...extra,
  });
  execFileSync('npx', ['wrangler', 'r2', 'object', 'put', `dgc-one-files/${key}`, '--local', '--file', path, '--content-type', type], { stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
}

for (const d of datasets) {
  const t0 = Date.now();
  const ortho = png(TEX_W, TEX_H, (px, py) => color(((px + 0.5) / TEX_W) * SX, ((py + 0.5) / TEX_H) * SZ, d.survey));
  const thumb = png(320, 240, (px, py) => color(((px + 0.5) / 320) * SX, ((py + 0.5) / 240) * SZ, d.survey));
  const model = glb(terrainMesh(d.survey), propsMesh(d.survey), ortho, d.name);
  const at = ago(d.daysAgo);
  const s = `s${d.survey}`;
  putFile(`fil_demo_drone_${s}_model`, `Riverside-MOB-${s.toUpperCase()}-mesh (Demo).glb`, 'glb', 'model/gltf-binary', model, at);
  putFile(`fil_demo_drone_${s}_ortho`, `Riverside-MOB-${s.toUpperCase()}-orthophoto (Demo).png`, 'png', 'image/png', ortho, at, { width: TEX_W, height: TEX_H });
  putFile(`fil_demo_drone_${s}_thumb`, `Riverside-MOB-${s.toUpperCase()}-thumb (Demo).png`, 'png', 'image/png', thumb, at, { width: 320, height: 240 });
  ins('drone_datasets', {
    id: d.id, project_id: PROJECT, name: d.name, captured_on: day(d.daysAgo), pilot_id: 'usr_demo_drone', aircraft: 'Quadcopter, 20 MP RGB (fictional flight)',
    description: 'Fictional demonstration dataset generated procedurally by DGC One. Not a real site or flight.', status: 'ready', published: 1, published_by: 'usr_demo_pm', published_at: at,
    georef: JSON.stringify({ lat: 40.0, lon: -75.0, alt: 30, headingDeg: 0 }), thumb_file_id: `fil_demo_drone_${s}_thumb`, created_by: 'usr_demo_drone', created_at: at, updated_at: at,
  });
  ins('drone_assets', { id: `das_demo_${s}_model`, dataset_id: d.id, kind: 'model', file_id: `fil_demo_drone_${s}_model`, metadata: JSON.stringify({ units: 'm', up: 'y', triangles: (SX / STEP) * (SZ / STEP) * 2 }), created_by: 'usr_demo_drone', created_at: at });
  ins('drone_assets', { id: `das_demo_${s}_ortho`, dataset_id: d.id, kind: 'orthophoto', file_id: `fil_demo_drone_${s}_ortho`, metadata: JSON.stringify({ bounds: { minX: 0, maxX: SX, minZ: 0, maxZ: SZ }, gsdMetres: SX / TEX_W }), created_by: 'usr_demo_drone', created_at: at });
  console.log(`${d.name}: model ${(model.length / 1e6).toFixed(1)} MB, ortho ${(ortho.length / 1e6).toFixed(1)} MB (${Date.now() - t0} ms)`);
}

// Sample 3D annotations on survey 2 (points in model metres)
const H2 = (x: number, z: number) => +height(x, z, 2).toFixed(3);
const cam = (x: number, z: number) => JSON.stringify({ position: [x + 25, H2(x, z) + 22, z + 30], target: [x, H2(x, z), z] });
const ann = (id: string, type: string, x: number, z: number, extra: Record<string, unknown>) =>
  ins('annotations_3d', {
    id, project_id: PROJECT, dataset_id: 'dds_demo_s2', type, geometry: JSON.stringify({ points: [[x, H2(x, z), z]], normal: [0, 1, 0] }), camera: cam(x, z),
    title: extra.title ?? null, text: extra.text ?? null, color: extra.color ?? '#c0392b', visibility: 'shared', status: extra.status ?? 'open',
    assignee_id: extra.assignee ?? null, due_date: extra.due ?? null, created_by: extra.by ?? 'usr_demo_super', created_at: ago(2), updated_by: extra.by ?? 'usr_demo_super', updated_at: ago(2),
  });
ann('a3d_demo_1', 'issue', 114, 55, { title: 'Standing water in NE corner of pad', text: 'Ponding after Tuesday rain. Set a sump pump before the next pour and check subgrade compaction.', assignee: 'usr_demo_super', due: day(-2), by: 'usr_demo_pm' });
ann('a3d_demo_2', 'pin', 109.8, 80, { title: 'Rebar staging', text: 'Grade 60 #5 bars for the east half of the slab. Keep off the vapour barrier.', color: '#1f5fbf' });
ann('a3d_demo_3', 'label', 168, 118, { title: 'Topsoil stockpile — do not remove', text: 'Reserved for final landscaping (Spec 32 91 13).', color: '#1f7a3a', by: 'usr_demo_drone' });
ann('a3d_demo_4', 'issue', BLDG.x + GX[3], BLDG.z + GZ[1], { title: 'Column D-2 anchor bolts', text: 'Verify bolt projection on grid line D before steel erection resumes.', assignee: 'usr_demo_pm', status: 'resolved', by: 'usr_demo_super' });
ins('annotation_3d_comments', { id: 'a3c_demo_1', annotation_id: 'a3d_demo_1', body: 'Pump is on site. Will run it tonight.', created_by: 'usr_demo_super', created_at: ago(1) });
ins('annotation_3d_comments', { id: 'a3c_demo_2', annotation_id: 'a3d_demo_4', body: 'Surveyor checked all bolts, within tolerance.', created_by: 'usr_demo_super', created_at: ago(1) });

// Foundation plan (S-101, rev 0) draped over both surveys. Page points → model metres:
// grid A-1 is at page (560, 420) and 1 ft = 9 pt in the demo drawings (see demo-drawings.ts).
const S = FTM / 9;
for (const d of datasets)
  ins('drone_overlays', {
    id: `dov_demo_${d.survey}`, project_id: PROJECT, dataset_id: d.id, revision_id: 'rev_demo_s101_0', name: 'S-101 Foundation Plan',
    transform: JSON.stringify({ a: S, b: 0, tx: BLDG.x - 560 * S, tz: BLDG.z - 420 * S }), crop: JSON.stringify([380, 240, 1720, 1280]), opacity: 0.8,
    created_by: 'usr_demo_pm', created_at: ago(d.daysAgo), updated_at: ago(d.daysAgo),
  });

writeFileSync(join(OUT, 'drone.sql'), sql.join('\n') + '\n');
execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--local', '--file', join(OUT, 'drone.sql')], { stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
console.log('Demo drone datasets loaded.');
