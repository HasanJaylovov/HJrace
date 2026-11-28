import type * as THREE from "three";

/*
 * Alpha-to-coverage for the alpha-tested cut-outs (leaf cards, fences, wire meshes): with MSAA, the GPU turns each
 * pixel's alpha into a share of its samples, so a cut-out's edge resolves to a soft line instead of a stair of whole
 * pixels that crawls as the camera moves. It works only where the target is multisampled, so it follows the scene
 * buffer's samples (High 4x, Medium 2x; off on Low, touch screens and once the step-down turns MSAA off). On a target
 * without samples (the mirrors, the reflection probe) three's shader still does the same as the alpha test.
 * WebGPU: three's node materials honour the flag and enable it only on multisampled pipelines.
 * Shadows: three draws an alpha-to-coverage material's shadow at a 0.5 cut (the scanned circuits' cut-outs use 0.5,
 * Rwanda's foliage 0.45: its crowns' shadows are a touch thinner on the MSAA tiers).
 *
 * Coverage: three's ramp runs from the cut-off up (smoothstep(cut, cut + fwidth(alpha), alpha)), so a texel exactly at
 * the cut-off, which the alpha test kept whole, gets no samples: crowns and fences came out thinner and see-through.
 * The cut-off is lowered while alpha-to-coverage is on so the ramp straddles the old one and covers about as much.
 */

/** The cut-off under alpha-to-coverage, as a share of the material's own (0.5 -> 0.35) */
const A2C_CUTOFF_SCALE = 0.7;

/** Each cut-out and its own alpha-test cut-off */
const cutouts = new Map<THREE.Material, number>();
let enabled = false;

const forget = (event: { target: THREE.Material }) => {
  cutouts.delete(event.target);
};

/** A cut-out as alpha-to-coverage on or off wants it (the cut-off is a uniform: no recompile for it) */
const apply = (mat: THREE.Material, cutoff: number, on: boolean) => {
  mat.alphaTest = on ? cutoff * A2C_CUTOFF_SCALE : cutoff;
  if (mat.alphaToCoverage !== on) {
    mat.alphaToCoverage = on;
    mat.needsUpdate = true;
  }
};

/** An alpha-tested, opaque material whose edges should get alpha-to-coverage on MSAA tiers */
export function registerCutout(mat: THREE.Material): void {
  if (!(mat.alphaTest > 0) || mat.transparent || cutouts.has(mat)) return;
  cutouts.set(mat, mat.alphaTest);
  mat.addEventListener("dispose", forget);
  apply(mat, mat.alphaTest, enabled);
}

/** `?a2c=off`: plain alpha test on every tier, for comparing */
const forcedOff = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("a2c") === "off";

/** On while the scene buffer is multisampled; flipping it recompiles the cut-outs once (it is in the program key) */
export function setAlphaToCoverage(wanted: boolean): void {
  const on = wanted && !forcedOff;
  if (on === enabled) return;
  enabled = on;
  for (const [mat, cutoff] of cutouts) apply(mat, cutoff, on);
}
