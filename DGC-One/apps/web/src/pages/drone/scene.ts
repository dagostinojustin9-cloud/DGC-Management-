import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { fileUrl } from '../../lib/upload';

export type Vec3 = [number, number, number];
export interface CameraView {
  position: Vec3;
  target: Vec3;
}
export interface SceneAsset {
  id: string;
  kind: string;
  file_id: string;
  extension: string;
  original_name: string;
  size_bytes: number;
  metadata: { up?: 'y' | 'z'; bounds?: { minX: number; maxX: number; minZ: number; maxZ: number }; gsdMetres?: number } | null;
}

/** Formats a browser can display directly. Everything else is download-only. */
export const VIEWABLE: Record<string, string[]> = {
  model: ['glb', 'gltf', 'obj', 'ply'],
  pointcloud: ['ply'],
  orthophoto: ['png', 'jpg', 'jpeg'],
};
export const isViewable = (a: Pick<SceneAsset, 'kind' | 'extension'>) => !!VIEWABLE[a.kind]?.includes(a.extension);

const v3 = (a: Vec3) => new THREE.Vector3(a[0], a[1], a[2]);
const arr = (v: THREE.Vector3): Vec3 => [+v.x.toFixed(4), +v.y.toFixed(4), +v.z.toFixed(4)];

/**
 * A Three.js scene for one drone dataset. Renders on demand (only while the camera
 * moves or something changed) to keep laptops and tablets cool.
 *
 * Coordinates handed in and out are in the MODEL's own frame (what is stored in the
 * database), so they stay valid whatever re-centring is done for display precision.
 */
export class SiteScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(50, 1, 0.1, 10000);
  readonly controls: OrbitControls;
  /** Holds loaded content; its transform maps model frame → world. */
  readonly root = new THREE.Group();
  /** Lines, markers and other helpers drawn in the model frame. */
  readonly helpers = new THREE.Group();
  /** Draped drawings and comparison heat maps, in the model frame. */
  readonly overlays = new THREE.Group();
  /** A second survey loaded for comparison (hidden). */
  compareGroup: THREE.Group | null = null;
  bounds = new THREE.Box3();
  onRender: (() => void) | null = null;
  private dirty = true;
  private ro: ResizeObserver;
  private raycaster = new THREE.Raycaster();
  private anim: { from: CameraView; to: CameraView; t0: number; ms: number } | null = null;
  private disposed = false;

  constructor(private container: HTMLElement, dark: boolean) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);
    this.setTheme(dark);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x77736a, 2.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(0.5, 1, 0.35);
    this.scene.add(sun);
    this.scene.add(this.root);
    this.root.add(this.helpers);
    this.root.add(this.overlays);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.15;
    this.controls.screenSpacePanning = true;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.addEventListener('change', () => (this.dirty = true));
    this.raycaster.params.Points = { threshold: 0.15 };
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  setTheme(dark: boolean) {
    this.scene.background = new THREE.Color(dark ? 0x23262b : 0xd5dae0);
    this.dirty = true;
  }

  invalidate() {
    this.dirty = true;
  }

  private resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = `${w}px`;
    this.renderer.domElement.style.height = `${h}px`;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private frame() {
    if (this.anim) {
      const t = Math.min(1, (performance.now() - this.anim.t0) / this.anim.ms);
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      this.camera.position.lerpVectors(v3(this.anim.from.position), v3(this.anim.to.position), e);
      this.controls.target.lerpVectors(v3(this.anim.from.target), v3(this.anim.to.target), e);
      if (t >= 1) this.anim = null;
      this.dirty = true;
    }
    if (this.controls.update()) this.dirty = true;
    if (!this.dirty) return;
    this.dirty = false;
    this.renderer.render(this.scene, this.camera);
    this.onRender?.();
  }

  // ------------------------------------------------------------------ loading

  /** Loaded survey content (what measurements and picking work against). */
  content(): THREE.Object3D[] {
    return this.root.children.filter((o) => o !== this.helpers && o !== this.overlays && o !== this.compareGroup);
  }

  /** Loads another survey's model, hidden, in the same frame, for surface comparison. */
  async loadCompare(assets: SceneAsset[], onProgress: (loaded: number, total: number) => void) {
    this.clearCompare();
    const g = new THREE.Group();
    g.visible = false;
    const models = assets.filter((a) => (a.kind === 'model' || a.kind === 'pointcloud') && isViewable(a));
    if (!models.length) throw new Error('The other dataset has no 3D model that can be displayed.');
    const total = models.reduce((s, a) => s + a.size_bytes, 0) || 1;
    for (const a of models) {
      const obj = await this.loadAsset(a, (n) => onProgress(n, total));
      if (a.metadata?.up === 'z') obj.rotation.x = -Math.PI / 2;
      g.add(obj);
    }
    if (this.disposed) return g;
    this.compareGroup = g;
    this.root.add(g);
    g.updateMatrixWorld(true);
    return g;
  }

  clearCompare() {
    if (!this.compareGroup) return;
    this.root.remove(this.compareGroup);
    disposeTree(this.compareGroup);
    this.compareGroup = null;
  }

  async load(assets: SceneAsset[], onProgress: (loaded: number, total: number) => void) {
    const models = assets.filter((a) => (a.kind === 'model' || a.kind === 'pointcloud') && isViewable(a));
    const ortho = assets.find((a) => a.kind === 'orthophoto' && isViewable(a));
    const list = models.length ? models : ortho ? [ortho] : [];
    const total = list.reduce((s, a) => s + a.size_bytes, 0) || 1;
    const done = new Map<string, number>();
    const report = () => onProgress([...done.values()].reduce((s, n) => s + n, 0), total);
    for (const a of list) {
      const obj = await this.loadAsset(a, (n) => {
        done.set(a.id, n);
        report();
      });
      if (this.disposed) return;
      if (a.metadata?.up === 'z') obj.rotation.x = -Math.PI / 2; // Z-up exports (many OBJ/PLY) → Y-up
      obj.userData.assetId = a.id;
      this.root.add(obj);
    }
    // Re-centre very large coordinates (e.g. UTM) to avoid float precision jitter.
    const box = new THREE.Box3().setFromObject(this.root);
    const c = box.getCenter(new THREE.Vector3());
    if (c.length() > 10000) this.root.position.set(-c.x, -c.y, -c.z);
    this.root.updateMatrixWorld(true);
    this.bounds = new THREE.Box3().setFromObject(this.root);
    this.fit(false);
  }

  private async loadAsset(a: SceneAsset, progress: (bytes: number) => void): Promise<THREE.Object3D> {
    const url = fileUrl(a.file_id);
    const onProg = (e: ProgressEvent) => progress(e.loaded);
    if (a.extension === 'glb' || a.extension === 'gltf') {
      const loader = new GLTFLoader();
      const draco = new DRACOLoader().setDecoderPath('/vendor/draco/');
      loader.setDRACOLoader(draco);
      loader.setMeshoptDecoder(MeshoptDecoder);
      try {
        const gltf = await loader.loadAsync(url, onProg);
        return gltf.scene;
      } finally {
        draco.dispose();
      }
    }
    if (a.extension === 'obj') {
      const obj = await new OBJLoader().loadAsync(url, onProg);
      obj.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).material = new THREE.MeshStandardMaterial({ color: 0xb9b4aa, roughness: 0.95, side: THREE.DoubleSide, vertexColors: !!(o as THREE.Mesh).geometry.attributes.color });
      });
      return obj;
    }
    if (a.extension === 'ply') {
      const geo = await new PLYLoader().loadAsync(url, onProg);
      const colors = !!geo.attributes.color;
      if (!geo.index) {
        const pts = new THREE.Points(geo, new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors: colors, color: colors ? 0xffffff : 0x9a9a9a }));
        return pts;
      }
      if (!geo.attributes.normal) geo.computeVertexNormals();
      return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: colors, color: colors ? 0xffffff : 0xb9b4aa, roughness: 0.95, side: THREE.DoubleSide }));
    }
    // Orthophoto image as a flat plane on the ground.
    const tex = await new THREE.TextureLoader().loadAsync(url, onProg);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const img = tex.image as { width: number; height: number };
    const b = a.metadata?.bounds;
    const gsd = a.metadata?.gsdMetres ?? 0.1;
    const w = b ? b.maxX - b.minX : img.width * gsd;
    const d = b ? b.maxZ - b.minZ : img.height * gsd;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ map: tex }));
    plane.rotation.x = -Math.PI / 2;
    plane.position.set((b?.minX ?? 0) + w / 2, 0, (b?.minZ ?? 0) + d / 2);
    return plane;
  }

  // ------------------------------------------------------------------ camera

  getView(): CameraView {
    return { position: this.toModel(this.camera.position), target: this.toModel(this.controls.target) };
  }

  setView(v: CameraView, animate = true) {
    const to = { position: arr(this.toWorldV(v.position)), target: arr(this.toWorldV(v.target)) };
    if (!animate) {
      this.camera.position.copy(v3(to.position));
      this.controls.target.copy(v3(to.target));
      this.dirty = true;
      return;
    }
    this.anim = { from: { position: arr(this.camera.position), target: arr(this.controls.target) }, to, t0: performance.now(), ms: 450 };
  }

  private radius() {
    return Math.max(1, this.bounds.getBoundingSphere(new THREE.Sphere()).radius);
  }

  fit(animate = true) {
    const r = this.radius();
    const c = this.bounds.getCenter(new THREE.Vector3());
    this.camera.near = Math.max(0.05, r / 2000);
    this.camera.far = r * 20;
    this.camera.updateProjectionMatrix();
    this.controls.maxDistance = r * 6;
    const to: CameraView = { position: arr(c.clone().add(new THREE.Vector3(0.55, 0.75, 1.0).multiplyScalar(r * 1.05))), target: arr(c) };
    this.anim = animate ? { from: { position: arr(this.camera.position), target: arr(this.controls.target) }, to, t0: performance.now(), ms: 450 } : null;
    if (!animate) {
      this.camera.position.copy(v3(to.position));
      this.controls.target.copy(v3(to.target));
    }
    this.dirty = true;
  }

  topView() {
    const r = this.radius();
    const c = this.bounds.getCenter(new THREE.Vector3());
    const fov = (this.camera.fov * Math.PI) / 180;
    const h = (r / Math.tan(fov / 2)) * 0.85;
    this.anim = { from: { position: arr(this.camera.position), target: arr(this.controls.target) }, to: { position: [c.x, c.y + h, c.z + h * 0.001], target: arr(c) }, t0: performance.now(), ms: 450 };
  }

  focus(p: Vec3) {
    const w = this.toWorldV(p);
    const off = this.camera.position.clone().sub(this.controls.target);
    const dist = Math.min(off.length(), this.radius() * 0.5);
    off.setLength(Math.max(dist, 8));
    this.anim = { from: { position: arr(this.camera.position), target: arr(this.controls.target) }, to: { position: arr(w.clone().add(off)), target: arr(w) }, t0: performance.now(), ms: 450 };
  }

  // ------------------------------------------------------------------ picking / projection

  toModel(v: THREE.Vector3): Vec3 {
    return arr(this.root.worldToLocal(v.clone()));
  }
  toWorldV(p: Vec3) {
    return this.root.localToWorld(v3(p));
  }

  /** Surface point under a client (screen) position, in model coordinates. */
  pick(clientX: number, clientY: number): { point: Vec3; normal: Vec3 | undefined } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    this.raycaster.params.Points = { threshold: this.radius() / 800 };
    const hit = this.raycaster.intersectObjects(this.content(), true)[0];
    if (!hit) return null;
    let normal: Vec3 | undefined;
    if (hit.face) {
      const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
      normal = arr(n.applyQuaternion(this.root.getWorldQuaternion(new THREE.Quaternion()).invert()));
    }
    return { point: this.toModel(hit.point), normal };
  }

  /** Screen position (CSS px inside the canvas) of a model point. */
  project(p: Vec3): { x: number; y: number; visible: boolean } {
    const v = this.toWorldV(p).project(this.camera);
    const w = this.container.clientWidth, h = this.container.clientHeight;
    return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, visible: v.z > -1 && v.z < 1 };
  }

  async snapshot(maxW = 640): Promise<Blob | null> {
    this.renderer.render(this.scene, this.camera);
    const src = this.renderer.domElement;
    const s = Math.min(1, maxW / src.width);
    const c = document.createElement('canvas');
    c.width = Math.round(src.width * s);
    c.height = Math.round(src.height * s);
    c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height);
    return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
  }

  dispose() {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this.ro.disconnect();
    this.controls.dispose();
    disposeTree(this.scene);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

export function disposeTree(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of mats) {
      for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
      const u = (mat as THREE.ShaderMaterial).uniforms;
      if (u) for (const x of Object.values(u)) if (x.value instanceof THREE.Texture) x.value.dispose();
      mat.dispose();
    }
  });
}
