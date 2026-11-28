import * as THREE from "three";
import type { RacingLineMask } from "./asphalt-sheen";

/**
 * Ultra's puddle wakes (RenderPlan `wakes`): where a car's wheel runs through standing water, rings spread on the
 * puddle behind it (the WebGPU asphalt reads the slots below) and the tyre throws a sheet of water out to the side
 * (tyre-spray.ts, through `puddleAt`). Visual only: the puddles are the road's look (the racing-line mask's relief and
 * the weather's water level, as the shader draws them), never the tyres' grip.
 */

/**
 * Wake points the road shader reads (a ring buffer, the oldest overwritten). Only the rear wheels of the cars near the
 * player lay them (tyre-spray.ts), one every WAKE_SPACING_M: a car at 50 m/s lays 40 a second, so a lone car's rings
 * live their whole WAKE_LIFE_S; with more cars about, the oldest go first
 */
export const WAKE_SLOTS = 40;
/** A wake's rings live this long (s) */
export const WAKE_LIFE_S = 1.0;
/** A wheel leaves a new wake point every this many metres it runs through a puddle */
const WAKE_SPACING_M = 2.5;

/** Shared with the WebGPU asphalt: each slot is world X, Z, the time it was laid (uWakeTime's clock) and its strength */
export const wakeUniforms = {
  uWakes: { value: Array.from({ length: WAKE_SLOTS }, () => new THREE.Vector4(0, 0, -100, 0)) },
  uWakeTime: { value: 0 },
  uWakeOn: { value: 0 },
};

/** The water level the asphalt draws (asphalt-sheen.ts waterUniforms), read through a getter so no copy drifts */
export type WaterLevelSource = () => number;

export class PuddleWakes {
  private relief: Uint8Array | null = null;
  private size = 0;
  private next = 0;
  private readonly last = new Map<string, { x: number; z: number }>();
  enabled = false;

  constructor(
    private readonly mask: RacingLineMask,
    private readonly level: WaterLevelSource
  ) {}

  /**
   * How deep in a puddle the road at world (x, z) stands, 0..1, as the asphalt draws its shoreline (without the shader's
   * fine noise): 0 with the extra off or no standing water
   */
  puddleAt(x: number, z: number): number {
    if (!this.enabled) return 0;
    const level = this.level();
    if (!(level > 0)) return 0;
    const relief = this.reliefAt(x, z);
    const shore = 1.05 - 0.45 * level;
    return THREE.MathUtils.smoothstep(relief, shore - 0.12, shore + 0.05);
  }

  /** A wheel (`id`) at (x, z) through `depth` (puddleAt) at `speedMs`: lays a wake point once it has moved far enough */
  wake(id: string, x: number, z: number, depth: number, speedMs: number): void {
    if (!this.enabled || depth <= 0.05 || speedMs < 3) {
      this.last.delete(id);
      return;
    }
    const prev = this.last.get(id);
    if (prev && Math.hypot(x - prev.x, z - prev.z) < WAKE_SPACING_M) return;
    if (prev) {
      prev.x = x;
      prev.z = z;
    } else this.last.set(id, { x, z });
    const slot = wakeUniforms.uWakes.value[this.next];
    slot.set(x, z, wakeUniforms.uWakeTime.value, Math.min(1, depth * (0.4 + speedMs / 40)));
    this.next = (this.next + 1) % WAKE_SLOTS;
  }

  /** Reads the mask's relief back now (switching the wakes on), not at the first puddle a wheel finds */
  prime(): void {
    this.reliefAt(0, 0);
  }

  /** Runs the wakes' clock (call every frame with the frame time) */
  advance(dt: number): void {
    wakeUniforms.uWakeOn.value = this.enabled ? 1 : 0;
    if (!(dt > 0)) return;
    wakeUniforms.uWakeTime.value += Math.min(0.1, dt);
    // Wrapped only when every wake is long gone, so no ring jumps
    if (wakeUniforms.uWakeTime.value > 3600) {
      wakeUniforms.uWakeTime.value = 0;
      for (const w of wakeUniforms.uWakes.value) w.z = -100;
    }
  }

  dispose(): void {
    this.enabled = false;
    wakeUniforms.uWakeOn.value = 0;
    for (const w of wakeUniforms.uWakes.value) w.set(0, 0, -100, 0);
    this.last.clear();
    this.relief = null;
  }

  /** The mask's puddle relief at world (x, z), 0..1 (its green channel, read back once) */
  private reliefAt(x: number, z: number): number {
    if (!this.relief) {
      const canvas = this.mask.canvas;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return 0;
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const green = new Uint8Array(canvas.width * canvas.height);
      for (let i = 0; i < green.length; i++) green[i] = data[i * 4 + 1];
      this.relief = green;
      this.size = canvas.width;
    }
    const u = Math.floor(((x - this.mask.worldMin.x) / this.mask.worldSize.x) * this.size);
    const v = Math.floor(((z - this.mask.worldMin.y) / this.mask.worldSize.y) * this.size);
    if (u < 0 || v < 0 || u >= this.size || v >= this.size) return 0;
    return this.relief[v * this.size + u] / 255;
  }
}
