/**
 * A replay clip's encoder: loaded only when a clip is exported (`import("./clip-export")`), with the two muxers it
 * needs (vendor/, MIT). Each frame the drive draws (drive-session.ts recordClip) is cropped to 16:9 from the middle of
 * the canvas and scaled to the clip's size on a 2D canvas off the page, then encoded (WebCodecs VideoEncoder) and
 * written into an MP4 (H.264, the index at the front so a player can start before the end) or a WebM (VP9 / AV1). The
 * picture only: the game's sound is not in the clip.
 *
 * Timestamps come from the frame's index, never the clock: the clip runs at its exact rate however long each frame
 * took to draw and encode.
 */
import { ArrayBufferTarget as Mp4Target, Muxer as Mp4Muxer } from "./vendor/mp4-muxer.mjs";
import { ArrayBufferTarget as WebmTarget, Muxer as WebmMuxer } from "./vendor/webm-muxer.mjs";
import { clipEncoderConfig, type ClipFormat } from "./clip-codec";

/** Frames waiting in the encoder before the drive holds the next one back */
const MAX_QUEUED_FRAMES = 3;
/** A key frame every this many seconds (a player can seek, a chat app can cut) */
const KEY_FRAME_EVERY_S = 2;

const WEBM_CODEC = { vp9: "V_VP9", av1: "V_AV1", avc: "V_MPEG4/ISO/AVC" } as const;

export class ClipEncoder {
  private readonly encoder: VideoEncoder;
  private readonly mux: { add(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): void; finalize(): ArrayBuffer };
  private readonly canvas: OffscreenCanvas;
  private readonly ctx: OffscreenCanvasRenderingContext2D;
  private failure: Error | null = null;
  private closed = false;

  constructor(readonly format: ClipFormat) {
    const { width, height, fps } = format;
    if (format.container === "mp4") {
      const target = new Mp4Target();
      const muxer = new Mp4Muxer({ target, video: { codec: "avc", width, height, frameRate: fps }, fastStart: "in-memory", firstTimestampBehavior: "offset" });
      this.mux = {
        add: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        finalize: () => (muxer.finalize(), target.buffer),
      };
    } else {
      const target = new WebmTarget();
      const muxer = new WebmMuxer({ target, video: { codec: WEBM_CODEC[format.mux], width, height, frameRate: fps }, firstTimestampBehavior: "offset" });
      this.mux = {
        add: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        finalize: () => (muxer.finalize(), target.buffer),
      };
    }
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        try {
          this.mux.add(chunk, meta);
        } catch (err) {
          this.failure ??= err instanceof Error ? err : new Error(String(err));
        }
      },
      error: (err) => {
        this.failure ??= err instanceof Error ? err : new Error(String(err));
      },
    });
    this.encoder.configure(clipEncoderConfig(format));
    this.canvas = new OffscreenCanvas(width, height);
    const ctx = this.canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("no 2D canvas for the clip");
    this.ctx = ctx;
    this.ctx.imageSmoothingQuality = "high";
  }

  /** Set when the encoder or the muxer failed: the clip can't be finished */
  get error(): Error | null {
    return this.failure;
  }

  /** The encoder is behind: the drive waits a frame */
  busy(): boolean {
    return !this.closed && this.encoder.encodeQueueSize > MAX_QUEUED_FRAMES;
  }

  /** Frame `index` from the drive's canvas, read now (the canvas holds it only until this task ends) */
  frame(source: HTMLCanvasElement, index: number): void {
    if (this.closed) return;
    if (this.failure) throw this.failure;
    const { width, height, fps } = this.format;
    // The middle 16:9 of the canvas, whatever its shape (a phone, an ultrawide, three screens)
    const sw = source.width;
    const sh = source.height;
    const aspect = width / height;
    const cropW = Math.min(sw, sh * aspect);
    const cropH = cropW / aspect;
    this.ctx.drawImage(source, (sw - cropW) / 2, (sh - cropH) / 2, cropW, cropH, 0, 0, width, height);
    const usPerFrame = 1_000_000 / fps;
    const frame = new VideoFrame(this.canvas, { timestamp: Math.round(index * usPerFrame), duration: Math.round(usPerFrame) });
    try {
      this.encoder.encode(frame, { keyFrame: index % Math.round(fps * KEY_FRAME_EVERY_S) === 0 });
    } finally {
      frame.close();
    }
  }

  /** Every frame given: the file */
  async finish(): Promise<Blob> {
    if (this.closed) throw new Error("clip closed");
    await this.encoder.flush();
    if (this.failure) throw this.failure;
    this.closed = true;
    this.encoder.close();
    return new Blob([this.mux.finalize()], { type: this.format.mime });
  }

  /** Stopped: the encoder's work is dropped */
  cancel(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.encoder.close();
    } catch {
      // Closed already (an error closes it)
    }
  }
}

/** The clip's file name: "librecorsa-<circuit>-<yyyy-mm-dd-hhmm>.<ext>" */
export function clipFileName(trackId: string, ext: string, at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`;
  const circuit = trackId.replace(/[^a-z0-9_-]+/gi, "").slice(0, 40) || "replay";
  return `librecorsa-${circuit}-${stamp}.${ext}`;
}
