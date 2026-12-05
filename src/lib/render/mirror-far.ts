/**
 * How far the live mirrors draw: the HUD mirror's camera reaches 300 m behind the car, the wing mirrors' 250 m.
 * Automatic quality's shorter-mirror rung (adaptive-quality.ts `mirrorReach`) pulls both in to MIRROR_NEAR_FAR_M.
 *
 * The rear view draws the scene again, and its draws are the circuit's merged meshes that reach into its view (each
 * spans the lap; probe-reach.ts leaves out those with nothing inside the view, far plane included). Closer in, fewer of
 * them reach the view. What goes is the background beyond it (the far side of the circuit, the hills: sky shows there,
 * as the sky is drawn at the far plane whatever it is); the cars behind, the ones a mirror is for, stay.
 */

/** The live mirrors' far plane on the shorter-mirror rung (m) */
export const MIRROR_NEAR_FAR_M = 120;

let near = false;

/** The shorter-mirror rung on or off (applyGraphics); the mirrors read it at their next render */
export function setMirrorsNear(on: boolean): void {
  near = on;
}

/** The far plane a live mirror's camera draws to (m): its own, or MIRROR_NEAR_FAR_M on the rung */
export function mirrorFarM(ownFarM: number): number {
  return near ? Math.min(ownFarM, MIRROR_NEAR_FAR_M) : ownFarM;
}

/** Sets `camera`'s far plane to the mirrors' reach now (mirrorFarM of `ownFarM`): a projection update only when it changes */
export function applyMirrorFar(camera: { far: number; updateProjectionMatrix(): void }, ownFarM: number): void {
  const far = mirrorFarM(ownFarM);
  if (camera.far === far) return;
  camera.far = far;
  camera.updateProjectionMatrix();
}
