/**
 * Laps led in a career round (career/laps-led.ts, fed by useCareerDrive.ts from the session's per-frame telemetry and
 * from the page's republished race status).
 *
 * A made-up race of 12 laps at 30 statuses a second (the HUD's commit rate), the player in front at the end of laps
 * 4 to 9 and at the flag:
 *   - every status at the HUD's rate: the laps led as raced (7);
 *   - only the statuses the page republishes (its root snapshot: a change of phase or classification, a pause), what the
 *     career saw before it listened to the per-frame channel: fewer, the check that the per-frame listener is needed;
 *   - both streams together, a status repeated, one status object reused and changed in place frame after frame (the
 *     HUD's commits reuse their buffers): still each lap once;
 *   - a restart (the count put back to nothing) and the lights after it, also with statuses of the race before it seen
 *     after the count was put back: nothing from the race before.
 *
 *   npx tsx scripts/verify/verify-career-laps-led.ts
 */
import { noteLapsLed, type LapsLedCount } from "../../src/lib/career/laps-led";
import type { RaceResultEntry, RaceStatus } from "../../src/types/f1";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok " : "FAIL "} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
};

const LAPS = 12;
const HZ = 30;
const LAP_S = 80;
/** Laps (1-based) the player is in front at the end of */
const LED = new Set([4, 5, 6, 7, 8, 9, 12]);
const PAUSES_AT_S = [130, 515];

type Status = Pick<RaceStatus, "phase" | "lap" | "position" | "totalLaps" | "results" | "resultsFinal">;

const results = (): RaceResultEntry[] =>
  [{ driverCode: "ZZZ", isPlayer: true, position: 1 }, { driverCode: "AAA", isPlayer: false, position: 2 }] as unknown as RaceResultEntry[];

/**
 * The race as the session gives it, a status per frame: `lap` is the lap the player is on (1 from the lights), the
 * place as it stands (in front through the last seconds of each led lap, second otherwise), the flag at the end
 */
function* hudStream(): Generator<Status & { snapshot: boolean }> {
  const frames = LAPS * LAP_S * HZ;
  let key = "";
  for (let i = -3 * HZ; i <= frames + 2 * HZ; i++) {
    const t = i / HZ;
    let s: Status;
    if (i < 0) s = { phase: "lights", lap: 0, position: 6, totalLaps: LAPS };
    else if (i < frames) {
      const lap = Math.floor(t / LAP_S) + 1;
      const into = t - (lap - 1) * LAP_S;
      // In front from 60 s into a led lap until a few seconds into the next (in front as it ends); second otherwise
      const front = (LED.has(lap) && into >= 60) || (LED.has(lap - 1) && into < 5);
      s = { phase: "racing", lap, position: front ? 1 : 2, totalLaps: LAPS };
    } else {
      const final = i > frames + HZ;
      s = { phase: "finished", lap: LAPS, position: LED.has(LAPS) ? 1 : 2, totalLaps: LAPS, results: results(), resultsFinal: final };
    }
    // The root snapshot republishes on a change of phase or classification (drive-session.ts telemetryStructKeyOf),
    // and on a pause
    const k = `${s.phase}|${s.results ? `${s.resultsFinal ? 1 : 0}:${s.position}` : ""}`;
    const paused = PAUSES_AT_S.some((p) => Math.abs(t - p) < 0.5 / HZ);
    yield { ...s, snapshot: k !== key || paused };
    key = k;
  }
}

const fresh = (): LapsLedCount => ({ lapsLed: 0, lastLap: 0 });
const statuses = [...hudStream()];

{
  const c = fresh();
  for (const s of statuses) noteLapsLed(c, s, LAPS);
  check(`every status at the HUD's rate: ${LED.size} laps led`, c.lapsLed === LED.size, String(c.lapsLed));
}
{
  const c = fresh();
  const seen = statuses.filter((s) => s.snapshot);
  for (const s of seen) noteLapsLed(c, s, LAPS);
  check(
    `only the page's republished statuses (${seen.length} of ${statuses.length}): ${c.lapsLed} of ${LED.size} laps led, why the per-frame channel is read`,
    c.lapsLed < LED.size,
    `${c.lapsLed} laps led`
  );
}
{
  const c = fresh();
  for (const s of statuses) {
    noteLapsLed(c, s, LAPS);
    if (s.snapshot) noteLapsLed(c, s, LAPS);
    noteLapsLed(c, s, LAPS);
  }
  check("both streams, statuses repeated: each lap once", c.lapsLed === LED.size, String(c.lapsLed));
}
{
  const c = fresh();
  const one: Status = { phase: "lights", lap: 0, position: 6 };
  for (const s of statuses) {
    Object.assign(one, s);
    if (!s.results) delete one.results;
    noteLapsLed(c, one, LAPS);
  }
  check("one status object changed in place frame after frame: the same count", c.lapsLed === LED.size, String(c.lapsLed));
}
{
  // A race over laps that a timed race would give no lap count for until its time is up: the round's planned laps
  const c = fresh();
  for (const s of statuses) noteLapsLed(c, { ...s, totalLaps: s.phase === "finished" ? s.totalLaps : undefined }, LAPS);
  check("no lap count from the race until the flag: the round's planned laps", c.lapsLed === LED.size, String(c.lapsLed));
}
{
  // Restarted (a mulligan) half way: the count put back, the lights again, the race from the start
  const c = fresh();
  const half = statuses.findIndex((s) => s.phase === "racing" && s.lap === 7);
  for (const s of statuses.slice(0, half)) noteLapsLed(c, s, LAPS);
  const before = c.lapsLed;
  c.lapsLed = 0;
  c.lastLap = 0;
  for (const s of statuses) noteLapsLed(c, s, LAPS);
  check("a restart: the count from the lights again, nothing from the race before", before > 0 && c.lapsLed === LED.size, `${before} then ${c.lapsLed}`);
}
{
  // A restart whose first statuses are still the race before it (lap 9, in front), then the lights: nothing of it kept
  const c = fresh();
  const half = statuses.findIndex((s) => s.phase === "racing" && s.lap === 9);
  for (const s of statuses.slice(0, half)) noteLapsLed(c, s, LAPS);
  c.lapsLed = 0;
  c.lastLap = 0;
  noteLapsLed(c, { phase: "racing", lap: 9, position: 1, totalLaps: LAPS }, LAPS);
  noteLapsLed(c, { phase: "racing", lap: 10, position: 1, totalLaps: LAPS }, LAPS);
  for (const s of statuses) noteLapsLed(c, s, LAPS);
  check("a restart with stale statuses of the race before it: the count from the lights again", c.lapsLed === LED.size, String(c.lapsLed));
}
{
  // The player never in front: none; a race the player did not finish (no classified row): the last lap not counted
  const c = fresh();
  for (const s of statuses) noteLapsLed(c, { ...s, position: 3 }, LAPS);
  check("never in front: no lap led", c.lapsLed === 0, String(c.lapsLed));
  const d = fresh();
  for (const s of statuses) noteLapsLed(d, s.phase === "finished" ? { ...s, results: [] } : s, LAPS);
  check("the flag without the player classified: the last lap not counted", d.lapsLed === LED.size - 1, String(d.lapsLed));
}

console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
