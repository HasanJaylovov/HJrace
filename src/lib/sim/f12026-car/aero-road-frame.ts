/**
 * Road-frame aerodynamic clearance, road-relative roll, and road-normal strut projection helpers
 * for `VehiclePhysics`.
 *
 * Kept out of `VehiclePhysics.ts` so the core vehicle loop stays thin and modular. All hot-path functions
 * are zero-allocation and reduce bit-identically to flat-ground expressions when the road normal is (0, 1, 0).
 */
import * as THREE from 'three';

export interface Vec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface WheelRoadContact {
  readonly grounded: boolean;
  readonly hardpointWorld: Vec3Like;
  readonly ground: { readonly nx: number; readonly ny: number; readonly nz: number };
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/**
 * Perpendicular floor clearance above an axle's local road plane (m), and that axle's unit road normal.
 *
 * Measures `(pickup - groundMidpoint) · n_axle` where `groundMidpoint` sits on the road plane between the
 * left and right tyre contact locations `(hardpointWorld.x, g, hardpointWorld.z)`.
 *
 * On flat ground (`n_axle = (0, 1, 0)`), this reduces bit-identically to `pickup.y - 0.5 * (gL + gR)`.
 * On banked turns and steep grades, it eliminates the `|floorOffsetY| · sin(θ) · tan(θ)` world-Y inflation.
 */
export function axleRoadClearance(
  pickup: Vec3Like,
  wL: WheelRoadContact,
  wR: WheelRoadContact,
  gL: number,
  gR: number,
  outNormal: THREE.Vector3
): number {
  let nx: number;
  let ny: number;
  let nz: number;
  if (wL.grounded && wR.grounded) {
    nx = wL.ground.nx + wR.ground.nx;
    ny = wL.ground.ny + wR.ground.ny;
    nz = wL.ground.nz + wR.ground.nz;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-6) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 1;
      nz = 0;
    }
  } else if (wL.grounded) {
    nx = wL.ground.nx;
    ny = wL.ground.ny;
    nz = wL.ground.nz;
  } else if (wR.grounded) {
    nx = wR.ground.nx;
    ny = wR.ground.ny;
    nz = wR.ground.nz;
  } else {
    nx = 0;
    ny = 1;
    nz = 0;
  }
  outNormal.set(nx, ny, nz);

  const gy = 0.5 * (gL + gR);
  // Fast flat-road path: bit-identical to `pickup.y - 0.5 * (gL + gR)`
  if (nx === 0 && nz === 0 && ny === 1) return pickup.y - gy;

  const gx = 0.5 * (wL.hardpointWorld.x + wR.hardpointWorld.x);
  const gz = 0.5 * (wL.hardpointWorld.z + wR.hardpointWorld.z);
  return (pickup.x - gx) * nx + (pickup.y - gy) * ny + (pickup.z - gz) * nz;
}

/**
 * Chassis roll angle relative to the local road plane (rad).
 *
 * Uses the averaged front/rear road normal so a car driving flat on a 15–25° banked corner reads ~0° roll
 * rather than triggering spurious roll downforce loss. On flat ground (`n = (0, 1, 0)`), bit-identical to
 * `Math.asin(clamp(ex.y, -1, 1))`.
 */
export function roadRelativeRollRad(ex: Vec3Like, nFront: Vec3Like, nRear: Vec3Like): number {
  let nx = nFront.x + nRear.x;
  let ny = nFront.y + nRear.y;
  let nz = nFront.z + nRear.z;
  if (nx === 0 && nz === 0) return Math.asin(clamp(ex.y, -1, 1));
  const len = Math.hypot(nx, ny, nz);
  if (len > 1e-6) {
    nx /= len;
    ny /= len;
    nz /= len;
  } else {
    return Math.asin(clamp(ex.y, -1, 1));
  }
  return Math.asin(clamp(ex.x * nx + ex.y * ny + ex.z * nz, -1, 1));
}

/**
 * Factor converting world-Y hardpoint-to-hub separation `(hardpointWorld.y - hubY)` into true strut
 * length along body `_ey` on any road grade or bank: `g.ny / max(0.3, ey · g)`.
 *
 * - On flat ground (`g = (0, 1, 0)`), equals `1 / upY` bit-identically at any roll or pitch angle.
 * - On a banked/sloped plane aligned with the road (`ey = g`), equals `g.ny`, matching the tyre
 *   deflection projection `(hubY - g.height) * g.ny` with zero spurious body sink or lift.
 */
export function roadNormalStrutScale(
  grounded: boolean,
  g: { readonly nx: number; readonly ny: number; readonly nz: number },
  ey: Vec3Like,
  upY: number
): number {
  if (!grounded || (g.nx === 0 && g.nz === 0 && g.ny === 1)) return 1 / upY;
  const eyDotG = Math.max(0.3, ey.x * g.nx + ey.y * g.ny + ey.z * g.nz);
  return g.ny / eyDotG;
}
