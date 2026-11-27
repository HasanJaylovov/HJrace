import type * as THREE from "three";

/**
 * The WebGPU side of the GLSL shader patches. A WebGL material is patched with `onBeforeCompile` (GLSL); the same
 * material on WebGPURenderer is converted to a node material by three, which copies every property across, so a patch
 * that sets node properties (`colorNode`, `normalNode`, `positionNode`, `roughnessNode`, ...) on the material reaches
 * the WebGPU version while WebGL ignores them.
 *
 * The TSL code itself lives in `src/lib/render/webgpu/` and is imported only when a WebGPU renderer is prepared
 * (webgpu-renderer.ts), so WebGL players never download it: there nothing is registered and `applyNodePatch` does
 * nothing. Patch sites call `applyNodePatch(name, material, ...)` next to their `onBeforeCompile`.
 *
 * Shared state (quality, wetness, time, colours) stays in the GLSL module as plain `{ value }` objects; the TSL side
 * reads the same objects (TSL `reference("value", type, object)` or a uniform updated `onFrameUpdate`), so the two
 * paths never hold separate copies of a constant.
 */
export type NodePatch = (material: THREE.Material, ...args: unknown[]) => void;

const patches = new Map<string, NodePatch>();

export function registerNodePatch(name: string, patch: NodePatch): void {
  patches.set(name, patch);
}

/** Applies the named WebGPU patch to `material` if one is registered (only after a WebGPU renderer was prepared) */
export function applyNodePatch(name: string, material: THREE.Material, ...args: unknown[]): void {
  const patch = patches.get(name);
  if (!patch) return;
  patch(material, ...args);
  material.needsUpdate = true;
}

/** True once any WebGPU patch is registered: a WebGPU session is running in this page */
export function nodePatchesActive(): boolean {
  return patches.size > 0;
}
