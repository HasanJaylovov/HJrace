/**
 * Laps led in a career round, from the race statuses as they come (useCareerDrive.ts). A lap is led when the player is
 * in front as it ends: at each new lap, and at the flag for the last one. Each lap is counted once, however often the
 * same status or lap is seen, so it can be fed every status the session gives (the HUD's channel, each frame drawn) and
 * the page's own republished ones besides.
 *
 * Pure, and allocates nothing: it runs for every frame of a career round.
 */
import type { RaceResultEntry, RaceStatus } from "@/types/f1";

export interface LapsLedCount {
  lapsLed: number;
  /** The last lap seen begun (0 before the first); past the race's laps once the flag is counted */
  lastLap: number;
}

const isPlayer = (r: RaceResultEntry) => r.isPlayer;

/** Count the lap the status ends, if it ends one not counted yet; `plannedLaps`: the round's laps, while the race gives none */
export function noteLapsLed(count: LapsLedCount, race: Pick<RaceStatus, "phase" | "lap" | "position" | "totalLaps" | "results">, plannedLaps: number): void {
  // At the lights nothing is led yet: a status of the race before a restart, seen after the count was put back, leaves
  // nothing behind
  if (race.phase === "lights") {
    count.lapsLed = 0;
    count.lastLap = 0;
    return;
  }
  if (race.phase === "racing" && race.lap > count.lastLap) {
    if (count.lastLap > 0 && race.position === 1) count.lapsLed++;
    count.lastLap = race.lap;
  }
  const total = race.totalLaps ?? plannedLaps;
  if (race.phase === "finished" && count.lastLap > 0 && count.lastLap <= total && race.results?.some(isPlayer)) {
    if (race.position === 1) count.lapsLed++;
    count.lastLap = total + 1;
  }
}
