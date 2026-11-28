import { GPU_TIME_TRUSTED_RATIO, percentile } from "./adaptive-quality";
import { GPU_PASSES, type GpuFrameTime, type GpuLayer, type GpuPass } from "./gpu-layer";

/**
 * `?perf=1`, the whole session: a line every 10 s for as long as the game is open, next to the first-30-s report of
 * startup-monitor.ts. Made for the stutters that only come after minutes (a phone heating up): the frame times, how
 * much of each frame was the page's own work, the simulation worker's, the memory, and what the automatic quality
 * did and when. The pause menu copies it or saves it as a file, so a player on a phone (no console) can send it.
 *
 * Per line: the frames drawn per second, the 50th / 95th percentile and the longest interval between drawn frames,
 * the drawn frames over 50 ms, the page's work per frame (50th / 95th percentile: low work with long frames is the
 * GPU or the system, high work is the page itself), the page's simulation and the worker's per second, the JS heap
 * where the browser tells it (Chrome), the drawing size and the step-down level. Where the GPU layer has a timer
 * (gpu-layer.ts: WebGL timer queries on desktop Chrome / Edge, WebGPU timestamp queries), the GPU's own ms per drawn
 * frame (50th / 95th percentile) and its median split into the scene, the shadow maps and the post chain: GPU ms near
 * the frame time is a GPU-bound frame, GPU ms far under it with long frames is the CPU (or the system). A GPU figure
 * well over the frame interval is marked `*`: that timer counts waiting as well as work (overlapping passes on a
 * tile-based GPU, or WebGL over Metal timing submit to finish). Works on both renderers. Kept on
 * `window.__lcPerfReport`.
 */

/** Seconds per line */
export const ROW_S = 10;
/** Lines kept: 3 hours (older ones go, the first few stay) */
const MAX_ROWS = 1080;
const KEEP_FIRST_ROWS = 6;
/** A drawn frame this long is a long frame (ms) */
const LONG_FRAME_MS = 50;

export type PerfPhase = "drive" | "pause" | "menu" | "replay" | "load";

export interface PerfRow {
  /** Seconds since the report started, at the end of the line's window */
  t: number;
  /** What the game was doing for most of it */
  phase: PerfPhase;
  fps: number;
  p50: number;
  p95: number;
  max: number;
  long: number;
  /** The page's work per drawn frame (ms) */
  work50: number;
  work95: number;
  /** The page's own simulation (online races, a wheel, an AI race the worker does not run), ms per second */
  simMsPerS: number;
  /** The worker's simulation: share of its time busy (%), and its longest wake (ms); null without one */
  workerPct: number | null;
  workerMaxMs: number | null;
  heapMb: number | null;
  /** The GPU's ms per drawn frame (null without a GPU timer), and its median per pass */
  gpu50: number | null;
  gpu95: number | null;
  gpuPasses: Partial<Record<GpuPass, number>> | null;
  /** The drawing buffer (px) and the step-down level then */
  size: string;
  level: number;
}

export interface PerfNote {
  t: number;
  text: string;
}

export interface PerfRenderState {
  /** "Medium · render 100% · auto quality on · 60 fps" */
  settings: string;
  level: number;
}

export interface PerfReportData {
  started: string;
  build: string;
  device: string;
  settings: string;
  rows: readonly PerfRow[];
  notes: readonly PerfNote[];
  durationS: number;
  startup: unknown;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** "scene 4.1 shadows 1.2 post 0.8", the passes the timer told apart */
const gpuSplit = (passes: Partial<Record<GpuPass, number>>) =>
  GPU_PASSES.filter((p) => passes[p] !== undefined)
    .map((p) => `${p} ${r1(passes[p]!)}`)
    .join(" ");

/** The GPU's median over the frames' own: its timer measures more than the GPU's work */
const gpuOverFrame = (r: PerfRow) => r.gpu50 !== null && r.p50 > 0 && r.gpu50 > r.p50 * GPU_TIME_TRUSTED_RATIO;

/** The report as plain text: a header, one line per 10 s, the step-down's notes, and the startup report */
export function formatPerfReport(d: PerfReportData): string {
  const lines = [
    `LibreCorsa performance report · ${d.started} · build ${d.build || "local"} · ${clock(d.durationS)} recorded`,
    `device: ${d.device}`,
    `now: ${d.settings}`,
    "",
    "time   state   fps  p50   p95   max   long  work50 work95  sim/s  worker      heap   size        step  gpu50 gpu95  gpu split",
  ];
  for (const r of d.rows) {
    const worker = r.workerPct === null ? "-" : `${r1(r.workerPct)}% ${r1(r.workerMaxMs ?? 0)}ms`;
    lines.push(
      [
        clock(r.t).padEnd(6),
        r.phase.padEnd(7),
        String(Math.round(r.fps)).padStart(3),
        String(r1(r.p50)).padStart(5),
        String(r1(r.p95)).padStart(5),
        String(Math.round(r.max)).padStart(5),
        String(r.long).padStart(5),
        String(r1(r.work50)).padStart(6),
        String(r1(r.work95)).padStart(6),
        String(Math.round(r.simMsPerS)).padStart(6),
        worker.padStart(11),
        (r.heapMb === null ? "-" : `${Math.round(r.heapMb)}MB`).padStart(6),
        r.size.padStart(11),
        String(r.level).padStart(5),
        (r.gpu50 === null ? "-" : `${gpuOverFrame(r) ? "*" : ""}${r1(r.gpu50)}`).padStart(6),
        (r.gpu95 === null ? "-" : String(r1(r.gpu95))).padStart(5),
        r.gpuPasses ? ` ${gpuSplit(r.gpuPasses)}` : "",
      ].join(" ")
    );
  }
  if (d.rows.some(gpuOverFrame)) lines.push("* GPU ms over the frame time: this GPU timer counts waiting too, not only work");
  if (d.notes.length) {
    lines.push("", "events:");
    for (const n of d.notes) lines.push(`${clock(n.t)}  ${n.text}`);
  }
  if (d.startup) lines.push("", "first 30 s on track:", JSON.stringify(d.startup));
  return lines.join("\n");
}

interface Window10 {
  startMs: number;
  intervals: number[];
  work: number[];
  activeMs: number;
  simMs: number;
  phases: Record<PerfPhase, number>;
  workerSpanMs: number;
  workerBusyMs: number;
  workerMaxMs: number;
  gpu: number[];
  gpuPass: Record<GpuPass, number[]>;
}

const freshWindow = (startMs: number): Window10 => ({
  startMs,
  intervals: [],
  work: [],
  activeMs: 0,
  simMs: 0,
  phases: { drive: 0, pause: 0, menu: 0, replay: 0, load: 0 },
  workerSpanMs: 0,
  workerBusyMs: 0,
  workerMaxMs: 0,
  gpu: [],
  gpuPass: { scene: [], shadows: [], post: [] },
});

export class SessionPerfMonitor {
  private readonly startedAt = new Date();
  private t0 = -1;
  private lastFrameMs = -1;
  private lastDrawnMs = -1;
  private win: Window10 = freshWindow(0);
  private readonly rows: PerfRow[] = [];
  private readonly notes: PerfNote[] = [];
  private state: PerfRenderState = { settings: "", level: 0 };
  private hasWorker = false;
  private device = "";

  constructor(private readonly gpuLayer: GpuLayer) {}

  /** Whether the page asked for it (`?perf=1`, also next to `?perf=inspector`) */
  static requested(): boolean {
    return typeof window !== "undefined" && new URLSearchParams(window.location.search).getAll("perf").includes("1");
  }

  /** A drawn frame's GPU time from the GPU layer (it arrives a few frames late; counted in the window it lands in) */
  gpu(frame: GpuFrameTime): void {
    const w = this.win;
    w.gpu.push(frame.totalMs);
    for (const p of GPU_PASSES) {
      const ms = frame.passes[p];
      if (ms !== undefined) w.gpuPass[p].push(ms);
    }
  }

  private nowS(nowMs: number): number {
    return this.t0 < 0 ? 0 : (nowMs - this.t0) / 1000;
  }

  /**
   * Every animation frame, after its work: `drawn` whether it drew the scene, `workMs` the page's time on it, `simMs`
   * the page's own simulation in it
   */
  frame(nowMs: number, drawn: boolean, phase: PerfPhase, workMs: number, simMs: number): void {
    if (this.t0 < 0) {
      this.t0 = nowMs;
      this.win = freshWindow(nowMs);
      this.lastFrameMs = nowMs;
      this.lastDrawnMs = nowMs;
      return;
    }
    const w = this.win;
    const dt = nowMs - this.lastFrameMs;
    this.lastFrameMs = nowMs;
    // A hidden tab or a debugger: not a frame time
    if (dt > 0 && dt < 1000) {
      w.activeMs += dt;
      w.phases[phase] += dt;
    }
    w.simMs += simMs;
    if (drawn) {
      const interval = nowMs - this.lastDrawnMs;
      this.lastDrawnMs = nowMs;
      if (interval > 0 && interval < 1000) w.intervals.push(interval);
      w.work.push(workMs);
    }
    if (nowMs - w.startMs >= ROW_S * 1000) this.closeRow(nowMs);
  }

  /** The worker's timing report (sim-protocol `perf`) */
  worker(spanMs: number, busyMs: number, maxWakeMs: number): void {
    this.hasWorker = true;
    this.win.workerSpanMs += spanMs;
    this.win.workerBusyMs += busyMs;
    this.win.workerMaxMs = Math.max(this.win.workerMaxMs, maxWakeMs);
  }

  /** What the renderer is set to now (the settings line and the step-down level) */
  setRenderState(state: PerfRenderState): void {
    this.state = state;
  }

  /** Something worth a line of its own: a step down, the cap switched */
  note(nowMs: number, text: string): void {
    this.notes.push({ t: this.nowS(nowMs), text });
    if (this.notes.length > 200) this.notes.splice(0, this.notes.length - 200);
  }

  private closeRow(nowMs: number): void {
    const w = this.win;
    const intervals = w.intervals.sort((a, b) => a - b);
    const work = w.work.sort((a, b) => a - b);
    const activeS = Math.max(w.activeMs, 1) / 1000;
    let phase: PerfPhase = "drive";
    for (const p of Object.keys(w.phases) as PerfPhase[]) if (w.phases[p] > w.phases[phase]) phase = p;
    const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    const gpu = w.gpu.sort((a, b) => a - b);
    let gpuPasses: Partial<Record<GpuPass, number>> | null = null;
    for (const p of GPU_PASSES) {
      const v = w.gpuPass[p].sort((a, b) => a - b);
      if (v.length) (gpuPasses ??= {})[p] = percentile(v, 0.5);
    }
    this.rows.push({
      t: this.nowS(nowMs),
      phase,
      fps: intervals.length / activeS,
      p50: percentile(intervals, 0.5),
      p95: percentile(intervals, 0.95),
      max: intervals.length ? intervals[intervals.length - 1] : 0,
      long: intervals.filter((v) => v > LONG_FRAME_MS).length,
      work50: percentile(work, 0.5),
      work95: percentile(work, 0.95),
      simMsPerS: w.simMs / activeS,
      workerPct: this.hasWorker && w.workerSpanMs > 0 ? (100 * w.workerBusyMs) / w.workerSpanMs : null,
      workerMaxMs: this.hasWorker && w.workerSpanMs > 0 ? w.workerMaxMs : null,
      heapMb: memory ? memory.usedJSHeapSize / 1048576 : null,
      gpu50: gpu.length ? percentile(gpu, 0.5) : null,
      gpu95: gpu.length ? percentile(gpu, 0.95) : null,
      gpuPasses,
      size: this.gpuLayer.drawingBufferSize(),
      level: this.state.level,
    });
    if (this.rows.length > MAX_ROWS) this.rows.splice(KEEP_FIRST_ROWS, 1);
    this.win = freshWindow(nowMs);
  }

  private deviceLine(): string {
    if (this.device) return this.device;
    const layer = this.gpuLayer;
    const renderer = layer.backend === "webgl" ? "WebGL" : layer.backend === "webgpu" ? "WebGPU" : "WebGPURenderer on WebGL2";
    const timer = layer.timer ? `GPU timer: ${layer.timer.source}` : "no GPU timer";
    const gpu = `${layer.gpuName ?? "unnamed"} (${renderer}, ${timer})`;
    const nav = navigator as Navigator & { deviceMemory?: number };
    const parts = [
      navigator.userAgent,
      `GPU ${gpu}`,
      `screen ${window.screen.width}x${window.screen.height} @${window.devicePixelRatio}`,
      `${nav.hardwareConcurrency ?? "?"} cores`,
      ...(nav.deviceMemory ? [`${nav.deviceMemory} GB`] : []),
      window.matchMedia("(pointer: coarse)").matches ? "touch" : "mouse",
    ];
    this.device = parts.join(" · ");
    return this.device;
  }

  /** The rows so far (the headless checks read them) */
  get lines(): readonly PerfRow[] {
    return this.rows;
  }

  get events(): readonly PerfNote[] {
    return this.notes;
  }

  /** The report as text, up to now; `build` the page's build id */
  report(build: string): string {
    const started = this.startedAt;
    const pad = (n: number) => String(n).padStart(2, "0");
    return formatPerfReport({
      started: `${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())} ${pad(started.getHours())}:${pad(started.getMinutes())}`,
      build,
      device: this.deviceLine(),
      settings: this.state.settings,
      rows: this.rows,
      notes: this.notes,
      durationS: this.lastFrameMs < 0 ? 0 : this.nowS(this.lastFrameMs),
      startup: (window as unknown as { __lcStartupReport?: unknown }).__lcStartupReport ?? null,
    });
  }
}
