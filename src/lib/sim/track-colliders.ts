import * as THREE from 'three';
import { getActiveSurfaceTable, getActiveTrackData, getActiveTrackMetadata } from '@/lib/track-data';
import {
  createGroundHit,
  pitLaneWallExcluder,
  TrackColliderQuery,
  TrackWallQuery,
  type PitLaneWallMask,
  type RoadFacing,
  type TrackColliderBuffers,
  type TrackWallBuffers,
} from './f12026-car/TrackColliderQuery';
import { applyDrawnSurfaceRules } from './drawn-surfaces';

export interface TrackColliders {
  /** Null when the GLB has no `Track_Collider_Road`: the cars stay on the track samples' ground */
  ground: TrackColliderQuery | null;
  walls: TrackWallQuery;
  /** The circuit's surfaces were fitted to its road (`metadata.mesh.conformSurfaces`); the scene fits its road too */
  conformSurfaces: boolean;
}

const cache = new WeakMap<THREE.Object3D, TrackColliders>();

/**
 * A face at (x, z) faces the road when its normal points from it toward the active circuit's centreline, within 60°:
 * a drawn block's end, square to the road, would push a car pressed into it back along the road a metre at a step
 */
export const roadFacing: RoadFacing = (x, z, nx, nz) => {
  const { sample, lateralOffset } = getActiveTrackData(1200).projectWorldToTrack(x, z);
  const b = sample.binormal;
  const bl = Math.hypot(b.x, b.z) || 1;
  return (-Math.sign(lateralOffset) * (nx * b.x + nz * b.z)) / bl > 0.5;
};

/**
 * Bridges any ground-collider holes along a circuit's pit lane and pit boxes (e.g. narrow collider strips whose outer
 * edge drops into void at Qiddiya, Spielberg, Willow Springs, Okayama, Chang, or ungrounded box strips at Watkins
 * Glen, plus sub-2m seams like VIR). Probes a 2D (longitudinal 1 m × lateral 1.5 m) grid across the fast lane and box
 * strip, and only emits upward-facing quads over cells with missing or cliff-dropped ground (seated 1.5 cm under
 * grounded boundary corners so it never protrudes over existing asphalt). Returns null when the full pit corridor and
 * boxes are already grounded.
 */
function buildPitLaneGapBridge(
  ground: TrackColliderQuery,
  pitLane:
    | (PitLaneWallMask & {
        readonly py: ArrayLike<number>;
        readonly corridorM: number;
        readonly side: 1 | -1;
        readonly boxes: readonly { readonly offsetM: number }[];
      })
    | null
    | undefined
): THREE.Mesh | null {
  if (!pitLane || pitLane.px.length < 2) return null;
  const { px, py, pz, cum, leaveM, rejoinM, side } = pitLane;
  const n = px.length;
  const totalLen = cum[n - 1];
  const startM = Math.max(0, leaveM - 25);
  const endM = Math.min(totalLen, rejoinM + 25);
  const stepM = 1.0;
  const mCount = Math.floor((endM - startM) / stepM) + 1;
  if (mCount < 2) return null;

  // Sample centerline positions, reference Y, and right normals every 1 m
  const cx = new Float64Array(mCount);
  const cy = new Float64Array(mCount);
  const cz = new Float64Array(mCount);
  const rx = new Float64Array(mCount);
  const rz = new Float64Array(mCount);
  const ms = new Float64Array(mCount);
  let seg = 0;
  for (let k = 0; k < mCount; k++) {
    const m = Math.min(endM, startM + k * stepM);
    ms[k] = m;
    while (seg + 1 < n - 1 && cum[seg + 1] < m) seg++;
    const j = Math.min(n - 1, seg + 1);
    const span = cum[j] - cum[seg];
    const t = span > 1e-6 ? Math.max(0, Math.min(1, (m - cum[seg]) / span)) : 0;
    cx[k] = px[seg] + (px[j] - px[seg]) * t;
    cy[k] = py[seg] + (py[j] - py[seg]) * t;
    cz[k] = pz[seg] + (pz[j] - pz[seg]) * t;
    const dx = px[j] - px[seg];
    const dz = pz[j] - pz[seg];
    const d = Math.hypot(dx, dz) || 1;
    // Right normal in XZ: (-tz, tx)
    rx[k] = -dz / d;
    rz[k] = dx / d;
  }

  // Lateral offsets covering both sides of the fast lane (generous for tight entry bends like Monaco) AND every pit
  // box + apron margin. Quads are only emitted over genuine ground voids, so extending past real asphalt adds nothing
  // where ground already exists.
  let minOff = -5.7;
  let maxOff = 5.7;
  const boxSideSpan = Math.max(8.0, pitLane.corridorM + 1.5);
  if (side > 0) maxOff = Math.max(maxOff, boxSideSpan);
  else minOff = Math.min(minOff, -boxSideSpan);
  for (const b of pitLane.boxes) {
    if (b.offsetM - 2.5 < minOff) minOff = b.offsetM - 2.5;
    if (b.offsetM + 2.5 > maxOff) maxOff = b.offsetM + 2.5;
  }
  const latStep = 1.5;
  const offsets: number[] = [minOff];
  for (let o = Math.ceil(minOff / latStep) * latStep; o < maxOff - 0.25; o += latStep) {
    if (o > minOff + 0.25) offsets.push(o);
  }
  if (!offsets.some((o) => Math.abs(o) < 0.25)) offsets.push(0);
  offsets.push(maxOff);
  offsets.sort((a, b) => a - b);
  const cols = offsets.length;

  // Pass 1: centerline ground reference height at every 1 m slice
  const hit = createGroundHit();
  const centerY = new Float64Array(mCount);
  const centerMiss = new Uint8Array(mCount);
  for (let k = 0; k < mCount; k++) {
    if (ground.query(cx[k], cz[k], cy[k] + 4.0, hit)) {
      centerY[k] = hit.height;
    } else {
      centerMiss[k] = 1;
    }
  }
  for (let k = 0; k < mCount; k++) {
    if (!centerMiss[k]) continue;
    let prev = k - 1;
    while (prev >= 0 && centerMiss[prev]) prev--;
    let next = k + 1;
    while (next < mCount && centerMiss[next]) next++;
    if (prev >= 0 && next < mCount) {
      const u = (ms[k] - ms[prev]) / Math.max(1e-6, ms[next] - ms[prev]);
      centerY[k] = centerY[prev] + (centerY[next] - centerY[prev]) * u;
    } else if (prev >= 0) {
      centerY[k] = centerY[prev] + (cy[k] - cy[prev]);
    } else if (next < mCount) {
      centerY[k] = centerY[next] + (cy[k] - cy[next]);
    } else {
      centerY[k] = cy[k];
    }
  }

  // Pass 2: 2D ground probe across every (k, col).
  // Only mark genuine ground holes (no collider beneath, or a >4 m cliff drop into an underpass/void); never treat
  // sloped pit surfaces (e.g. Monaco's downhill pit entry) as missing.
  const gridH = new Float64Array(mCount * cols);
  const gridMiss = new Uint8Array(mCount * cols);
  let holeCount = 0;
  let centerCol = 0;
  let bestCenterAbs = Infinity;
  for (let j = 0; j < cols; j++) {
    if (Math.abs(offsets[j]) < bestCenterAbs) {
      bestCenterAbs = Math.abs(offsets[j]);
      centerCol = j;
    }
  }
  for (let k = 0; k < mCount; k++) {
    const refY = centerY[k];
    for (let j = 0; j < cols; j++) {
      const idx = k * cols + j;
      const off = offsets[j];
      const wx = cx[k] + rx[k] * off;
      const wz = cz[k] + rz[k] * off;
      if (ground.query(wx, wz, refY + 2.5, hit) && hit.height >= refY - 4.0) {
        gridH[idx] = hit.height;
      } else {
        gridMiss[idx] = 1;
        holeCount++;
      }
    }
  }
  if (holeCount === 0) return null;

  // Pass 3: anchor the centerline column to the smoothly-interpolated `centerY[k]` whenever the centerline itself is
  // missing, then fill any other missing column by walking strictly inward toward the centerline (stopping at
  // `centerCol`). Never pull heights from outer berms or lower off-track roads into a missing centerline.
  for (let k = 0; k < mCount; k++) {
    const cIdx = k * cols + centerCol;
    if (gridMiss[cIdx]) gridH[cIdx] = centerY[k];
  }
  const isCleanSource = (k: number, col: number): boolean =>
    col === centerCol || (!gridMiss[k * cols + col] && Math.abs(gridH[k * cols + col] - centerY[k]) <= 0.4);
  for (let k = 0; k < mCount; k++) {
    const centerGrounded = !gridMiss[k * cols + centerCol];
    for (let j = 0; j < cols; j++) {
      if (j === centerCol) continue;
      const idx = k * cols + j;
      if (!gridMiss[idx]) continue;
      const step = j > centerCol ? -1 : 1;
      let inward = j + step;
      while (inward !== centerCol && !isCleanSource(k, inward)) inward += step;
      const yIn = gridH[k * cols + inward];
      let outward = j - step;
      while (centerGrounded && outward >= 0 && outward < cols && !isCleanSource(k, outward)) outward -= step;
      if (centerGrounded && outward >= 0 && outward < cols) {
        const yOut = gridH[k * cols + outward];
        if (Math.abs(yOut - yIn) <= 0.25) {
          const u = Math.abs(offsets[j] - offsets[inward]) / Math.max(1e-6, Math.abs(offsets[outward] - offsets[inward]));
          gridH[idx] = yIn + (yOut - yIn) * Math.max(0, Math.min(1, u));
        } else {
          gridH[idx] = yIn;
        }
      } else {
        gridH[idx] = yIn;
      }
    }
  }

  // Pass 4: emit upward-facing (+Y) bridge quads strictly for cells that touch a missing sample (never painting over
  // already-grounded cells). Grounded corners sit 2 cm below real ground so the bridge never protrudes above asphalt.
  const pos: number[] = [];
  for (let k = 0; k + 1 < mCount; k++) {
    for (let j = 0; j + 1 < cols; j++) {
      const i00 = k * cols + j;
      const i01 = k * cols + j + 1;
      const i10 = (k + 1) * cols + j;
      const i11 = (k + 1) * cols + j + 1;
      if (!gridMiss[i00] && !gridMiss[i01] && !gridMiss[i10] && !gridMiss[i11]) continue;
      const o0 = offsets[j];
      const o1 = offsets[j + 1];
      const aLx = cx[k] + rx[k] * o0;
      const aLz = cz[k] + rz[k] * o0;
      const aRx = cx[k] + rx[k] * o1;
      const aRz = cz[k] + rz[k] * o1;
      const bLx = cx[k + 1] + rx[k + 1] * o0;
      const bLz = cz[k + 1] + rz[k + 1] * o0;
      const bRx = cx[k + 1] + rx[k + 1] * o1;
      const bRz = cz[k + 1] + rz[k + 1] * o1;
      const y00 = gridH[i00] - (gridMiss[i00] ? 0 : 0.02);
      const y01 = gridH[i01] - (gridMiss[i01] ? 0 : 0.02);
      const y10 = gridH[i10] - (gridMiss[i10] ? 0 : 0.02);
      const y11 = gridH[i11] - (gridMiss[i11] ? 0 : 0.02);
      // Counter-clockwise from above so face normals point +Y (upward)
      pos.push(aLx, y00, aLz, bRx, y11, bRz, bLx, y10, bLz);
      pos.push(aLx, y00, aLz, aRx, y01, aRz, bRx, y11, bRz);
    }
  }
  if (pos.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const mesh = new THREE.Mesh(geom);
  mesh.name = 'Track_Surface_Pitlane_Bridge';
  mesh.visible = false;
  mesh.userData = { surface: 'pitlane' };
  return mesh;
}

/**
 * The active circuit's ground and barrier colliders for its loaded track root, built once and shared by the scene,
 * every car model and the AI field
 */
export function trackColliders(root: THREE.Object3D): TrackColliders {
  let colliders = cache.get(root);
  if (!colliders) {
    const mesh = getActiveTrackMetadata().mesh;
    const conformSurfaces = mesh?.conformSurfaces === true;
    const track = getActiveTrackData(1200);
    // A GLB without a road collider (none of the shipped circuits) leaves the cars on the track samples' ground
    let ground = root.getObjectByName('Track_Collider_Road')
      ? TrackColliderQuery.fromTrackRoot(root, getActiveSurfaceTable(), {
          conformSurfaces,
          // Where the circuit's drawn surfaces say what its physics got wrong (drawn-surfaces.ts)
          prepare: (r) => applyDrawnSurfaceRules(r, track, mesh?.roadMaterials, undefined, getActiveSurfaceTable()),
        })
      : null;
    if (ground && track.pitLane) {
      const bridge = buildPitLaneGapBridge(ground, track.pitLane);
      if (bridge) {
        root.add(bridge);
        ground = TrackColliderQuery.fromTrackRoot(root, getActiveSurfaceTable(), {
          // Already conformed and prepared above; rebuild spatial grid with the pit-lane gap bridge included
          conformSurfaces,
          skipConformPass: true,
        });
        root.remove(bridge);
      }
    }
    colliders = {
      ground,
      walls: TrackWallQuery.fromTrackRoot(root, mesh?.barrierMeshes, roadFacing, pitLaneWallExcluder(track.pitLane)),
      conformSurfaces,
    };
    cache.set(root, colliders);
  }
  return colliders;
}

/** A circuit's colliders as plain data, to hand to another thread (`trackRootFromColliderData` rebuilds them there) */
export interface TrackColliderData {
  ground: TrackColliderBuffers | null;
  walls: TrackWallBuffers;
  conformSurfaces: boolean;
}

export function trackColliderData(root: THREE.Object3D): TrackColliderData {
  const { ground, walls, conformSurfaces } = trackColliders(root);
  return { ground: ground ? ground.toBuffers() : null, walls: walls.toBuffers(), conformSurfaces };
}

/**
 * A stand-in for the track's mesh where there is none (the simulation worker): cars attach to it as they do to the
 * loaded track root, and drive on the colliders rebuilt from `data`
 */
export function trackRootFromColliderData(data: TrackColliderData): THREE.Object3D {
  const root = new THREE.Object3D();
  cache.set(root, {
    ground: data.ground ? TrackColliderQuery.fromBuffers(data.ground) : null,
    walls: TrackWallQuery.fromBuffers(data.walls),
    conformSurfaces: data.conformSurfaces,
  });
  return root;
}
