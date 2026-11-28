import * as THREE from "three";
import { cloneWithHooks } from "./brake-glow";
import { perCarCopyOf } from "./car-pool-source";
import { prepareCarSurfaceMaterial } from "./car-surface";
import { prepareLampMaterial } from "./car-lamp-light";
import { applyNodePatch } from "./node-patches";
import { patchShader, type ShaderPatch } from "./shader-patch";
import { tyrePoolMaterial } from "./tyre-deformation";

/*
 * The AI field drawn by part, not by car. Every opponent's rig is still built, posed and updated as before (LOD, wheel
 * spin, steering, aero flaps, lamps, brake glow, dirt), but its meshes are not drawn: each frame the pool reads their
 * world matrices and draws every car's copy of a part (one geometry, at one level of detail, in one material) as one
 * instanced draw. Eleven cars of one model cost about what one did.
 *
 * What differs per car rides along per instance:
 * - aLcGrime / aLcGrimePlane: the car's dirt and its ground plane (car-surface.ts), and the part's scale for the dirt's
 *   noise (aLcGrime.y)
 * - aLcLamp: the circuit lamps' light at the car (car-lamp-light.ts)
 * - aLcEmissive: a disc's glow or a lamp lens's light, from the car's own copy of the material (`emissive` copies)
 * - instanceColor: a rim's livery tint (`color` copies)
 * A car's own copy nobody marked (car-pool-source.ts) is drawn as its own material: one draw for that car, as before.
 * Deforming tyres are drawn at rest (tyre-deformation.ts tyrePoolMaterial); the visual-fx manager keeps the cars close
 * to the player's (and the one a replay follows) on their own rigs, where the tyres deform.
 *
 * A rig mesh the pool draws keeps its visibility (LOD, hidden parts, a hidden car still read it) and drops out of every
 * camera by an empty layer mask; `release` gives it back its layers.
 */

/** How often a car is walked for meshes it added (a late model load) */
const RESCAN_MS = 1000;

interface Part {
  mesh: THREE.Mesh;
  /** Its own layers, while the pool hides it */
  mask: number;
  hidden: boolean;
  /** The bucket it was last drawn in, and the geometry / material it was for */
  bucket: Bucket | null;
  geometry: THREE.BufferGeometry | null;
  material: THREE.Material | THREE.Material[] | null;
  layers: number;
}

interface CarParts {
  parts: Part[];
  known: WeakSet<THREE.Object3D>;
  nextScanMs: number;
  /** This frame's instances: their buckets, the car's own materials and the matrices (16 floats each) */
  buckets: Bucket[];
  owns: (THREE.Material | null)[];
  matrices: Float32Array;
  count: number;
  /** The car's values this frame */
  grime: number;
  plane: THREE.Vector4;
  lamp: THREE.Color;
  lit: boolean;
  /** Its reach this frame (in the pool's frame): a camera that cannot see it draws none of its parts */
  center: THREE.Vector3;
  radius: number;
}

/** A car's values for this frame's instances */
export interface PoolCarValues {
  /** Dirt (x, 0-1) and ground plane (world: up xyz, offset w), or null for a clean car */
  grime: THREE.Vector4 | null;
  plane: THREE.Vector4;
  /** The circuit lamps' light at the car (linear), or null outside it */
  lamp: THREE.Color | null;
}

type Vary = "emissive" | "color" | null;

const _m = new THREE.Matrix4();
const _inv = new THREE.Matrix4();
const _proj = new THREE.Matrix4();
const _frustum = new THREE.Frustum();
const _camPos = new THREE.Vector3();
const _corner = new THREE.Vector3();
const _min = new THREE.Vector3();
const _max = new THREE.Vector3();
const _c = new THREE.Color();

/** A sphere (pool frame) beside the camera's view (its four side planes) and nearer than `far` */
function seen(center: THREE.Vector3, radius: number, far: number): boolean {
  for (let i = 0; i < 4; i++) if (_frustum.planes[i].distanceToPoint(center) < -radius) return false;
  return center.distanceTo(_camPos) - radius <= far;
}

/** Per-instance attributes and their sizes */
const ATTRS = [
  ["aLcGrime", 4],
  ["aLcGrimePlane", 4],
  ["aLcLamp", 3],
] as const;

class Bucket {
  mesh: THREE.InstancedMesh;
  count = 0;
  private readonly geometry: THREE.BufferGeometry;
  private readonly attrs = new Map<string, THREE.InstancedBufferAttribute>();
  private readonly min = new THREE.Vector3();
  private readonly max = new THREE.Vector3();
  private readonly radius: number;

  constructor(
    private readonly parent: THREE.Object3D,
    source: THREE.BufferGeometry,
    private readonly material: THREE.Material | THREE.Material[],
    readonly vary: Vary,
    private readonly layers: number,
    private readonly castShadow: boolean,
    private readonly receiveShadow: boolean,
    private readonly renderOrder: number
  ) {
    // The rig's geometry's buffers, shared, and the instances' own attributes (never added to the rig's geometry)
    const g = new THREE.BufferGeometry();
    g.index = source.index;
    for (const [name, attr] of Object.entries(source.attributes)) g.setAttribute(name, attr);
    for (const grp of source.groups) g.addGroup(grp.start, grp.count, grp.materialIndex);
    g.drawRange = { ...source.drawRange };
    if (!source.boundingSphere) source.computeBoundingSphere();
    g.boundingSphere = source.boundingSphere!.clone();
    this.geometry = g;
    this.radius = g.boundingSphere.radius + g.boundingSphere.center.length();
    this.mesh = this.build(16);
  }

  private build(capacity: number): THREE.InstancedMesh {
    for (const [name, size] of ATTRS) this.addAttr(name, size, capacity);
    if (this.vary === "emissive") this.addAttr("aLcEmissive", 3, capacity);
    const mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    mesh.name = "OpponentPoolPart";
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (this.vary === "color") {
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    mesh.count = 0;
    mesh.visible = false;
    mesh.layers.mask = this.layers;
    mesh.castShadow = this.castShadow;
    mesh.receiveShadow = this.receiveShadow;
    mesh.renderOrder = this.renderOrder;
    mesh.matrixAutoUpdate = false;
    mesh.boundingSphere = new THREE.Sphere();
    this.parent.add(mesh);
    return mesh;
  }

  private addAttr(name: string, size: number, capacity: number): void {
    const old = this.attrs.get(name);
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size);
    attr.setUsage(THREE.DynamicDrawUsage);
    if (old) (attr.array as Float32Array).set(old.array as Float32Array);
    this.attrs.set(name, attr);
    this.geometry.setAttribute(name, attr);
  }

  begin(): void {
    this.count = 0;
    this.min.set(Infinity, Infinity, Infinity);
    this.max.set(-Infinity, -Infinity, -Infinity);
  }

  push(e: Float32Array, off: number, car: CarParts, own: THREE.Material | null): void {
    let mesh = this.mesh;
    if (this.count >= mesh.instanceMatrix.count) {
      // Twice the room, keeping what this frame has written so far
      const grown = this.build(mesh.instanceMatrix.count * 2);
      (grown.instanceMatrix.array as Float32Array).set(mesh.instanceMatrix.array as Float32Array);
      if (grown.instanceColor && mesh.instanceColor) (grown.instanceColor.array as Float32Array).set(mesh.instanceColor.array as Float32Array);
      mesh.removeFromParent();
      mesh.dispose();
      this.mesh = mesh = grown;
    }
    const i = this.count;
    (mesh.instanceMatrix.array as Float32Array).set(e.subarray(off, off + 16), i * 16);
    const grime = this.attrs.get("aLcGrime")!.array as Float32Array;
    grime[i * 4] = car.grime;
    grime[i * 4 + 1] = Math.hypot(e[off], e[off + 1], e[off + 2]);
    grime[i * 4 + 2] = 0;
    grime[i * 4 + 3] = 0;
    car.plane.toArray(this.attrs.get("aLcGrimePlane")!.array, i * 4);
    const lamp = this.attrs.get("aLcLamp")!.array as Float32Array;
    if (car.lit) car.lamp.toArray(lamp, i * 3);
    else lamp.fill(0, i * 3, i * 3 + 3);
    if (this.vary === "emissive") {
      const m = own as THREE.MeshStandardMaterial | null;
      if (m?.emissive) _c.copy(m.emissive).multiplyScalar(m.emissiveIntensity ?? 1);
      else _c.setRGB(0, 0, 0);
      _c.toArray(this.attrs.get("aLcEmissive")!.array, i * 3);
    } else if (this.vary === "color" && mesh.instanceColor) {
      const m = own as THREE.MeshStandardMaterial | null;
      (m?.color ?? _c.setRGB(1, 1, 1)).toArray(mesh.instanceColor.array, i * 3);
    }
    // The instance's reach: its translation and the geometry's radius at the matrix's largest scale
    const r = this.reach(e, off);
    this.min.min(_corner.set(e[off + 12] - r, e[off + 13] - r, e[off + 14] - r));
    this.max.max(_corner.set(e[off + 12] + r, e[off + 13] + r, e[off + 14] + r));
    this.count++;
  }

  /** How far an instance with this matrix reaches from its origin */
  reach(e: Float32Array, off: number): number {
    const sx = e[off] * e[off] + e[off + 1] * e[off + 1] + e[off + 2] * e[off + 2];
    const sy = e[off + 4] * e[off + 4] + e[off + 5] * e[off + 5] + e[off + 6] * e[off + 6];
    const sz = e[off + 8] * e[off + 8] + e[off + 9] * e[off + 9] + e[off + 10] * e[off + 10];
    return this.radius * Math.sqrt(Math.max(sx, sy, sz));
  }

  end(): void {
    const mesh = this.mesh;
    mesh.count = this.count;
    mesh.visible = this.count > 0;
    if (!this.count) return;
    const flag = (a: THREE.BufferAttribute, size: number) => {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.count * size);
      a.needsUpdate = true;
    };
    flag(mesh.instanceMatrix, 16);
    if (mesh.instanceColor) flag(mesh.instanceColor, 3);
    for (const [name, size] of ATTRS) flag(this.attrs.get(name)!, size);
    if (this.vary === "emissive") flag(this.attrs.get("aLcEmissive")!, 3);
    const sphere = mesh.boundingSphere!;
    sphere.center.addVectors(this.min, this.max).multiplyScalar(0.5);
    sphere.radius = this.min.distanceTo(this.max) * 0.5;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.geometry.dispose();
  }
}

// --- Materials ---------------------------------------------------------------------------------------------------

const EMISSIVE_VERTEX: readonly ShaderPatch[] = [
  ["#include <common>", "#include <common>\nattribute vec3 aLcEmissive;\nvarying vec3 vLcEmissive;"],
  ["#include <begin_vertex>", "#include <begin_vertex>\n\tvLcEmissive = aLcEmissive;"],
];
const EMISSIVE_FRAGMENT: readonly ShaderPatch[] = [
  ["#include <common>", "#include <common>\nvarying vec3 vLcEmissive;"],
  ["#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= vLcEmissive;"],
];

/** The pool's shared copy of a car's own copy: emissive (white x 1, scaled per instance) or base colour (white) */
function sharedCopy(own: THREE.MeshStandardMaterial, vary: "emissive" | "color"): THREE.Material {
  const m = cloneWithHooks(own);
  if (vary === "color") {
    m.color.setRGB(1, 1, 1);
    return m;
  }
  m.emissive = new THREE.Color(1, 1, 1);
  m.emissiveIntensity = 1;
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = function (shader, renderer) {
    prev.call(this, shader, renderer);
    shader.vertexShader = patchShader(shader.vertexShader, EMISSIVE_VERTEX, "pool emissive");
    shader.fragmentShader = patchShader(shader.fragmentShader, EMISSIVE_FRAGMENT, "pool emissive");
  };
  const prevKey = m.customProgramCacheKey.bind(m);
  m.customProgramCacheKey = () => `${prevKey()}|lcpool-emissive`;
  applyNodePatch("car-pool-emissive", m);
  return m;
}

export class OpponentCarPool {
  readonly group = new THREE.Group();
  private readonly cars = new WeakMap<THREE.Object3D, CarParts>();
  private readonly buckets = new Map<string, Bucket>();
  /** The pool's shared materials, by the car copy's source, what it varies and the copy's maps */
  private readonly shared = new Map<string, THREE.Material>();
  /** Materials prepared for dirt and lamp light already */
  private readonly prepared = new WeakSet<THREE.Material>();
  private lampsOn = false;
  /** This frame's cars */
  private readonly frameCars: CarParts[] = [];

  constructor() {
    this.group.name = "OpponentCarPool";
    this.group.matrixAutoUpdate = false;
  }

  /** Cars are lit by the circuit lamps from now on: the pool's materials get the lamp light patch too */
  enableLamps(): void {
    this.lampsOn = true;
  }

  /** Starts a frame's cars (their world matrices current) */
  begin(): void {
    this.frameCars.length = 0;
    this.group.updateWorldMatrix(true, false);
    _inv.copy(this.group.matrixWorld).invert();
  }

  /**
   * Draws the car at `root` through the pool this frame. `hide`: its own meshes leave the cameras (false while the
   * shader warm-up wants both its own and the pool's programs).
   */
  add(root: THREE.Object3D, car: PoolCarValues, nowMs: number, hide = true): void {
    const parts = this.partsOf(root, nowMs);
    parts.count = 0;
    parts.grime = car.grime ? car.grime.x : 0;
    parts.plane.copy(car.plane);
    parts.lit = car.lamp !== null;
    if (car.lamp) parts.lamp.copy(car.lamp);
    const min = _min.set(Infinity, Infinity, Infinity);
    const max = _max.set(-Infinity, -Infinity, -Infinity);
    for (const p of parts.parts) {
      const mesh = p.mesh;
      if (mesh.layers.mask !== 0) {
        // Not hidden, or something gave it layers since: those are its own now
        p.mask = mesh.layers.mask;
        p.hidden = false;
      }
      if (p.mask === 0 || !shownUnder(mesh, root)) continue;
      const bucket = this.bucketFor(p);
      if (!bucket) {
        this.restore(p);
        continue;
      }
      const n = parts.count++;
      if (parts.matrices.length < (n + 1) * 16) {
        const grown = new Float32Array(parts.matrices.length * 2);
        grown.set(parts.matrices);
        parts.matrices = grown;
      }
      _m.multiplyMatrices(_inv, mesh.matrixWorld).toArray(parts.matrices, n * 16);
      parts.buckets[n] = bucket;
      parts.owns[n] = Array.isArray(mesh.material) ? null : mesh.material;
      const e = parts.matrices;
      const r = bucket.reach(e, n * 16);
      min.min(_corner.set(e[n * 16 + 12] - r, e[n * 16 + 13] - r, e[n * 16 + 14] - r));
      max.max(_corner.set(e[n * 16 + 12] + r, e[n * 16 + 13] + r, e[n * 16 + 14] + r));
      if (hide && !p.hidden) {
        mesh.layers.mask = 0;
        p.hidden = true;
      } else if (!hide) this.restore(p);
    }
    if (parts.count === 0) return;
    parts.center.addVectors(min, max).multiplyScalar(0.5);
    parts.radius = min.distanceTo(max) * 0.5;
    this.frameCars.push(parts);
  }

  /**
   * Fills the instances for one render with this frame's cars that `camera` can see (beside it and nearer than its
   * far plane): a car out of a mirror's or a reflection face's view adds no draw there. `all`: every car, seen or not
   */
  draw(camera: THREE.Camera, all = false): void {
    for (const b of this.buckets.values()) b.begin();
    const persp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera ? (camera as THREE.PerspectiveCamera) : null;
    _proj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(this.group.matrixWorld);
    _frustum.setFromProjectionMatrix(_proj, camera.coordinateSystem);
    _camPos.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(_inv);
    const far = persp ? persp.far : Infinity;
    for (const car of this.frameCars) {
      if (!all && !seen(car.center, car.radius, far)) continue;
      for (let i = 0; i < car.count; i++) car.buckets[i].push(car.matrices, i * 16, car, car.owns[i]);
    }
    for (const b of this.buckets.values()) b.end();
  }

  /** The car at `root` draws its own meshes again (it came close, became a ghost, left the field) */
  release(root: THREE.Object3D): void {
    const parts = this.cars.get(root);
    if (!parts) return;
    for (const p of parts.parts) this.restore(p);
  }

  /** Forgets a car (its rig is being disposed): its meshes get their layers back first */
  forget(root: THREE.Object3D): void {
    this.release(root);
    this.cars.delete(root);
  }

  dispose(): void {
    for (const b of this.buckets.values()) b.dispose();
    this.buckets.clear();
    for (const m of this.shared.values()) m.dispose();
    this.shared.clear();
  }

  /** Live instanced draws and the instances in them (debugging, tests) */
  stats(): { draws: number; instances: number } {
    let draws = 0;
    let instances = 0;
    for (const b of this.buckets.values()) {
      if (b.mesh.visible && b.mesh.count > 0) {
        draws++;
        instances += b.mesh.count;
      }
    }
    return { draws, instances };
  }

  private restore(p: Part): void {
    if (!p.hidden) return;
    p.mesh.layers.mask = p.mask;
    p.hidden = false;
  }

  private partsOf(root: THREE.Object3D, nowMs: number): CarParts {
    let c = this.cars.get(root);
    if (!c) {
      c = {
        parts: [],
        known: new WeakSet(),
        nextScanMs: 0,
        buckets: [],
        owns: [],
        matrices: new Float32Array(64 * 16),
        count: 0,
        grime: 0,
        plane: new THREE.Vector4(0, 1, 0, 0),
        lamp: new THREE.Color(),
        lit: false,
        center: new THREE.Vector3(),
        radius: 0,
      };
      this.cars.set(root, c);
    }
    if (nowMs >= c.nextScanMs) {
      c.nextScanMs = nowMs + RESCAN_MS;
      const cc = c;
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (cc.known.has(mesh) || !poolable(mesh)) return;
        cc.known.add(mesh);
        cc.parts.push({ mesh, mask: mesh.layers.mask, hidden: false, bucket: null, geometry: null, material: null, layers: -1 });
      });
      // Meshes the rig dropped (a rebuilt model): give them their layers back and let them go
      if (cc.parts.some((p) => p.mesh.parent === null || !isUnder(p.mesh, root))) {
        cc.parts = cc.parts.filter((p) => {
          if (p.mesh.parent !== null && isUnder(p.mesh, root)) return true;
          this.restore(p);
          cc.known.delete(p.mesh);
          return false;
        });
      }
    }
    return c;
  }

  private bucketFor(p: Part): Bucket | null {
    const mesh = p.mesh;
    // Tyres are looked up each time: the shared one changes when its first car changes compound
    if (p.bucket && p.geometry === mesh.geometry && p.material === mesh.material && p.layers === p.mask && !isTyre(mesh.material)) {
      return p.bucket;
    }
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const shared: THREE.Material[] = [];
    let vary: Vary = null;
    for (const own of mats) {
      const resolved = this.sharedFor(own);
      if (!resolved) return null;
      if (resolved.vary) {
        // One varying material per mesh (a multi-material mesh with one is drawn per car)
        if (vary || mats.length > 1) return null;
        vary = resolved.vary;
      }
      shared.push(resolved.material);
    }
    const key = `${mesh.geometry.id}|${shared.map((m) => m.id).join(",")}|${p.mask}|${mesh.castShadow ? 1 : 0}${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder}`;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = new Bucket(this.group, mesh.geometry, Array.isArray(mesh.material) ? shared : shared[0], vary, p.mask, mesh.castShadow, mesh.receiveShadow, mesh.renderOrder);
      this.buckets.set(key, bucket);
    }
    p.bucket = bucket;
    p.geometry = mesh.geometry;
    p.material = mesh.material;
    p.layers = p.mask;
    return bucket;
  }

  /** The material the pool draws `own` with, and what varies per instance */
  private sharedFor(own: THREE.Material): { material: THREE.Material; vary: Vary } | null {
    const src = perCarCopyOf(own);
    let material: THREE.Material;
    let vary: Vary = null;
    if (!src) material = own;
    else if (src.vary === "tyre") {
      const m = tyrePoolMaterial(own);
      if (!m) return null;
      material = m;
    } else {
      const std = own as THREE.MeshStandardMaterial;
      if (!std.isMeshStandardMaterial) return null;
      vary = src.vary;
      const key = `${src.source.id}|${vary}|${std.map?.id ?? -1}|${std.emissiveMap?.id ?? -1}`;
      let m = this.shared.get(key);
      if (!m) {
        m = sharedCopy(std, vary);
        this.shared.set(key, m);
      }
      material = m;
    }
    if (!this.prepared.has(material) || (this.lampsOn && !lampPrepared.has(material))) {
      this.prepared.add(material);
      prepareCarSurfaceMaterial(material);
      if (this.lampsOn) {
        prepareLampMaterial(material);
        lampPrepared.add(material);
      }
    }
    return { material, vary };
  }
}

const lampPrepared = new WeakSet<THREE.Material>();

function isTyre(material: THREE.Material | THREE.Material[]): boolean {
  return !Array.isArray(material) && perCarCopyOf(material)?.vary === "tyre";
}

/** A mesh the pool can draw: plain meshes (no skinning, morphs or instancing of their own) */
function poolable(mesh: THREE.Mesh): boolean {
  if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh || (mesh as THREE.InstancedMesh).isInstancedMesh) return false;
  if ((mesh as unknown as { isBatchedMesh?: boolean }).isBatchedMesh) return false;
  const g = mesh.geometry;
  if (!g || !g.attributes.position || Object.keys(g.morphAttributes).length > 0) return false;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const m of mats) if (!m || (m as unknown as { isShaderMaterial?: boolean }).isShaderMaterial) return false;
  return true;
}

function shownUnder(obj: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) {
    if (!o.visible) return false;
    if (o === root) return true;
  }
  return false;
}

function isUnder(obj: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (o === root) return true;
  return false;
}
