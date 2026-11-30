/**
 * What a replay clip is encoded as (WebCodecs): H.264 in MP4 where the browser encodes it (the format every phone,
 * chat app and editor plays), else VP9, else AV1, both in WebM. Each is asked of `VideoEncoder.isConfigSupported` for
 * the clip's size and rate, so a browser with WebCodecs but no encoder for these (or none at that size) shows no export
 * button. Small and free of the muxers: the replay bar asks it before anything else is loaded (clip-export.ts is).
 */

export type ClipContainer = "mp4" | "webm";
export type ClipMuxCodec = "avc" | "vp9" | "av1";

export interface ClipFormat {
  /** The WebCodecs codec string the encoder was configured with */
  codec: string;
  mux: ClipMuxCodec;
  container: ClipContainer;
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  /** The file's MIME type and extension */
  mime: string;
  ext: string;
}

/** The clip's height: 1080 on a desktop, 720 on a phone or tablet (and never more than the canvas draws) */
export const CLIP_HEIGHT = { desktop: 1080, touch: 720 } as const;
/** Frames a second: 60 on a desktop, 30 on a phone or tablet (half the frames to draw and encode) */
export const CLIP_FPS = { desktop: 60, touch: 30 } as const;

/**
 * The clip's size: 16:9 at `targetHeight`, or at the canvas's own height when that is lower (an upscale adds nothing),
 * even on both sides (the encoders' chroma needs it) and at least 360 high
 */
export function clipSize(canvasHeight: number, targetHeight: number): { width: number; height: number } {
  const height = Math.max(360, Math.min(targetHeight, Math.floor(canvasHeight / 2) * 2));
  const width = Math.round((height * 16) / 9 / 2) * 2;
  return { width, height };
}

/**
 * Bits a second: 0.08 bits a pixel a frame, 10 Mbit/s at 1080p60 (about what a video site asks for it) and 2.2 at
 * 720p30, so a 20 s clip is about 25 MB on a desktop and 6 MB on a phone; at most 16 Mbit/s
 */
export const clipBitrate = (width: number, height: number, fps: number): number => Math.min(16_000_000, Math.round(width * height * fps * 0.08));

/** H.264 levels as [level_idc, max macroblocks a frame, max macroblocks a second] */
const AVC_LEVELS: readonly [number, number, number][] = [
  [0x1f, 3600, 108_000],
  [0x20, 5120, 216_000],
  [0x28, 8192, 245_760],
  [0x2a, 8704, 522_240],
  [0x32, 22_080, 589_824],
  [0x33, 36_864, 983_040],
  [0x34, 36_864, 2_073_600],
];

/** The lowest H.264 level that holds `width` x `height` at `fps`, as two hex digits ("2A" for 1080p60) */
export function avcLevel(width: number, height: number, fps: number): string {
  const frameMbs = Math.ceil(width / 16) * Math.ceil(height / 16);
  const level = AVC_LEVELS.find(([, fs, mbps]) => frameMbs <= fs && frameMbs * fps <= mbps)?.[0] ?? 0x34;
  return level.toString(16).toUpperCase().padStart(2, "0");
}

/** The codec strings to try, best first: H.264 High, Main, Constrained Baseline at the level needed; VP9; AV1 */
export function clipCodecCandidates(width: number, height: number, fps: number): { codec: string; mux: ClipMuxCodec }[] {
  const lvl = avcLevel(width, height, fps);
  return [
    { codec: `avc1.6400${lvl}`, mux: "avc" },
    { codec: `avc1.4D40${lvl}`, mux: "avc" },
    { codec: `avc1.42E0${lvl}`, mux: "avc" },
    { codec: "vp09.00.41.08", mux: "vp9" },
    { codec: "vp09.00.40.08", mux: "vp9" },
    { codec: "av01.0.09M.08", mux: "av1" },
    { codec: "av01.0.08M.08", mux: "av1" },
  ];
}

/** The encoder's settings for a candidate */
export function clipEncoderConfig(f: Pick<ClipFormat, "codec" | "mux" | "width" | "height" | "fps" | "bitrate">): VideoEncoderConfig {
  return {
    codec: f.codec,
    width: f.width,
    height: f.height,
    framerate: f.fps,
    bitrate: f.bitrate,
    latencyMode: "quality",
    ...(f.mux === "avc" ? { avc: { format: "avc" as const } } : {}),
  };
}

/** The browser has what a clip needs: WebCodecs' encoder and frames, and a 2D canvas off the page to scale into */
export function clipExportAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.VideoEncoder === "function" && typeof window.VideoFrame === "function" && typeof window.OffscreenCanvas === "function";
}

/** The first format the browser encodes at this size and rate, or null (no export then) */
export async function chooseClipFormat(width: number, height: number, fps: number): Promise<ClipFormat | null> {
  if (!clipExportAvailable()) return null;
  const bitrate = clipBitrate(width, height, fps);
  for (const { codec, mux } of clipCodecCandidates(width, height, fps)) {
    try {
      const { supported } = await VideoEncoder.isConfigSupported(clipEncoderConfig({ codec, mux, width, height, fps, bitrate }));
      if (!supported) continue;
      const container: ClipContainer = mux === "avc" ? "mp4" : "webm";
      return { codec, mux, container, width, height, fps, bitrate, mime: container === "mp4" ? "video/mp4" : "video/webm", ext: container };
    } catch {
      // A codec string this browser can't parse: the next one
    }
  }
  return null;
}
