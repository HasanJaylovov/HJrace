/**
 * What a time trial holds while it is driven, for the menus: the tyre, assists, realism and weather always (a lap that
 * changed them could only miss the challenge's board), the chassis and tyre setup on a fixed-setup trial, and the aero
 * package and live tuner on a fixed-setup week as well. The menus grey these out and the game refuses the changes, so
 * a lap never fails a challenge's rules unseen. The livery stays the player's.
 *
 * No React, no scene: scripts/verify/verify-leaderboard.ts checks it.
 */
import type { PlayerSettings } from "@/lib/settings/player-settings";
import type { VehicleModelId } from "@/types/f1";
import type { TimeTrialRules } from "./time-trial";

export interface TimeTrialLock {
  /** The weekly challenge's (else a permanent trial's): which words say why */
  weekly: boolean;
  /** The chassis setup and tyre pressures are the car's own (`TimeTrialRules.fixedSetup`) */
  setup: boolean;
  /** The aero package and the live tuner's dials are the car's own (`TimeTrialRules.fixedAeroTuner`) */
  aeroTuner: boolean;
}

/**
 * What the time trial on now holds; null with none driven (no trial, another car, a race). `weekly`: its event is the
 * weekly challenge
 */
export function timeTrialLockOf(
  rules: TimeTrialRules | null | undefined,
  vehicle: VehicleModelId,
  raceKind: string,
  weekly: boolean
): TimeTrialLock | null {
  if (!rules || rules.vehicle !== vehicle || raceKind !== "practice") return null;
  return { weekly, setup: rules.fixedSetup === true, aeroTuner: rules.fixedAeroTuner === true };
}

/** `next` with a time trial's rules as they were in `prev`: its assists, realism, weather and track grip */
export function holdTimeTrialSettings(prev: PlayerSettings, next: PlayerSettings): PlayerSettings {
  const p = prev.conditions;
  const n = next.conditions;
  const sameConditions =
    n.weather === p.weather && n.weatherNodes === p.weatherNodes && n.surfacePreset === p.surfacePreset && n.surfaceTimeScale === p.surfaceTimeScale;
  if (next.assistPreset === prev.assistPreset && next.realism === prev.realism && sameConditions) return next;
  return {
    ...next,
    assistPreset: prev.assistPreset,
    realism: prev.realism,
    conditions: sameConditions
      ? n
      : { ...n, weather: p.weather, weatherNodes: p.weatherNodes, surfacePreset: p.surfacePreset, surfaceTimeScale: p.surfaceTimeScale },
  };
}
