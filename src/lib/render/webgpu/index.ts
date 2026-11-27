/**
 * Everything WebGPU-only (three/webgpu, three/tsl), loaded with one dynamic import when a WebGPU renderer is prepared
 * (webgpu-renderer.ts). Never import this folder statically from code WebGL players load. Each module here registers
 * its node patches (node-patches.ts) or adds what the session builds on WebGPU to the kit below.
 */
export interface WebGPUKit {
  /** Filled in as subsystems are ported (post chain, sky, probe, mirrors, ...) */
  readonly ready: true;
}

export function loadWebGPUKit(): WebGPUKit {
  return { ready: true };
}
