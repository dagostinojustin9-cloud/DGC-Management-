import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { SiteScene, Vec3 } from './scene';

/** Axis-aligned rectangle on the ground plane, in model coordinates (metres). */
export interface Rect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * Surface heights on a regular grid. Row r covers z = minZ + (r + 0.5) * cell,
 * column c covers x = minX + (c + 0.5) * cell. NaN where there is no surface.
 */
export interface HeightGrid {
  minX: number;
  minZ: number;
  cell: number;
  w: number;
  h: number;
  data: Float32Array;
}

export function gridHeight(g: HeightGrid, x: number, z: number) {
  const c = Math.floor((x - g.minX) / g.cell);
  const r = Math.floor((z - g.minZ) / g.cell);
  if (c < 0 || r < 0 || c >= g.w || r >= g.h) return NaN;
  return g.data[r * g.w + c];
}

/**
 * Renders the given objects from directly above with an orthographic camera into a
 * float render target that stores each pixel's surface elevation. Because the GPU
 * rasterises the mesh, this takes milliseconds even for multi-million-triangle models,
 * where casting a ray per sample would take minutes.
 */
export function heightGrid(s: SiteScene, rect: Rect, cell: number, objects?: THREE.Object3D[]): HeightGrid {
  const gl = s.renderer;
  if (!gl.capabilities.isWebGL2 || !gl.extensions.has('EXT_color_buffer_float'))
    throw new Error('This device cannot compute surface heights (WebGL 2 with floating-point render targets is required).');
  const max = Math.min(4096, gl.capabilities.maxTextureSize);
  let w = Math.max(1, Math.ceil((rect.maxX - rect.minX) / cell));
  let h = Math.max(1, Math.ceil((rect.maxZ - rect.minZ) / cell));
  if (w > max || h > max) {
    cell *= Math.max(w, h) / max;
    w = Math.max(1, Math.ceil((rect.maxX - rect.minX) / cell));
    h = Math.max(1, Math.ceil((rect.maxZ - rect.minZ) / cell));
  }
  const targets = objects ?? s.content();
  const box = new THREE.Box3();
  for (const o of targets) box.expandByObject(o);
  const off = s.root.position; // the root only ever translates (see SiteScene.load)
  const top = box.max.y + 10;
  const cam = new THREE.OrthographicCamera((-w * cell) / 2, (w * cell) / 2, (h * cell) / 2, (-h * cell) / 2, 0.01, top - box.min.y + 20);
  const cx = rect.minX + (w * cell) / 2 + off.x;
  const cz = rect.minZ + (h * cell) / 2 + off.z;
  cam.position.set(cx, top, cz);
  cam.up.set(0, 0, -1);
  cam.lookAt(cx, top - 1, cz);
  cam.updateMatrixWorld();

  const mat = new THREE.ShaderMaterial({
    uniforms: { offset: { value: off.y } },
    vertexShader: 'varying float vY; void main() { vec4 wp = modelMatrix * vec4(position, 1.0); vY = wp.y; gl_Position = projectionMatrix * viewMatrix * wp; gl_PointSize = 2.0; }',
    fragmentShader: 'varying float vY; uniform float offset; void main() { gl_FragColor = vec4(vY - offset, 0.0, 0.0, 1.0); }',
    side: THREE.DoubleSide,
  });
  const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true });
  const saved = new Map<THREE.Object3D, boolean>();
  for (const ch of s.root.children) {
    saved.set(ch, ch.visible);
    ch.visible = targets.includes(ch);
  }
  for (const t of targets) t.visible = true;
  const bg = s.scene.background;
  const clear = gl.getClearColor(new THREE.Color());
  const alpha = gl.getClearAlpha();
  s.scene.background = null;
  s.scene.overrideMaterial = mat;
  try {
    gl.setRenderTarget(rt);
    gl.setClearColor(0x000000, 0);
    gl.clear();
    gl.render(s.scene, cam);
  } finally {
    gl.setRenderTarget(null);
    gl.setClearColor(clear, alpha);
    s.scene.overrideMaterial = null;
    s.scene.background = bg;
    for (const [o, v] of saved) o.visible = v;
  }
  const buf = new Float32Array(w * h * 4);
  gl.readRenderTargetPixels(rt, 0, 0, w, h, buf);
  rt.dispose();
  mat.dispose();
  const data = new Float32Array(w * h);
  for (let j = 0; j < h; j++) {
    const r = h - 1 - j; // read-back starts at the bottom of the image, which is +Z
    for (let i = 0; i < w; i++) {
      const k = (j * w + i) * 4;
      data[r * w + i] = buf[k + 3] > 0.5 ? buf[k] : NaN;
    }
  }
  s.invalidate();
  return { minX: rect.minX, minZ: rect.minZ, cell, w, h, data };
}

export function rectOf(points: Vec3[], pad = 0): Rect {
  const xs = points.map((p) => p[0]), zs = points.map((p) => p[2]);
  return { minX: Math.min(...xs) - pad, maxX: Math.max(...xs) + pad, minZ: Math.min(...zs) - pad, maxZ: Math.max(...zs) + pad };
}

export function boundsRect(b: THREE.Box3, root: THREE.Object3D): Rect {
  const o = root.position;
  return { minX: b.min.x - o.x, maxX: b.max.x - o.x, minZ: b.min.z - o.z, maxZ: b.max.z - o.z };
}

export function intersect(a: Rect, b: Rect): Rect | null {
  const r = { minX: Math.max(a.minX, b.minX), maxX: Math.min(a.maxX, b.maxX), minZ: Math.max(a.minZ, b.minZ), maxZ: Math.min(a.maxZ, b.maxZ) };
  return r.maxX > r.minX && r.maxZ > r.minZ ? r : null;
}

/** Point-in-polygon on the ground plane (x, z). */
export function inPolygon(x: number, z: number, poly: Vec3[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, , zi] = poly[i];
    const [xj, , zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export const planArea = (poly: Vec3[]) => {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p[0] * q[2] - q[0] * p[2];
  }
  return Math.abs(a) / 2;
};

export type BaseMode = 'lowest' | 'average' | 'custom';
export interface VolumeResult {
  cut: number;
  fill: number;
  baseElevation: number;
  baseMode: BaseMode | 'survey';
  cellSize: number;
  coverage: number; // share of the polygon with surface data
}

/** Suggested sampling cell: about 40 000 cells over the area, between 5 cm and 2 m. */
export const autoCell = (area: number) => Math.min(2, Math.max(0.05, Math.sqrt(area / 40000)));

/** Stockpile / pit volume of the surface inside a polygon against a flat base plane. */
export function polygonVolume(s: SiteScene, poly: Vec3[], mode: BaseMode, custom?: number): VolumeResult {
  const cell = autoCell(planArea(poly));
  const g = heightGrid(s, rectOf(poly, cell), cell);
  const base = mode === 'custom' && custom !== undefined && Number.isFinite(custom) ? custom : mode === 'lowest' ? Math.min(...poly.map((p) => p[1])) : poly.reduce((t, p) => t + p[1], 0) / poly.length;
  let cut = 0, fill = 0, inside = 0, covered = 0;
  const a = g.cell * g.cell;
  for (let r = 0; r < g.h; r++)
    for (let c = 0; c < g.w; c++) {
      const x = g.minX + (c + 0.5) * g.cell, z = g.minZ + (r + 0.5) * g.cell;
      if (!inPolygon(x, z, poly)) continue;
      inside++;
      const hgt = g.data[r * g.w + c];
      if (Number.isNaN(hgt)) continue;
      covered++;
      const d = hgt - base;
      if (d > 0) fill += d * a;
      else cut -= d * a;
    }
  return { cut, fill, baseElevation: base, baseMode: mode, cellSize: g.cell, coverage: inside ? covered / inside : 0 };
}

export interface CompareResult {
  rect: Rect;
  cell: number;
  diff: Float32Array; // this survey minus the other one; NaN = no data in either
  w: number;
  h: number;
  cut: number;
  fill: number;
  cutArea: number;
  fillArea: number;
  maxAbs: number;
  threshold: number;
  surface: HeightGrid; // current survey heights, used for draping
}

/** Elevation difference between two surfaces over a rectangle, optionally limited to a polygon. */
export function compareSurfaces(s: SiteScene, other: THREE.Object3D, rect: Rect, cell: number, threshold: number, poly?: Vec3[]): CompareResult {
  const a = heightGrid(s, rect, cell);
  const b = heightGrid(s, rect, a.cell, [other]);
  const diff = new Float32Array(a.w * a.h);
  let cut = 0, fill = 0, cutArea = 0, fillArea = 0, maxAbs = 0;
  const ca = a.cell * a.cell;
  for (let r = 0; r < a.h; r++)
    for (let c = 0; c < a.w; c++) {
      const k = r * a.w + c;
      const d = a.data[k] - b.data[k];
      if (Number.isNaN(d) || (poly && !inPolygon(a.minX + (c + 0.5) * a.cell, a.minZ + (r + 0.5) * a.cell, poly))) {
        diff[k] = NaN;
        continue;
      }
      diff[k] = d;
      if (Math.abs(d) < threshold) continue;
      if (d > 0) (fill += d * ca), (fillArea += ca);
      else (cut -= d * ca), (cutArea += ca);
      maxAbs = Math.max(maxAbs, Math.abs(d));
    }
  return { rect, cell: a.cell, diff, w: a.w, h: a.h, cut, fill, cutArea, fillArea, maxAbs, threshold, surface: a };
}

// ------------------------------------------------------------------ draping

/** A mesh that follows the surface over a mapped (u, v) patch. */
export function drapeMesh(g: HeightGrid, map: (u: number, v: number) => [number, number], nu: number, nv: number, material: THREE.Material, lift = 0.06) {
  const pos = new Float32Array(nu * nv * 3);
  const uv = new Float32Array(nu * nv * 2);
  let fallback = Infinity;
  for (const v of g.data) if (!Number.isNaN(v) && v < fallback) fallback = v;
  if (!Number.isFinite(fallback)) fallback = 0;
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const u = i / (nu - 1), v = j / (nv - 1);
      const [x, z] = map(u, v);
      const y = gridHeight(g, x, z);
      const k = j * nu + i;
      pos.set([x, (Number.isNaN(y) ? fallback : y) + lift, z], k * 3);
      uv.set([u, 1 - v], k * 2);
    }
  const idx: number[] = [];
  for (let j = 0; j < nv - 1; j++)
    for (let i = 0; i < nu - 1; i++) {
      const a = j * nu + i, b = a + 1, c = a + nu, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  const mesh = new THREE.Mesh(geo, material);
  mesh.renderOrder = 2;
  return mesh;
}

/** Drawing ink on transparent paper, tinted. */
export function inkMaterial(tex: THREE.Texture, tint: string, opacity: number, paper: boolean) {
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.ShaderMaterial({
    uniforms: { map: { value: tex }, tint: { value: new THREE.Color(tint) }, opacity: { value: opacity }, paper: { value: paper ? 1 : 0 } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D map; uniform vec3 tint; uniform float opacity; uniform float paper; varying vec2 vUv;
      void main() {
        vec3 c = texture2D(map, vUv).rgb;
        float ink = pow(clamp((1.0 - dot(c, vec3(0.299, 0.587, 0.114))) * 3.0, 0.0, 1.0), 0.6);
        gl_FragColor = paper > 0.5 ? vec4(c, opacity) : vec4(tint, ink * opacity);
        if (gl_FragColor.a < 0.02) discard;
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
}

/** Red (cut) / blue (fill) colour ramp texture for a comparison. */
export function heatmapTexture(r: CompareResult, range: number) {
  const px = new Uint8Array(r.w * r.h * 4);
  for (let row = 0; row < r.h; row++)
    for (let c = 0; c < r.w; c++) {
      const d = r.diff[row * r.w + c];
      const k = ((r.h - 1 - row) * r.w + c) * 4; // DataTexture rows start at the bottom (v = 0)
      if (Number.isNaN(d) || Math.abs(d) < r.threshold) continue;
      const t = Math.min(1, Math.abs(d) / range);
      const [cr, cg, cb] = d < 0 ? [200, 40, 40] : [35, 95, 200];
      px[k] = cr;
      px[k + 1] = cg + (1 - t) * 90;
      px[k + 2] = cb;
      px[k + 3] = 90 + t * 150;
    }
  const tex = new THREE.DataTexture(px, r.w, r.h, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

// ------------------------------------------------------------------ measurement graphics

export interface MeasureShape {
  id: string;
  points: Vec3[];
  closed: boolean;
  color: string;
  selected?: boolean;
  dashed?: boolean;
}

/** Rebuilds the measurement lines and vertex markers (always drawn on top). */
export function drawMeasures(group: THREE.Group, shapes: MeasureShape[]) {
  for (const ch of [...group.children]) {
    group.remove(ch);
    const o = ch as THREE.Mesh;
    o.geometry?.dispose();
    (o.material as THREE.Material)?.dispose();
  }
  for (const s of shapes) {
    if (!s.points.length) continue;
    const pts = s.closed && s.points.length > 2 ? [...s.points, s.points[0]] : s.points;
    if (pts.length > 1) {
      const geo = new LineGeometry();
      geo.setPositions(pts.flat());
      const mat = new LineMaterial({ color: new THREE.Color(s.color).getHex(), linewidth: s.selected ? 4 : 2.5, depthTest: false, transparent: true, dashed: !!s.dashed, dashSize: 0.6, gapSize: 0.4 });
      const line = new Line2(geo, mat);
      if (s.dashed) line.computeLineDistances();
      line.renderOrder = 10;
      group.add(line);
    }
    const pgeo = new THREE.BufferGeometry();
    pgeo.setAttribute('position', new THREE.Float32BufferAttribute(s.points.flat(), 3));
    const dots = new THREE.Points(pgeo, new THREE.PointsMaterial({ color: 0xffffff, size: s.selected ? 9 : 7, sizeAttenuation: false, depthTest: false, transparent: true }));
    dots.renderOrder = 11;
    group.add(dots);
    const inner = new THREE.Points(pgeo.clone(), new THREE.PointsMaterial({ color: new THREE.Color(s.color), size: s.selected ? 6 : 4, sizeAttenuation: false, depthTest: false, transparent: true }));
    inner.renderOrder = 12;
    group.add(inner);
  }
}

/** Where a measurement's value label sits. */
export function labelAnchor(type: string, pts: Vec3[]): Vec3 {
  if (pts.length === 1) return pts[0];
  if (type === 'distance' || type === 'polyline') {
    const i = Math.floor((pts.length - 1) / 2);
    const a = pts[i], b = pts[i + 1];
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  }
  const n = pts.length;
  return [pts.reduce((t, p) => t + p[0], 0) / n, Math.max(...pts.map((p) => p[1])), pts.reduce((t, p) => t + p[2], 0) / n];
}

// ------------------------------------------------------------------ overlay alignment

export interface Similarity {
  a: number;
  b: number;
  tx: number;
  tz: number;
}
type P2 = [number, number];

/** Similarity transform (rotation + uniform scale + shift) mapping page p1→m1 and p2→m2. */
export function solveSimilarity(p1: P2, p2: P2, m1: P2, m2: P2): Similarity {
  const dpx = p2[0] - p1[0], dpy = p2[1] - p1[1];
  const dmx = m2[0] - m1[0], dmz = m2[1] - m1[1];
  const den = dpx * dpx + dpy * dpy;
  if (den < 1e-9) throw new Error('Pick two different points on the drawing.');
  // k = dm / dp as complex numbers (page y and model z are both "down/south").
  const a = (dmx * dpx + dmz * dpy) / den;
  const b = (dmz * dpx - dmx * dpy) / den;
  return { a, b, tx: m1[0] - (a * p1[0] - b * p1[1]), tz: m1[1] - (b * p1[0] + a * p1[1]) };
}

export const applySimilarity = (t: Similarity, px: number, py: number): P2 => [t.a * px - t.b * py + t.tx, t.b * px + t.a * py + t.tz];
