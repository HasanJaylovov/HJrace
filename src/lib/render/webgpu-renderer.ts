import type * as THREE from "three";
import { rendererName } from "./gpu-health";
import { installMrtGuard, watchEmptyOutputs } from "./mrt-guard";
import { countContext, countDevice } from "./gpu-counters";

/**
 * The renderer a session asked for in the address:
 * - `webgl` (default): today's WebGLRenderer, created synchronously in the session as before.
 * - `webgpu` (`?renderer=webgpu`): three's WebGPURenderer on a WebGPU device.
 * - `webgpu-gl` (`?renderer=webgpu-gl`): the same WebGPURenderer forced onto its WebGL2 backend, a measuring aid for
 *   whether one node-material code path could serve the WebGL players later.
 *
 * The WebGPU build of three is imported only for the last two, so WebGL players download nothing extra.
 */
export type RendererRequest = "webgl" | "webgpu" | "webgpu-gl";

export function requestedRenderer(search: string = typeof window !== "undefined" ? window.location.search : ""): RendererRequest {
  return rendererOverride(search) ?? "webgl";
}

/** The renderer the address names (`?renderer=webgl|webgpu|webgpu-gl`, a testing override over the preset), or null */
export function rendererOverride(search: string = typeof window !== "undefined" ? window.location.search : ""): RendererRequest | null {
  const value = new URLSearchParams(search).get("renderer");
  return value === "webgpu" || value === "webgpu-gl" || value === "webgl" ? value : null;
}

/**
 * The renderer a session starts on: the address's override when it names one; else WebGPU for the Ultra preset on a
 * desktop (phones and tablets never run Ultra) whose WebGPU hasn't failed recently (gpu-health.ts); else WebGL.
 */
export function rendererFor(
  quality: string,
  ctx: { override: RendererRequest | null; touch: boolean; webgpuFailedRecently: boolean }
): RendererRequest {
  if (ctx.override) return ctx.override;
  return quality === "ultra" && !ctx.touch && !ctx.webgpuFailedRecently ? "webgpu" : "webgl";
}

/**
 * The stripped-down "bare" scene: no post-processing chain, no physical sky or environment bake, no reflection probe,
 * no mirrors and no GPU pacing through WebGL fences. A prepared WebGPU renderer always runs bare until the ports land
 * (the WebGL-only pieces would fail there); `?bare` asks for it on WebGL too, so the two renderers can be measured on
 * the same scene. A WebGPU request that falls back to WebGL gets the full scene. Sun shadows stay on.
 */
export function bareRequested(search: string = typeof window !== "undefined" ? window.location.search : ""): boolean {
  return new URLSearchParams(search).has("bare");
}

/** True for three's WebGPURenderer, on either of its backends (no import of the WebGPU build needed to ask) */
export function isWebGPURenderer(renderer: unknown): boolean {
  return Boolean(renderer && (renderer as { isWebGPURenderer?: boolean }).isWebGPURenderer);
}

/** The device features the later ports care about, as the device reports them */
const WATCHED_FEATURES = ["timestamp-query", "float32-filterable", "shader-f16", "texture-compression-bc", "texture-compression-astc"] as const;

export interface PreparedRenderer {
  /**
   * A WebGPURenderer, typed as the WebGLRenderer the session's helpers take. A prepared renderer always runs the bare
   * scene, so the session never hands it to a WebGL-only helper (the context, fences, the composer, the probe).
   */
  renderer: THREE.WebGLRenderer;
  backend: Exclude<RendererRequest, "webgl">;
  gpuName: string | null;
  /** Of WATCHED_FEATURES, those the device has (empty on the WebGL2 backend) */
  features: string[];
  /** Called once if the device goes (driver reset, GPU unplugged): the session treats it as a lost context */
  onDeviceLost(listener: (message: string) => void): void;
  /** Resolves when the GPU has finished the work handed to it so far */
  queueDone(): Promise<void>;
  /** The WebGPU-only builders (src/lib/render/webgpu/), loaded with the renderer */
  kit: import("./webgpu").WebGPUKit;
}

const INIT_TIMEOUT_MS = 5000;

/**
 * Whether the canvas should carry HDR (Ultra on WebGPU). Opt-in for now with `?ultra-hdr=on`, on a screen that reports
 * a high dynamic range (`?ultra-hdr=force` skips that check, for testing on an SDR screen): the look has not been seen
 * on a real HDR screen yet. The canvas format is fixed when the renderer is made, so moving the window to another
 * screen keeps what it started with.
 */
export function wantsHdrOutput(): boolean {
  if (typeof window === "undefined") return false;
  const flag = new URLSearchParams(window.location.search).get("ultra-hdr");
  if (flag === "force") return true;
  return flag === "on" && typeof window.matchMedia === "function" && window.matchMedia("(dynamic-range: high)").matches;
}

interface BackendLike {
  isWebGPUBackend?: boolean;
  isWebGLBackend?: boolean;
  device?: GPUDevice & { adapterInfo?: GPUAdapterInfo };
  gl?: WebGL2RenderingContext;
}

/**
 * Creates and initialises a WebGPURenderer for `?renderer=webgpu` / `webgpu-gl`. Resolves null when it can't (no
 * WebGPU in this browser, init failed or took over 5 s, or three quietly fell back to its WebGL2 backend when WebGPU was
 * asked for); the caller then makes the usual WebGLRenderer. Never throws.
 */
export async function prepareWebGPURenderer(
  request: Exclude<RendererRequest, "webgl">,
  options: { reversedDepthBuffer: boolean; timeoutMs?: number; hdr?: boolean }
): Promise<PreparedRenderer | null> {
  if (request === "webgpu" && (typeof navigator === "undefined" || !("gpu" in navigator) || !navigator.gpu)) {
    console.warn("[gpu] WebGPU asked for, but this browser has none: WebGL instead");
    return null;
  }
  let made: { dispose(): void } | null = null;
  try {
    const [webgpu, { SunLight }, { loadWebGPUKit }] = await Promise.all([
      import("three/webgpu"),
      import("three/examples/jsm/lights/SunLight.js"),
      // The WebGPU-only modules (node patches, post chain, sky, ...): registered before the session builds anything
      import("./webgpu"),
    ]);
    // The sun's cascaded shadows: SunLight carries its own node for the WebGPU renderer (three's, vendored to draw
    // as many cascades as the shadow has active: webgpu/sun-shadow-node.ts)
    const kit = loadWebGPUKit();
    SunLight.registerNode(kit.sunLightNode as unknown as Parameters<typeof SunLight.registerNode>[0]);
    const renderer = new webgpu.WebGPURenderer({
      // As on WebGL: the canvas is opaque and the scene draws its own background
      alpha: false,
      antialias: false,
      stencil: false,
      powerPreference: "high-performance",
      reversedDepthBuffer: options.reversedDepthBuffer,
      forceWebGL: request === "webgpu-gl",
      // GPU timing (gpu-layer.ts): three keeps it only where the device has timestamp queries, and the session's GPU
      // layer switches it off again when nothing reads the times
      trackTimestamp: true,
      // HDR screens: a half-float canvas in extended range, so the post chain's highlights can go past SDR white
      // (webgpu/post.ts); the SDR canvas is untouched otherwise
      ...(options.hdr && request === "webgpu" ? { outputType: webgpu.HalfFloatType } : {}),
    });
    if (options.hdr && request === "webgpu") console.info("[gpu] HDR canvas (extended range)");
    made = renderer;
    const timeoutMs = options.timeoutMs ?? INIT_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        renderer.init(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`init took over ${timeoutMs} ms`)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    const backend = renderer.backend as unknown as BackendLike;
    if (request === "webgpu" && !backend.isWebGPUBackend) throw new Error("three fell back to its WebGL2 backend");
    if (request === "webgpu-gl" && !backend.isWebGLBackend) throw new Error("no WebGL2 backend");

    const device = backend.device;
    // `?profile`: the pipelines and shader modules it makes from here on
    countDevice(device);
    countContext(backend.gl);
    const info = device?.adapterInfo;
    const gpuName = device
      ? [info?.description, info?.vendor && `${info.vendor} ${info.architecture ?? ""}`.trim()].find((s) => s) || null
      : rendererName(backend.gl ?? null);
    const features = device ? WATCHED_FEATURES.filter((f) => device.features.has(f)) : [];

    let lostListener: ((message: string) => void) | null = null;
    let lostMessage: string | null = null;
    // three's own handler first: it logs the loss and stops the renderer submitting to the dead device
    const threeOnDeviceLost = renderer.onDeviceLost.bind(renderer);
    renderer.onDeviceLost = (lost: { message?: string | null; reason?: string | null }) => {
      threeOnDeviceLost(lost as Parameters<typeof threeOnDeviceLost>[0]);
      lostMessage = lost?.message || lost?.reason || "device lost";
      console.warn(`[gpu] WebGPU device lost: ${lostMessage}`);
      lostListener?.(lostMessage);
    };

    // Pipelines outlive their last user: a switch back to a sky, a car or a post chain seen before builds nothing
    // (`?pipelines=release` lets them go at once, as three does, to measure the difference)
    if (new URLSearchParams(window.location.search).get("pipelines") !== "release") kit.retainPipelines(renderer);
    // A draw into a target without the bound MRT's outputs would build an empty output struct (mrt-guard.ts)
    installMrtGuard(renderer);
    watchEmptyOutputs(renderer);
    console.info(`[gpu] ${request === "webgpu" ? "WebGPU" : "WebGPURenderer on WebGL2"}: ${gpuName ?? "unnamed GPU"}${features.length ? ` (${features.join(", ")})` : ""}`);
    return {
      renderer: renderer as unknown as THREE.WebGLRenderer,
      backend: request,
      gpuName,
      features,
      onDeviceLost(listener) {
        lostListener = listener;
        if (lostMessage !== null) listener(lostMessage);
      },
      kit,
      queueDone: () => (device ? device.queue.onSubmittedWorkDone() : new Promise((resolve) => setTimeout(resolve, 16))),
    };
  } catch (reason) {
    console.warn(`[gpu] ${request} renderer unavailable, WebGL instead:`, reason);
    try {
      made?.dispose();
    } catch {
      // a half-made renderer may refuse to go; nothing else holds it
    }
    return null;
  }
}
