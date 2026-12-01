import * as THREE from "three";
import { SHADOW_PROXY_LAYER } from "./layers";
import { simplifyIndices } from "./car-lod";

/**
 * The player's car casts its sun shadow through a twin of its rigid bodywork: one position-only mesh per shadow side
 * (usually one or two draws) instead of every body mesh (the GT3: ~27 draws and 0.35 M triangles in each cascade it
 * reaches, the same again as the view draws). The twin holds the very same triangles, in the body's own frame, and
 * casts with the side three's shadow pass gives each source material, so the shadow on the road and on the car itself
 * is the one the meshes cast. It sits on SHADOW_PROXY_LAYER (the sun's shadow camera alone draws it); its sources stop
 * casting and still receive.
 *
 * Left to cast on their own: what the shadow pass draws with a material of its own (an alpha-tested map, alpha to
 * coverage, displacement, clipping), skinned or morphing meshes, a mesh with a custom depth material, a hidden mesh, and
 * whatever `skip` names (parts that move or swap on the body: the caller's).
 *
 * Its vertices are welded (a UV seam splits none of a shadow's), then its triangles are simplified off the main thread
 * (meshoptimizer, the opponents' LOD worker) within a few centimetres of the body's surface: the twin casts with all of
 * them until that is back, then with the rest.
 */

/** The welding grid (m): positions closer than this are one vertex */
const WELD_M = 1e-4;
/** The simplified twin keeps about this share of its triangles, at most... */
const SIMPLIFY_RATIO = 0.2;
/** ...within this distance of the full surface, relative to the body's size (a 4.6 m GT3: about 2.3 cm) */
const SIMPLIFY_ERROR = 0.005;

const TWIN_NAME = "CarShadowTwin";

/** The side three's (non-VSM) shadow pass draws a material with: its shadowSide, else its side flipped */
function castSide(m: THREE.Material): THREE.Side {
  if (m.shadowSide !== null && m.shadowSide !== undefined) return m.shadowSide;
  return m.side === THREE.FrontSide ? THREE.BackSide : m.side === THREE.BackSide ? THREE.FrontSide : THREE.DoubleSide;
}

/** Whether three's shadow pass draws this material with its shared depth material (no state of its own) */
function plainDepth(m: THREE.Material): boolean {
  const s = m as THREE.MeshStandardMaterial;
  if (!m.visible) return false;
  if (m.alphaToCoverage) return false;
  if ((s.alphaMap || s.map) && m.alphaTest > 0) return false;
  if (s.displacementMap && s.displacementScale !== 0) return false;
  if (m.clipShadows && Array.isArray(m.clippingPlanes) && m.clippingPlanes.length > 0) return false;
  return true;
}

export interface ShadowTwinOptions {
  /** True for an object whose subtree moves or swaps relative to `body`: it keeps casting itself */
  skip?: (obj: THREE.Object3D) => boolean;
  /** Simplify its triangles off the main thread (default true) */
  simplify?: boolean;
}

export interface ShadowTwin {
  /** The source meshes now casting through the twin */
  readonly sources: number;
  /** Its draws per shadow pass (one per side) and triangles */
  readonly draws: number;
  /** Its triangles now (fewer once the simplified ones are in) */
  readonly triangles: number;
  /** Settles once the simplified triangles are in (or kept the full ones) */
  readonly simplified: Promise<void>;
  /** Takes the twin off and gives its sources their shadows back */
  dispose(): void;
}

interface Part {
  mesh: THREE.Mesh;
  /** Index ranges of the mesh drawn by the twin (start, count), per side */
  ranges: { side: THREE.Side; start: number; count: number }[];
}

const _rel = new THREE.Matrix4();
const _inv = new THREE.Matrix4();
const _v = new THREE.Vector3();

/** Builds the twin under `body` (the rigid bodywork's node), or null when nothing qualifies */
export function installShadowTwin(body: THREE.Object3D, options: ShadowTwinOptions = {}): ShadowTwin | null {
  body.updateMatrixWorld(true);
  _inv.copy(body.matrixWorld).invert();
  const parts: Part[] = [];
  const visit = (obj: THREE.Object3D) => {
    if (obj !== body && (!obj.visible || options.skip?.(obj) || obj.name === TWIN_NAME)) return;
    const mesh = obj as THREE.Mesh;
    if (
      mesh.isMesh &&
      mesh.castShadow &&
      !(mesh as THREE.SkinnedMesh).isSkinnedMesh &&
      !(mesh as THREE.InstancedMesh).isInstancedMesh &&
      mesh.customDepthMaterial === undefined &&
      mesh.geometry?.attributes.position &&
      Object.keys(mesh.geometry.morphAttributes).length === 0
    ) {
      const g = mesh.geometry;
      const total = g.index ? g.index.count : g.attributes.position.count;
      const drawStart = Math.max(0, g.drawRange.start);
      const drawEnd = Math.min(total, g.drawRange.start + g.drawRange.count);
      const ranges: Part["ranges"] = [];
      if (Array.isArray(mesh.material)) {
        // Every group drawn (or none can be: a multi-material mesh without groups draws nothing)
        for (const group of g.groups) {
          const m = mesh.material[group.materialIndex ?? 0];
          if (!m) continue;
          const start = Math.max(drawStart, group.start);
          const end = Math.min(drawEnd, group.start + group.count);
          if (end <= start) continue;
          if (!plainDepth(m)) return void visitChildren(obj);
          ranges.push({ side: castSide(m), start, count: end - start });
        }
      } else if (mesh.material && plainDepth(mesh.material) && drawEnd > drawStart) {
        ranges.push({ side: castSide(mesh.material), start: drawStart, count: drawEnd - drawStart });
      }
      if (ranges.length) parts.push({ mesh, ranges });
    }
    visitChildren(obj);
  };
  const visitChildren = (obj: THREE.Object3D) => {
    for (const child of obj.children) visit(child);
  };
  visit(body);
  if (!parts.length) return null;

  // One geometry per side: positions in the body's frame (welded), triangles in their source order
  const bySide = new Map<THREE.Side, { positions: number[]; indices: number[]; weld: Map<number, number> }>();
  for (const { mesh, ranges } of parts) {
    _rel.multiplyMatrices(_inv, mesh.matrixWorld);
    const flip = _rel.determinant() < 0;
    const pos = mesh.geometry.attributes.position;
    const index = mesh.geometry.index;
    for (const r of ranges) {
      let out = bySide.get(r.side);
      if (!out) bySide.set(r.side, (out = { positions: [], indices: [], weld: new Map() }));
      // Only the vertices this range uses, renumbered
      const remap = new Map<number, number>();
      const tri: number[] = [0, 0, 0];
      for (let i = r.start; i + 2 < r.start + r.count; i += 3) {
        for (let k = 0; k < 3; k++) {
          const src = index ? index.getX(i + k) : i + k;
          let dst = remap.get(src);
          if (dst === undefined) {
            _v.fromBufferAttribute(pos, src).applyMatrix4(_rel);
            // A key exact in a double: 17 bits a coordinate on the welding grid (+-6.5 m)
            const key =
              ((Math.round(_v.x / WELD_M) + 65536) * 131072 + (Math.round(_v.y / WELD_M) + 65536)) * 131072 + (Math.round(_v.z / WELD_M) + 65536);
            dst = out.weld.get(key);
            if (dst === undefined) {
              dst = out.positions.length / 3;
              out.weld.set(key, dst);
              out.positions.push(_v.x, _v.y, _v.z);
            }
            remap.set(src, dst);
          }
          tri[k] = dst;
        }
        // A triangle the weld collapsed casts nothing
        if (tri[0] === tri[1] || tri[1] === tri[2] || tri[0] === tri[2]) continue;
        if (flip) out.indices.push(tri[0], tri[2], tri[1]);
        else out.indices.push(tri[0], tri[1], tri[2]);
      }
    }
  }

  const twins: THREE.Mesh[] = [];
  let triangles = 0;
  let disposed = false;
  const jobs: Promise<void>[] = [];
  for (const [side, { positions, indices }] of bySide) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    const vertexCount = positions.length / 3;
    geometry.setIndex(vertexCount > 65535 ? new THREE.Uint32BufferAttribute(indices, 1) : new THREE.Uint16BufferAttribute(indices, 1));
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    const material = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true });
    material.side = side;
    material.shadowSide = side;
    const twin = new THREE.Mesh(geometry, material);
    twin.name = TWIN_NAME;
    twin.layers.set(SHADOW_PROXY_LAYER);
    twin.castShadow = true;
    twin.receiveShadow = false;
    twin.matrixAutoUpdate = false;
    body.add(twin);
    twin.updateMatrixWorld(true);
    twins.push(twin);
    triangles += indices.length / 3;
    if (options.simplify !== false && indices.length >= 3000) {
      const full = indices.length;
      jobs.push(
        simplifyIndices(new Float32Array(positions), new Uint32Array(indices), Math.floor((full * SIMPLIFY_RATIO) / 3) * 3, SIMPLIFY_ERROR).then((fewer) => {
          if (!fewer || disposed) return;
          // A geometry of its own for the new index (three frees a geometry's buffers only all together): the old one
          // goes, and the positions upload again with the new
          const lighter = new THREE.BufferGeometry();
          lighter.setAttribute("position", geometry.attributes.position);
          lighter.setIndex(new THREE.BufferAttribute(fewer, 1));
          lighter.boundingSphere = geometry.boundingSphere;
          lighter.boundingBox = geometry.boundingBox;
          twin.geometry = lighter;
          geometry.dispose();
          triangles += (fewer.length - full) / 3;
        })
      );
    }
  }
  for (const { mesh } of parts) mesh.castShadow = false;

  return {
    sources: parts.length,
    draws: twins.length,
    get triangles() {
      return triangles;
    },
    simplified: Promise.all(jobs).then(() => {}),
    dispose() {
      disposed = true;
      for (const { mesh } of parts) mesh.castShadow = true;
      for (const twin of twins) {
        twin.removeFromParent();
        twin.geometry.dispose();
        (twin.material as THREE.Material).dispose();
      }
      twins.length = 0;
    },
  };
}
