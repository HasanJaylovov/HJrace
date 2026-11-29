import type * as THREE from "three";
import type { GpuFrameTime, GpuLayer } from "./gpu-layer";
import { addTotals, diffTotals, emptyTotals, perFrameRow, type PassMeter, type PassTotals } from "./pass-meter";

/**
 * `?perf=1`: a second-by-second report of the first 30 s on track, for stalls that only show on some browsers (the
 * Sketchfab circuits stutter for 10-15 s on Firefox / Windows but not on Chrome). Per second: frames, the worst frame,
 * frames over 50 ms, where the time went (simulation, reflection probe, render, the TV cameras' raycasts) and what the
 * GPU side gained: new shader programs, textures and geometries. A late program or texture next to a long frame is
 * something the loading screen's warm-up missed; long raycasts next to one are the camera placement still running.
 * With a GPU timer (gpu-layer.ts), the GPU's own ms per drawn frame too (mean and worst). Both renderers (on WebGPU
 * "programs" are three's render pipelines). Printed with console.table at the end and kept on
 * `window.__lcStartupReport`.
 *
 * With the pass meter (pass-meter.ts) each row also says what the frames drew: renders, draw calls and triangles per
 * frame, the CPU ms per second of each pass (view, shadows, the probe's renders, mirrors, post) and each pass's draws per
 * frame, and on WebGPU the queue's submits and uploads per frame.
 */

/** "idle": the TV cameras' sight-line raycasts on the scan, which run in idle time after the track loads */
type Section = "sim" | "probe" | "render" | "idle";

interface Bucket {
  frames: number;
  maxFrameMs: number;
  over50: number;
  simMs: number;
  probeMs: number;
  renderMs: number;
  maxRenderMs: number;
  idleMs: number;
  maxIdleMs: number;
  programs: number;
  textures: number;
  geometries: number;
  gpuMs: number;
  gpuFrames: number;
  maxGpuMs: number;
  pass: PassTotals;
}

const DURATION_S = 30;

export class StartupMonitor {
  private t0 = -1;
  private last = 0;
  private readonly buckets: Bucket[] = [];
  /** When the open section began (begin()); null with none open, so an end() without its begin() adds nothing */
  private sectionStart: number | null = null;
  private prev = { programs: 0, textures: 0, geometries: 0 };
  private done = false;
  private readonly passPrev: PassTotals = emptyTotals();
  private readonly passNow: PassTotals = emptyTotals();
  private readonly passDiff: PassTotals = emptyTotals();

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly gpuLayer: GpuLayer,
    private readonly meter: PassMeter | null = null
  ) {}

  /** Whether the page asked for the report (`?perf=1`, also next to `?perf=inspector`) */
  static requested(): boolean {
    return typeof window !== "undefined" && new URLSearchParams(window.location.search).getAll("perf").includes("1");
  }

  /** A drawn frame's GPU time, counted in the second it arrives (a few frames after it was drawn) */
  gpu(frame: GpuFrameTime, nowMs: number): void {
    const b = this.bucket(nowMs);
    if (!b) return;
    b.gpuMs += frame.totalMs;
    b.gpuFrames++;
    b.maxGpuMs = Math.max(b.maxGpuMs, frame.totalMs);
  }

  private bucket(nowMs: number): Bucket | null {
    if (this.done || this.t0 < 0) return null;
    const s = Math.floor((nowMs - this.t0) / 1000);
    if (s >= DURATION_S) {
      this.finish();
      return null;
    }
    while (this.buckets.length <= s) {
      this.buckets.push({ frames: 0, maxFrameMs: 0, over50: 0, simMs: 0, probeMs: 0, renderMs: 0, maxRenderMs: 0, idleMs: 0, maxIdleMs: 0, programs: 0, textures: 0, geometries: 0, gpuMs: 0, gpuFrames: 0, maxGpuMs: 0, pass: emptyTotals() });
    }
    return this.buckets[s];
  }

  /** Start of a frame while driving (the report starts on the first one) */
  frame(nowMs: number): void {
    if (this.done) return;
    if (this.t0 < 0) {
      this.t0 = nowMs;
      this.last = nowMs;
      this.prev = this.counts();
      this.meter?.snapshot(this.passPrev);
      return;
    }
    const b = this.bucket(nowMs);
    if (!b) return;
    const dt = nowMs - this.last;
    this.last = nowMs;
    b.frames++;
    b.maxFrameMs = Math.max(b.maxFrameMs, dt);
    if (dt > 50) b.over50++;
    const c = this.counts();
    b.programs += c.programs - this.prev.programs;
    b.textures += c.textures - this.prev.textures;
    b.geometries += c.geometries - this.prev.geometries;
    this.prev = c;
    // What the frames since the last drew (the previous frame's renders), into this second
    if (this.meter) {
      this.meter.snapshot(this.passNow);
      addTotals(b.pass, diffTotals(this.passNow, this.passPrev, this.passDiff));
      this.meter.snapshot(this.passPrev);
    }
  }

  begin(): void {
    if (this.t0 >= 0 && !this.done) this.sectionStart = performance.now();
  }

  end(section: Section): void {
    const start = this.sectionStart;
    this.sectionStart = null;
    if (start === null || this.t0 < 0 || this.done) return;
    const now = performance.now();
    const b = this.bucket(now);
    if (!b) return;
    const ms = now - start;
    if (section === "sim") b.simMs += ms;
    else if (section === "probe") b.probeMs += ms;
    else if (section === "idle") {
      b.idleMs += ms;
      b.maxIdleMs = Math.max(b.maxIdleMs, ms);
    } else {
      b.renderMs += ms;
      b.maxRenderMs = Math.max(b.maxRenderMs, ms);
    }
  }

  private counts() {
    const info = this.renderer.info as THREE.WebGLInfo & { memory: { programs?: number } };
    return { programs: info.programs?.length ?? info.memory.programs ?? 0, textures: info.memory.textures, geometries: info.memory.geometries };
  }

  private finish(): void {
    this.done = true;
    const round = (v: number) => Math.round(v);
    const rows = this.buckets.map((b, s) => ({
      second: s,
      fps: b.frames,
      worstFrameMs: round(b.maxFrameMs),
      over50ms: b.over50,
      simMs: round(b.simMs),
      probeMs: round(b.probeMs),
      renderMs: round(b.renderMs),
      worstRenderMs: round(b.maxRenderMs),
      tvRaycastMs: round(b.idleMs),
      worstTvRaycastMs: round(b.maxIdleMs),
      newPrograms: b.programs,
      newTextures: b.textures,
      newGeometries: b.geometries,
      gpuMs: b.gpuFrames ? Math.round((10 * b.gpuMs) / b.gpuFrames) / 10 : null,
      worstGpuMs: b.gpuFrames ? Math.round(10 * b.maxGpuMs) / 10 : null,
      ...(this.meter ? perFrameRow(b.pass, b.frames, 1, this.meter.webgpu) : {}),
    }));
    const layer = this.gpuLayer;
    const gl = layer.backend === "webgl" ? this.renderer.getContext() : null;
    const report = {
      userAgent: navigator.userAgent,
      gpu: layer.gpuName ?? "unnamed",
      renderer: layer.backend,
      gpuTimer: layer.timer?.source ?? null,
      // WebGPU compiles its pipelines asynchronously by design
      parallelShaderCompile: gl ? !!gl.getExtension("KHR_parallel_shader_compile") : true,
      rows,
    };
    (window as unknown as { __lcStartupReport: unknown }).__lcStartupReport = report;
    console.info(
      `[perf] first ${DURATION_S} s on track · ${report.gpu} · ${report.renderer} · GPU timer: ${report.gpuTimer ?? "none"} · parallel shader compile: ${report.parallelShaderCompile}`
    );
    console.table(rows);
    console.info("[perf] copy this:", JSON.stringify(report));
  }
}

