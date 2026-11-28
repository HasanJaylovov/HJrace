import type * as THREE from "three";

/*
 * Alpha-to-coverage for the alpha-tested cut-outs (leaf cards, fences, wire meshes): with MSAA, the GPU turns each
 * pixel's alpha into a share of its samples, so a cut-out's edge resolves to a soft line instead of a stair of whole
 * pixels that crawls as the camera moves. It works only where the target is multisampled, so it follows the scene
 * buffer's samples (High 4x, Medium 2x; off on Low, touch screens and once the step-down turns MSAA off). On a target
 * without samples (the mirrors, the reflection probe) three's shader still does the same as the alpha test.
 * WebGPU: three's node materials honour the flag and enable it only on multisampled pipelines.
 * Shadows: three draws an alpha-to-coverage material's shadow at a 0.5 cut, the scanned circuits' cut-out value.
 */

const cutouts = new Set<THREE.Material>();
let enabled = false;

const forget = (event: { target: THREE.Material }) => {
  cutouts.delete(event.target);
};

/** An alpha-tested, opaque material whose edges should get alpha-to-coverage on MSAA tiers */
export function registerCutout(mat: THREE.Material): void {
  if (!(mat.alphaTest > 0) || mat.transparent || cutouts.has(mat)) return;
  cutouts.add(mat);
  mat.addEventListener("dispose", forget);
  if (mat.alphaToCoverage !== enabled) {
    mat.alphaToCoverage = enabled;
    mat.needsUpdate = true;
  }
}

/** `?a2c=off`: plain alpha test on every tier, for comparing */
const forcedOff = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("a2c") === "off";

/** On while the scene buffer is multisampled; flipping it recompiles the cut-outs once (it is in the program key) */
export function setAlphaToCoverage(wanted: boolean): void {
  const on = wanted && !forcedOff;
  if (on === enabled) return;
  enabled = on;
  for (const mat of cutouts) {
    mat.alphaToCoverage = on;
    mat.needsUpdate = true;
  }
}
