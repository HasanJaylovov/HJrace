import * as THREE from "three";

/**
 * Changes to the shape of the sun's static shadow casters that don't move them, for the sun's cached static shadows
 * (static-shadow-cache.ts), which redraw what they cover on the next frame:
 *   - `epoch`: anything anywhere (the circuit's model replacing its stand-in): every cascade is redrawn
 *   - `boxes`: a change inside a world-space box (a scenery tile switching its level of detail): only the cascades
 *     that box is in. The cache empties the list each frame; it holds at most `MAX_BOXES` (then the epoch moves on)
 * No dependencies beyond three, so the scenery code can report changes cheaply.
 */
export const staticShadowEpoch = { value: 0 };

const MAX_BOXES = 32;
const boxes: THREE.Box3[] = [];
let boxCount = 0;
/** Whether anyone reads the boxes (no cache on WebGPU: nothing is kept) */
let listening = false;

export function bumpStaticShadows(): void {
  staticShadowEpoch.value++;
}

/** Shadow casters inside `box` (world space) changed shape */
export function staticShadowsChangedIn(box: THREE.Box3): void {
  if (!listening) return;
  if (boxCount >= MAX_BOXES) {
    staticShadowEpoch.value++;
    return;
  }
  (boxes[boxCount] ??= new THREE.Box3()).copy(box);
  boxCount++;
}

/** Each box changed since the last call, then empties the list (and starts listening) */
export function takeChangedBoxes(visit: (box: THREE.Box3) => void): void {
  listening = true;
  for (let i = 0; i < boxCount; i++) visit(boxes[i]);
  boxCount = 0;
}

export function stopListening(): void {
  listening = false;
  boxCount = 0;
}
