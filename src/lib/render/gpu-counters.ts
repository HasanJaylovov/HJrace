/**
 * `?profile`: counts of the GPU programs the page has made, so a switch (a circuit, a car, the weather, a preset) can be
 * measured by what it compiles as well as by its milliseconds. Shader compiles cost far more on some machines than on
 * the one measuring (WebGPU on Windows goes WGSL -> HLSL -> DXC), so the counts carry over where the times don't.
 *
 * WebGPU: render and compute pipelines and shader modules, counted on the device. WebGL: linked programs and compiled
 * shaders, counted on the context. Read as `window.__lcGpuCounts`.
 */
export interface GpuCounts {
  renderPipelines: number;
  computePipelines: number;
  shaderModules: number;
  glPrograms: number;
  glShaders: number;
  /** Devices and WebGL contexts counted (a new renderer per session shows as one more) */
  devices: number;
  contexts: number;
}

function profiling(): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).has("profile");
}

function counts(): GpuCounts | null {
  if (!profiling()) return null;
  const w = window as unknown as { __lcGpuCounts?: GpuCounts };
  return (w.__lcGpuCounts ??= { renderPipelines: 0, computePipelines: 0, shaderModules: 0, glPrograms: 0, glShaders: 0, devices: 0, contexts: 0 });
}

const counted = new WeakSet<object>();

function wrap<T extends object>(target: T, name: string, bump: () => void): void {
  const original = (target as Record<string, unknown>)[name];
  if (typeof original !== "function") return;
  (target as Record<string, unknown>)[name] = function (this: unknown, ...args: unknown[]) {
    bump();
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  };
}

/** Counts what `device` makes from now on (`?profile` only; once per device) */
export function countDevice(device: GPUDevice | undefined | null): void {
  const c = counts();
  if (!c || !device || counted.has(device)) return;
  counted.add(device);
  c.devices++;
  wrap(device, "createRenderPipeline", () => c.renderPipelines++);
  wrap(device, "createRenderPipelineAsync", () => c.renderPipelines++);
  wrap(device, "createComputePipeline", () => c.computePipelines++);
  wrap(device, "createComputePipelineAsync", () => c.computePipelines++);
  wrap(device, "createShaderModule", () => c.shaderModules++);
}

/** Counts the programs `gl` links from now on (`?profile` only; once per context) */
export function countContext(gl: WebGLRenderingContext | WebGL2RenderingContext | undefined | null): void {
  const c = counts();
  if (!c || !gl || counted.has(gl)) return;
  counted.add(gl);
  c.contexts++;
  wrap(gl, "linkProgram", () => c.glPrograms++);
  wrap(gl, "compileShader", () => c.glShaders++);
}
