/**
 * A converted car's full force at the wheel (`config.chassis.ffbReferenceNm`, the rack torque the wheel's full force
 * stands for), fitted as the game's own ports' are: on its autopilot lap of RISE Motordrome's short layout, driven as
 * the fleet's FFB audit drives one (scripts/verify/verify-fleet-parity.ts: standard realism, from the grid, no
 * collider), the lap's 98th-percentile rack torque is set at `FFB_P98_TARGET` of full force. Without it a converted car
 * took its base's (most bases have none and take the game's 600 Nm), so a heavy car with downforce clipped the wheel
 * through every fast corner and a light one barely moved it.
 *
 * Run on the game's own fitted cars (10 Dec 2026) it gives their references within 20 Nm: the M1 Procar 430 (its 450),
 * the LC-LMDH 360 (350), the R8 Hypercar 540 (550), the JS P4 400 (400), the Scirocco 280 (300). The reference moves
 * nothing but the wheel's force.
 */
import { existsSync, readFileSync } from "node:fs";
import type { CarSimProfile } from "../../../src/lib/sim/f12026-car/F12026CarSim";

/** Where a RISE lap's 98th-percentile wheel force sits once fitted: the game's own cars' (0.57-0.62) */
export const FFB_P98_TARGET = 0.6;

/** The full force the game gives a car whose profile names none (VehiclePhysics FFB_REFERENCE_NM) */
const GAME_REFERENCE_NM = 600;

export interface FfbFit {
  /** The rack torque the wheel's full force stands for (Nm, to 10) */
  referenceNm: number;
  /** The lap's 98th-percentile rack torque (Nm) */
  p98Nm: number;
  /** That as a share of the full force the car had before (its base's): where its wheel sat */
  before: number;
}

/** The fit on `profile`; null when RISE Motordrome's data isn't here or the lap wasn't finished */
export async function fitFfbReference(profile: CarSimProfile): Promise<FfbFit | null> {
  const { DEFAULT_TRACK_FILE, DEFAULT_TRACK_ID, getActiveTrackData, setActiveTrack } = await import("../../../src/lib/track-data");
  if (!existsSync(DEFAULT_TRACK_FILE)) return null;
  const { F12026CarSim } = await import("../../../src/lib/sim/f12026-car/F12026CarSim");
  const { SIM_REALISM_FLAGS } = await import("../../../src/lib/sim/sim-realism");
  setActiveTrack(DEFAULT_TRACK_ID, JSON.parse(readFileSync(DEFAULT_TRACK_FILE, "utf8")));
  const track = getActiveTrackData(1200);
  const own = profile.config.chassis.ffbReferenceNm ?? GAME_REFERENCE_NM;
  // Far above anything the lap reaches, so no sample clips at full force
  const wide = 8 * own;
  const measured: CarSimProfile = { ...profile, config: { ...profile.config, chassis: { ...profile.config.chassis, ffbReferenceNm: wide } } };
  const sim = new F12026CarSim(track, null, measured);
  (sim as unknown as { setSimRealism?: (f: (typeof SIM_REALISM_FLAGS)["standard"]) => void }).setSimRealism?.(SIM_REALISM_FLAGS.standard);
  sim.resetToStartGrid(true);
  sim.aiAutopilot = true;
  const lap0 = sim.telemetry.lapCount;
  const samples: number[] = [];
  for (let t = 0; t < 240 && sim.telemetry.lapCount < lap0 + 1; t += 1 / 60) {
    sim.step(1 / 60, {});
    if (![sim.vxMs, sim.vyMs, sim.sMeters].every(Number.isFinite)) return null;
    samples.push(Math.abs(sim.telemetry.ffbTorqueNorm ?? 0) * wide);
  }
  if (sim.telemetry.lapCount < lap0 + 1 || !samples.length) return null;
  samples.sort((a, b) => a - b);
  const p98Nm = samples[Math.min(samples.length - 1, Math.floor(0.98 * (samples.length - 1)))];
  if (!(p98Nm > 0)) return null;
  return { referenceNm: Math.min(3000, Math.max(150, Math.round(p98Nm / FFB_P98_TARGET / 10) * 10)), p98Nm, before: p98Nm / own };
}

/** A physics patch with the fitted full force in it */
export function withFfbReference<T extends Record<string, unknown>>(patch: T, referenceNm: number): T {
  const config = (patch.config ?? {}) as Record<string, unknown>;
  const chassis = (config.chassis ?? {}) as Record<string, unknown>;
  return { ...patch, config: { ...config, chassis: { ...chassis, ffbReferenceNm: referenceNm } } };
}

/** The fit, a line for the import's log */
export const ffbWords = (fit: FfbFit): string =>
  `      wheel force: full force at ${fit.referenceNm} Nm of rack torque, its RISE lap's 98th percentile (${fit.p98Nm.toFixed(0)} Nm) at ${FFB_P98_TARGET} of it as on the game's cars (it was at ${fit.before.toFixed(2)} on its base's)`;
