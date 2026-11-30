/**
 * The usage counter's coarse picture of how the game ran (usage-modes.ts USAGE_EXTRAS: renderer, quality, fps, hitches,
 * gpu): which renderer drew, the preset chosen, the frame rate and the hitches over a stretch in wide bands, and the
 * GPU's maker. Only these enumerated values leave the page: never the renderer string, a GPU model, a measured number or
 * anything that tells one machine from another of its kind.
 *
 * The session (drive-session.ts) says what draws (noteUsageRender); the frames come from frame-stats.ts, summed over
 * each stretch of driving.
 */
import type { UsageExtras } from "./usage-modes";

type Extra<K extends keyof UsageExtras> = NonNullable<UsageExtras[K]>;

/**
 * Seconds of drawn driving frames a stretch needs before its frame rate and hitches are reported (the session's first
 * 20 s on track are never counted: frame-stats.ts noteDrivingFrame `warm`)
 */
export const USAGE_MIN_FRAME_S = 20;

/**
 * The frame-rate bands' lower edges, each a little under the rate it is named after: a 30 fps cap measures 29.9, a
 * 60 Hz screen 59.9, a 144 Hz one 143.8, and each belongs in the band that starts at its own rate, not the one below
 */
const FPS_BANDS: readonly [number, Extra<"fps">][] = [
  [137, "144_up"],
  [86, "90_144"],
  [57, "60_90"],
  [43, "45_60"],
  [28, "30_45"],
];

/** The band of `frames` drawn in `ms` of driving; undefined when too little was drawn to say */
export function fpsBucket(frames: number, ms: number): Extra<"fps"> | undefined {
  if (!(ms >= USAGE_MIN_FRAME_S * 1000) || !(frames > 0)) return undefined;
  const fps = (frames * 1000) / ms;
  for (const [edge, band] of FPS_BANDS) if (fps >= edge) return band;
  return "lt30";
}

/** The band of `longFrames` (over 50 ms) in `ms` of driving, per minute; undefined when too little was drawn to say */
export function hitchBucket(longFrames: number, ms: number): Extra<"hitches"> | undefined {
  if (!(ms >= USAGE_MIN_FRAME_S * 1000)) return undefined;
  if (!(longFrames > 0)) return "none";
  const perMinute = longFrames / (ms / 60_000);
  return perMinute < 1 ? "lt1" : perMinute <= 5 ? "1_5" : "5_up";
}

/** The GPU's maker from a renderer string or a WebGPU adapter's vendor; undefined when the browser hides it */
export function gpuClass(name: string | null | undefined): Extra<"gpu"> | undefined {
  const n = (name ?? "").toLowerCase().trim();
  if (!n || /^(webkit webgl|mozilla|generic renderer)$/.test(n)) return undefined;
  if (/swiftshader|llvmpipe|softpipe|lavapipe|software|basic render/.test(n)) return "software";
  if (/apple/.test(n)) return "apple";
  if (/nvidia|geforce|quadro|rtx|gtx/.test(n)) return "nvidia";
  if (/\bamd\b|radeon|\bati\b|advanced micro/.test(n)) return "amd";
  if (/intel/.test(n)) return "intel";
  if (/qualcomm|adreno/.test(n)) return "qualcomm";
  if (/\barm\b|mali|immortalis/.test(n)) return "arm";
  if (/imagination|powervr/.test(n)) return "imagination";
  return "other";
}

/** What draws the session, kept for the stretch's report (a stretch often ends after the session is gone) */
let render: Pick<UsageExtras, "renderer" | "quality" | "gpu"> = {};

/**
 * The session's renderer: `webgpu` when three's WebGPU renderer draws it, else WebGL (a fallback when the player's
 * preset asks for WebGPU), the preset chosen, and the GPU's name, of which only the maker is kept
 */
export function noteUsageRender(r: { webgpu: boolean; quality: Extra<"quality">; wantsWebGPU: boolean; gpuName: string | null }): void {
  const gpu = gpuClass(r.gpuName);
  render = { renderer: r.webgpu ? "webgpu" : r.wantsWebGPU ? "webgl_fallback" : "webgl", quality: r.quality, ...(gpu ? { gpu } : {}) };
}

/** The preset chosen changed mid-session (Settings > Display) */
export function noteUsageQuality(quality: Extra<"quality">): void {
  if (render.renderer) render = { ...render, quality };
}

/** The renderer extras as last noted (none before a session has drawn) */
export function usageRenderNow(): Pick<UsageExtras, "renderer" | "quality" | "gpu"> {
  return {
    ...(render.renderer ? { renderer: render.renderer } : {}),
    ...(render.quality ? { quality: render.quality } : {}),
    ...(render.gpu ? { gpu: render.gpu } : {}),
  };
}

/** The frame extras of a stretch from its drawn driving frames: frames, their ms, and those over 50 ms */
export function usageFramesOf(f: { frames: number; ms: number; long: number }): Pick<UsageExtras, "fps" | "hitches"> {
  const fps = fpsBucket(f.frames, f.ms);
  const hitches = hitchBucket(f.long, f.ms);
  return { ...(fps ? { fps } : {}), ...(hitches ? { hitches } : {}) };
}
