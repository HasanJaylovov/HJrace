/**
 * The time trial (the weekly challenge driven on its own): the same car for everyone on its one tyre, the lightest fuel
 * load it allows, and the road fully rubbered in and held there. Put on the car when the challenge is driven and again
 * at every flying restart, so no lap starts on a heavier tank, other tyres or a greener road than another's.
 *
 * The fuel and the road are not part of a lap's stored conditions: they are the same for every challenge lap.
 */
import type { AeroSetupPreset, LiveTunerPatch, LiveTunerState, TireCompound, VehicleModelId } from "@/types/f1";
import { challengeCompound, isPermanentChallenge, type TimeTrialEvent } from "@/lib/net/weekly-challenge";
import { CHASSIS_LIMITS, DEFAULT_CHASSIS_SETUP, type ChassisSetup } from "./car-setup";
import type { SimRealismFlags } from "./sim-realism";
import type { SimulatorCar } from "./simulator-car";
import type { TrackEvolutionState } from "./track-evolution";

export interface TimeTrialRules {
  /** The car the challenge is driven in: on any other the conditions are not put on */
  vehicle: VehicleModelId;
  compound: TireCompound;
  /** Active event id (ISO week or permanent id like "middle-gear"), for HUD targets and lap submission */
  eventId?: string;
  /** Lock chassis & tyre setup to factory baseline (with lowest fuel) instead of the player's garage setup */
  fixedSetup?: boolean;
  /**
   * The aero package and the live tuner's dials held at the car's own as well (a weekly challenge from 2026-W50): the
   * whole fixed setup, which its laps say they ran (`LapConditions.fixedSetup`). The in-car drive-mode button stays
   */
  fixedAeroTuner?: boolean;
}

/** The time trial rules for a weekly or permanent challenge */
export function timeTrialRules(
  vehicle: VehicleModelId,
  opts: { eventId?: string; fixedSetup?: boolean; fixedAeroTuner?: boolean } = {}
): TimeTrialRules {
  return {
    vehicle,
    compound: challengeCompound(vehicle),
    ...(opts.eventId ? { eventId: opts.eventId } : {}),
    ...(opts.fixedSetup ? { fixedSetup: true } : {}),
    ...(opts.fixedAeroTuner ? { fixedAeroTuner: true } : {}),
  };
}

/**
 * The rules a time trial event is driven to: a permanent trial's own (Middle Gear: the chassis and tyre setup fixed,
 * the aero package and the tuner the player's), a weekly challenge's from 2026-W50 the whole fixed setup
 */
export function timeTrialRulesFor(event: TimeTrialEvent): TimeTrialRules {
  if (isPermanentChallenge(event)) return timeTrialRules(event.vehicle, { eventId: event.id, fixedSetup: event.fixedSetup });
  const fixed = event.fixedSetup === true;
  return timeTrialRules(event.vehicle, { eventId: event.id, fixedSetup: fixed, fixedAeroTuner: fixed });
}

/** A lap under these rules runs the whole fixed setup (`LapConditions.fixedSetup`) */
export function runsFixedSetup(rules: TimeTrialRules | null | undefined): boolean {
  return rules?.fixedSetup === true && rules.fixedAeroTuner === true;
}

/**
 * What of a live tuner change a time trial lets through: all of it, or with the tuner held (`fixedAeroTuner`) only the
 * in-car drive-mode button's step. Null when nothing is left
 */
export function tunerPatchAllowed(rules: TimeTrialRules | null, patch: LiveTunerPatch): LiveTunerPatch | null {
  if (!rules?.fixedAeroTuner) return patch;
  return patch.driveMode !== undefined ? { driveMode: patch.driveMode } : null;
}

/**
 * The dials a new car came with, to put back when a fixed-setup time trial starts: everything but traction control
 * and ABS, which the assist level sets (assigning the car's assist preset again puts those back)
 */
export function factoryTuner(state: LiveTunerState | null | undefined): LiveTunerPatch | null {
  if (!state) return null;
  return {
    brakeBiasPct: state.brakeBiasPct,
    brakeMigrationPct: state.brakeMigrationPct,
    diffEntry: state.diffEntry,
    diffMid: state.diffMid,
    diffExit: state.diffExit,
    engineMap: state.engineMap,
    ...(state.hasErs ? { ersMode: state.ersMode } : {}),
    ...(state.motorDeployKw != null ? { motorDeployKw: state.motorDeployKw } : {}),
    ...(state.regenKw != null ? { regenKw: state.regenKw } : {}),
    ...(state.driveModes && state.driveModes.length > 1 ? { driveMode: state.driveMode } : {}),
  };
}

/**
 * The whole fixed setup's aero package and electronics on the car (`fixedAeroTuner`): the default package, the assist
 * level's traction control and ABS, and the other dials as the car came (`factoryTuner`, read when it was made)
 */
export function putFixedAeroTuner(car: SimulatorCar, aero: AeroSetupPreset, dials: LiveTunerPatch | null): void {
  car.aeroPreset = aero;
  // Assigned again, the assist level puts its own traction control and ABS dials back
  const assists = car.assistPreset;
  car.assistPreset = assists;
  if (dials) car.setLiveTuner?.(dials);
}

/**
 * The realism a time trial is driven at: the session's, but no fuel burnt. The lightest loads (4–5 kg) last under two
 * laps of a 5 km circuit in the GT3 or the 496R, so the tank stays as filled for the whole run.
 */
export function timeTrialRealism(flags: Readonly<SimRealismFlags>): SimRealismFlags {
  return { ...flags, fuelUse: false };
}

/** A garage setup with the lightest fuel load: the fuel step's floor, which every car clamps to its own minimum */
export function lowestFuelSetup(setup: ChassisSetup): ChassisSetup {
  return { ...setup, fuelDeltaKg: CHASSIS_LIMITS.fuelDeltaKg.min };
}

/**
 * Puts the time trial's tyre and fuel on the car (`setup`: the player's garage setup, kept but for its fuel unless
 * `rules.fixedSetup` locks the car to its factory baseline) and holds the road at full grip. Call before the car is
 * placed: the placement fits a fresh set of the tyre and fills the tank from the setup. `setCompound` puts the tyre
 * on the car and its model.
 */
export function applyTimeTrial(
  car: SimulatorCar,
  rules: TimeTrialRules,
  setup: ChassisSetup,
  road: TrackEvolutionState,
  setCompound: (compound: TireCompound) => void
): void {
  if (car.tireCompound !== rules.compound) setCompound(rules.compound);
  car.applyChassisSetup?.(lowestFuelSetup(rules.fixedSetup ? DEFAULT_CHASSIS_SETUP : setup));
  if (!road.fullGrip) road.holdFullGrip(true);
}
