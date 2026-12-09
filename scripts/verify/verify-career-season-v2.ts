/**
 * Checks career v2 wired into the career's seasons (src/lib/career/career-state.ts, score-v2.ts, adaptive-ai.ts,
 * round-tally.ts, live-round.ts):
 *   - the scoring version is pinned per season: a season started on this build scores on version 2 from its first round
 *     to its last, one started before (a v1 save) stays on version 1 to its end and records rounds exactly as before;
 *   - a stored round's score and multiplier are never worked out again: its breakdown is read from what it stored,
 *     whatever the season's settings or adaptive AI do after it;
 *   - mulligans are counted on the round under way (each path that spends one) and stored with it, then cleared;
 *   - adaptive AI: on for a new career, the race-settings patch turns it on and off, its skill steps after each race
 *     within +3 / -2 and the series' range and holds within the deadband, the test day sets it before round 1 only,
 *     `aiLevel` always one an older build knows (the fixed level below the skill), seasons after inherit it;
 *   - the calibration state; why a career can't be driven;
 *   - the weather of rounds: unchanged for the series that existed, the new families by the table;
 *   - the round's tally (clean laps, running position, incidents, realism, pace) from race statuses, and from a headless
 *     AI race with a stand-in driver whose contacts race control judges; the pause menu's live panel;
 *   - saves with version 2 fields read back byte for byte.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-career-season-v2.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { AI_LEVELS, CAREER_SERIES, aiSkillFor, seriesById, type CareerContent } from "../../src/lib/career/ladder";
import {
  calibrateAfterRace,
  calibrateFromTestLaps,
  chooseSeries,
  driveBlockOf,
  endSeason,
  newCareer,
  nextRound,
  parseCareerSave,
  racePlan,
  recordRound,
  recordTestDay,
  retireFromRound,
  roundConditions,
  seasonCalibration,
  spendMulligan,
  startSeason,
  testTarget,
  updateRaceSettings,
  updateSeasonSettings,
  withRun,
  EMPTY_SAVE,
  type CareerRun,
  type RaceOutcome,
} from "../../src/lib/career/career-state";
import { raceScoreV2, roundBreakdown, scoringVersionOf } from "../../src/lib/career/score-v2";
import { ADAPTIVE_DEADBAND, fixedLevelFor, startingAdaptiveSkill } from "../../src/lib/career/adaptive-ai";
import { RoundTally } from "../../src/lib/career/round-tally";
import { liveRoundPanel } from "../../src/lib/career/live-round";
import { careerRng } from "../../src/lib/career/rivals";
import type { RaceStatus, RaceStandingEntry } from "../../src/types/f1";
import { runStandInRace } from "../ai/lib/stand-in-race";

let failures = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "  ok  " : "FAIL  "}${name}${!ok && detail ? ` — ${detail}` : ""}`);
};
const section = (name: string) => console.log(`\n${name}`);

const allContent: CareerContent = {
  tracks: new Set(CAREER_SERIES.flatMap((s) => s.calendar)),
  cars: new Set(CAREER_SERIES.flatMap((s) => s.cars as string[])) as CareerContent["cars"],
};
const lapLen = () => 4000;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A round raced: the player at `place`, the field behind and ahead in grid order, with version 2's data */
function race(run: CareerRun, place: number, v2: Partial<RaceOutcome> = {}, grid = place): CareerRun {
  const plan = racePlan(run, lapLen, "ZZZ")!;
  const results: RaceOutcome["results"] = [];
  let pos = 1;
  for (const d of plan.drivers) {
    if (pos === place) results.push({ code: "ZZZ", isPlayer: true, position: pos++, gridPosition: grid, lapsCompleted: plan.laps, bestLapMs: 90000 });
    results.push({ code: d.code, isPlayer: false, position: pos++, lapsCompleted: plan.laps, bestLapMs: 91000 + pos });
  }
  if (!results.some((r) => r.isPlayer)) results.push({ code: "ZZZ", isPlayer: true, position: pos, gridPosition: pos, lapsCompleted: plan.laps, bestLapMs: 95000 });
  return recordRound(run, plan, { results, laps: plan.laps, lapsLed: place === 1 ? plan.laps : 0, ...v2 });
}

// ---- Version pinning
section("scoring version per season");
{
  let run = newCareer("road", "clubCup_europe", allContent, 11)!;
  check("pre-season: no version pinned yet", run.season!.scoring === undefined);
  run = startSeason(updateSeasonSettings(run, { length: "short" }, allContent));
  check("a season started on this build is on version 2", run.season!.scoring === 2 && scoringVersionOf(run.season) === 2);
  run = race(run, 2, { cleanLaps: 4, avgPos: 2.4, incidents: 1, realism: "standard" });
  const r0 = run.season!.rounds[0]!;
  check(
    "its round stores version 2's data, the multiplier's parts and the skill raced at (adaptive)",
    r0.cleanLaps === Math.min(4, r0.lapsCompleted) && r0.avgPos === 2.4 && r0.incidents === 1 && r0.realism === "standard" && r0.retries === 0 && typeof r0.aiSkill === "number" && r0.multParts !== undefined,
    JSON.stringify(r0)
  );
  const series = seriesById(run.season!.seriesId)!;
  const plan0Skill = r0.aiSkill!;
  const again = raceScoreV2(r0, { gridSize: run.season!.race.gridSize, race: run.season!.race, series, adaptiveSkill: plan0Skill });
  check("its score is version 2's", again.score === r0.score && again.mult === r0.mult, `${again.score} vs ${r0.score}`);
  while (nextRound(run.season!) !== null) run = race(run, 1, { cleanLaps: 3, incidents: 0 });
  const end = endSeason(run, allContent)!;
  check("every round of it on version 2, and its record says so", end.record.scoring === 2 && end.record.archive!.rounds.every((r) => r?.multParts !== undefined));
  check("the next season is pinned when it starts, not before", end.run.season === null || end.run.season.scoring === undefined);
}
{
  // The v1 fixture with a season under way: it finishes on version 1, rounds as an older build records them
  const save = parseCareerSave(JSON.parse(readFileSync("scripts/verify/fixtures/career-v1/midseason.json", "utf8")));
  let run = save.runs[0];
  check("a v1 season under way stays on version 1", scoringVersionOf(run.season) === 1);
  run = spendMulligan(run)!;
  check("…its mulligans are not counted on the round (version 1 has no retry factor)", run.season!.roundRetries === undefined);
  const before = JSON.stringify(run.season!.rounds.filter(Boolean));
  run = race(run, 1, { cleanLaps: 5, avgPos: 1, incidents: 0, realism: "full" });
  const r = run.season!.rounds.filter(Boolean).at(-1)!;
  check("…its new round keeps version 1's fields only", !("cleanLaps" in r) && !("multParts" in r) && !("retries" in r) && !("aiSkill" in r) && !("realism" in r));
  check("…and the rounds before are untouched", JSON.stringify(run.season!.rounds.filter(Boolean).slice(0, -1)) === before);
}

// ---- Stored rounds are never worked out again
section("a stored round's breakdown");
{
  let run = startSeason(updateSeasonSettings(newCareer("road", "touringCup_europe", allContent, 21) ?? newCareer("road", "clubCup_europe", allContent, 21)!, { length: "short" }, allContent));
  run = race(run, 3, { cleanLaps: 2, avgPos: 3.5, incidents: 3, realism: "casual" });
  const season = run.season!;
  const series = seriesById(season.seriesId)!;
  const r0 = season.rounds[0]!;
  const ctx = { version: 2, gridSize: season.race.gridSize, series, race: season.race };
  const b0 = roundBreakdown(r0, ctx);
  // The settings change and adaptive AI moves: the round's breakdown stays
  const plan = racePlan(run, lapLen, "ZZZ")!;
  let moved = updateRaceSettings(run, { damage: "full", raceLength: "long", qualifying: 0 });
  moved = calibrateAfterRace(moved, { ...plan, roundIndex: 0, aiSkill: r0.aiSkill!, adaptive: true }, { playerMedianMs: 85000, fieldMedianMs: 90000 });
  const b1 = roundBreakdown(moved.season!.rounds[0]!, { ...ctx, race: moved.season!.race });
  check("score and multiplier as stored, the parts it stored", b1.score === r0.score && b1.mult === r0.mult && same(b1.multParts, b0.multParts) && same(b1.lines, b0.lines));
  check("the stored parts add up to the multiplier (before mulligans)", Math.abs(b0.multBase - b0.multParts.reduce((a, p) => a + p.value, 0)) < 1e-9 && b0.mult === Math.round(b0.multBase * b0.retryFactor * 100) / 100);
  check("the round itself never changed", same(moved.season!.rounds[0], r0));
  check("the lines add up to what was multiplied", b0.total === b0.lines.reduce((a, l) => a + l.points, 0) && b0.score === Math.round(b0.total * b0.mult));
  // The grid line's qualifying flag is not stored: a round started from the back of the grid reads back the same
  // whether qualifying was on (qualified last) or off (the career's grid without it), whatever the settings now
  const gridSize = season.race.gridSize;
  for (const [was, now] of [[5, 0], [0, 5]] as const) {
    const before = updateRaceSettings(run, { qualifying: was });
    const raced = race(before, 3, { cleanLaps: 2, incidents: 0 }, gridSize);
    const r1 = raced.season!.rounds[1]!;
    const atRecord = roundBreakdown(r1, { ...ctx, race: before.season!.race });
    const later = roundBreakdown(r1, { ...ctx, race: { ...before.season!.race, qualifying: now } });
    check(
      `a round from the back of the grid, qualifying ${was ? "on" : "off"} then ${now ? "on" : "off"}: the same lines and total`,
      r1.grid === gridSize && same(later.lines, atRecord.lines) && later.total === atRecord.total && later.score === r1.score,
      `grid ${r1.grid} of ${gridSize}: ${JSON.stringify(atRecord.lines)} vs ${JSON.stringify(later.lines)}`
    );
  }
  // From further up (only with qualifying): read back with its grid line whatever the settings now
  const up = race(updateRaceSettings(run, { qualifying: 5 }), 3, { cleanLaps: 2, incidents: 0 }, 2);
  const r2 = up.season!.rounds[1]!;
  const upAt = roundBreakdown(r2, { ...ctx, race: { ...season.race, qualifying: 5 } });
  const upLater = roundBreakdown(r2, { ...ctx, race: { ...season.race, qualifying: 0 } });
  check("a round qualified P2, qualifying turned off after: the same lines and total", same(upLater.lines, upAt.lines) && upLater.total === upAt.total, `${JSON.stringify(upAt.lines)} vs ${JSON.stringify(upLater.lines)}`);
}

// ---- Mulligans on the round
section("mulligans counted on the round");
{
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, 31)!, { length: "short", mulligans: 4 }, allContent));
  run = spendMulligan(run)!;
  run = spendMulligan(run)!;
  check("two mulligans on the round under way: counted", run.season!.roundRetries === 2 && run.season!.mulligansUsed === 2);
  const plain = race(startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, 31)!, { length: "short", mulligans: 4 }, allContent)), 1, { cleanLaps: 4, incidents: 0 });
  run = race(run, 1, { cleanLaps: 4, incidents: 0 });
  const r = run.season!.rounds[0]!;
  check("stored as the round's retries, cleared from the season", r.retries === 2 && run.season!.roundRetries === undefined && !("roundRetries" in run.season!));
  check("…each one taking the multiplier x0.85", r.mult === Math.round(plain.season!.rounds[0]!.mult * 0.85 ** 2 * 100) / 100, `${r.mult} vs ${plain.season!.rounds[0]!.mult}`);
  check("the next round starts with none", run.season!.roundRetries === undefined && race(run, 1).season!.rounds[1]!.retries === 0);
  // A round left early: a mulligan (counted) or a retirement (stored with the ones spent before)
  let left = spendMulligan(run)!;
  const plan = racePlan(left, lapLen, "ZZZ")!;
  left = retireFromRound(left, plan);
  check("a retirement after a mulligan: the round stores it", left.season!.rounds[1]!.retries === 1 && left.season!.rounds[1]!.dnf && left.season!.roundRetries === undefined);
  // Six mulligans in a row: the floor
  let many = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, 32)!, { length: "short", mulligans: 6 }, allContent));
  for (let i = 0; i < 6; i++) many = spendMulligan(many)!;
  const floor = race(many, 1, { cleanLaps: 4, incidents: 0 }).season!.rounds[0]!;
  check("…down to 0.55 of the multiplier at most", floor.retries === 6 && floor.mult === Math.round(plain.season!.rounds[0]!.mult * 0.55 * 100) / 100);
}

// ---- Adaptive AI
section("adaptive AI");
{
  const club = seriesById("clubCup_europe")!;
  let run = newCareer("road", "clubCup_europe", allContent, 41)!;
  const legal = (r: CareerRun) => AI_LEVELS.includes(r.season!.race.aiLevel) && (!r.season!.race.adaptive || r.season!.race.aiLevel === fixedLevelFor(seriesById(r.season!.seriesId)!, r.season!.adaptiveSkill!));
  check("a new career: adaptive, at Medium's skill, aiLevel the fixed level below it", run.season!.race.adaptive === true && run.season!.adaptiveSkill === startingAdaptiveSkill(club) && legal(run));
  // The patch: a fixed level turns it off, adaptive on starts from the fixed level's skill or the season's own
  const fixed = updateRaceSettings(run, { aiLevel: "high" });
  check("picking a fixed level: adaptive off (the key gone), that level", !("adaptive" in fixed.season!.race) && fixed.season!.race.aiLevel === "high");
  const back = updateRaceSettings(fixed, { adaptive: true });
  check("adaptive on again: from the season's adaptive skill", back.season!.race.adaptive === true && back.season!.adaptiveSkill === run.season!.adaptiveSkill && legal(back));
  const { adaptiveSkill: _drop, ...noSkill } = fixed.season!;
  void _drop;
  const fresh = updateRaceSettings({ ...fixed, season: noSkill }, { adaptive: true });
  check("adaptive on with no skill yet: from the fixed level's (High)", fresh.season!.adaptiveSkill === aiSkillFor(club, "high") && fresh.season!.race.aiLevel === "high");
  const off = updateRaceSettings(run, { adaptive: false, aiLevel: "low" });
  check("adaptive off with a level named: that level", !off.season!.race.adaptive && off.season!.race.aiLevel === "low");
  check("another setting changed: adaptive stays", updateRaceSettings(run, { damage: "full" }).season!.race.adaptive === true);
  check("an aiLevel beside adaptive on is ignored", updateRaceSettings(run, { adaptive: true, aiLevel: "expert" }).season!.race.aiLevel === fixedLevelFor(club, run.season!.adaptiveSkill!));

  // The test day: before round 1, on round 1's circuit in the season's car
  const first = run.season!.settings.circuits[0];
  const car = run.season!.settings.car;
  const t = testTarget(run, 100000, 1)!;
  check("the test day's target is worked out at the field's skill", t.skill === run.season!.adaptiveSkill);
  const used = { trackId: first, car, targetMs: t.ms, targetSkill: t.skill, refBase: 1 };
  check("calibration state: no lap → start", seasonCalibration(run.season!)!.state === "start");
  const quick = recordTestDay(run, { trackId: first, car, laps: 1, bestMs: Math.round(t.ms * 0.97), targetMs: t.ms, cleanLaps: 1 });
  check("one clean lap → almost", seasonCalibration(quick.season!)!.state === "almost");
  const set = calibrateFromTestLaps(quick, used);
  check("a test day 3 % quicker than the target: the field's skill set higher, outright", set.season!.adaptiveSkill! > t.skill && legal(set), `${set.season!.adaptiveSkill} from ${t.skill}`);
  const onTarget = calibrateFromTestLaps(recordTestDay(run, { trackId: first, car, laps: 1, bestMs: Math.round(t.ms * (1 + ADAPTIVE_DEADBAND / 2)), targetMs: t.ms, cleanLaps: 1 }), used);
  check("…within the deadband of the target: its own skill", onTarget.season!.adaptiveSkill === t.skill);
  const three = recordTestDay(recordTestDay(quick, { trackId: first, car, laps: 1, bestMs: null, targetMs: t.ms, cleanLaps: 1 }), { trackId: first, car, laps: 1, bestMs: null, targetMs: t.ms, cleanLaps: 1 });
  check("three clean laps → ready", seasonCalibration(three.season!)!.state === "ready" && three.season!.tests![0].cleanLaps === 3);
  check("another circuit's test day moves nothing", calibrateFromTestLaps(quick, { ...used, trackId: "elsewhere" }) === quick);
  check("off adaptive AI it moves nothing", calibrateFromTestLaps(updateRaceSettings(quick, { aiLevel: "medium" }), used).season!.adaptiveSkill === quick.season!.adaptiveSkill);

  // A whole season: the skill follows a player a little quicker each round, never more than +3 / -2 a round
  // (from Medium: the test day above set it near the top of the range)
  run = startSeason(updateSeasonSettings(run, { length: "long" }, allContent));
  check("after a round is raced, the test day moves nothing", (() => {
    const raced = race(run, 2);
    return calibrateFromTestLaps(raced, used) === raced;
  })());
  const rng = careerRng(5);
  let steps = true;
  let deadband = true;
  let alwaysLegal = legal(run);
  const skills: number[] = [run.season!.adaptiveSkill!];
  const range = { min: aiSkillFor(club, "low"), max: aiSkillFor(club, "expert") };
  while (nextRound(run.season!) !== null) {
    const plan = racePlan(run, lapLen, "ZZZ")!;
    check(`round ${plan.roundIndex + 1}: planned at the season's adaptive skill`, plan.aiSkill === run.season!.adaptiveSkill && plan.adaptive === true);
    run = race(run, 1 + Math.floor(rng() * 4), { cleanLaps: 3, incidents: 0 });
    // The player 1 % quicker than the field, but within the deadband on every third round
    const within = plan.roundIndex % 3 === 2;
    const ratio = within ? 1 - ADAPTIVE_DEADBAND * 0.6 : 0.99;
    const was = run.season!.adaptiveSkill!;
    run = calibrateAfterRace(run, plan, { playerMedianMs: 90000 * ratio, fieldMedianMs: 90000 });
    const now = run.season!.adaptiveSkill!;
    if (now - was > 3 || was - now > 2 || now < range.min || now > range.max) steps = false;
    if (within && now !== was) deadband = false;
    if (!legal(run)) alwaysLegal = false;
    skills.push(now);
  }
  check("a season: +3 / -2 a round at most, within the series' range", steps, skills.join(" "));
  check("…nothing within the deadband", deadband, skills.join(" "));
  check("…aiLevel always a level an older build knows, the one below the skill", alwaysLegal);
  check("…the skill climbed for a player 1 % quicker", skills.at(-1)! > skills[0], skills.join(" "));
  check("…stored with each round raced", run.season!.rounds.every((r, i) => r!.aiSkill === skills[i]));
  // The next seasons: the same series again keeps the skill; a promotion starts the next series at its own start
  const end = endSeason(run, allContent)!;
  if (end.outcome === "retry") check("a season raced again keeps its adaptive skill", end.run.season!.adaptiveSkill === skills.at(-1) && legal(end.run));
  const promoted = end.outcome === "promoted" ? end.run : null;
  if (promoted && promoted.choices.length) {
    const nextRun = promoted.season ?? null;
    void nextRun;
    const chosen = (chooseFirst(promoted));
    const ns = seriesById(chosen.season!.seriesId)!;
    check("the next series: adaptive inherited, from its own start", chosen.season!.race.adaptive === true && chosen.season!.adaptiveSkill === startingAdaptiveSkill(ns) && legal(chosen));
  }
  // An existing career on fixed levels stays fixed through its seasons
  let fixedRun = startSeason(updateSeasonSettings(updateRaceSettings(newCareer("road", "clubCup_europe", allContent, 43)!, { aiLevel: "expert" }), { length: "short" }, allContent));
  while (nextRound(fixedRun.season!) !== null) fixedRun = race(fixedRun, 1);
  const fixedEnd = endSeason(fixedRun, allContent)!;
  const fixedNext = fixedEnd.run.season ?? chooseFirst(fixedEnd.run).season!;
  check("a career on a fixed level: its next season stays fixed", !fixedNext.race.adaptive && fixedNext.race.aiLevel === "expert" && fixedNext.adaptiveSkill === undefined);
}

function chooseFirst(run: CareerRun): CareerRun {
  return chooseSeries(run, run.choices[0], allContent);
}

// ---- Why a career can't be driven
section("a career this build can't drive");
{
  const run = newCareer("road", "clubCup_europe", allContent, 51)!;
  check("its car is in the build: nothing in the way", driveBlockOf(run, allContent) === null);
  const without: CareerContent = { tracks: allContent.tracks, cars: new Set([...allContent.cars].filter((c) => c !== run.season!.settings.car)) as CareerContent["cars"] };
  const block = driveBlockOf(run, without);
  check("its car missing: the reason and the car", block?.reason === "carMissing" && block.car === run.season!.settings.car);
}

// ---- Weather
section("round conditions");
{
  // The rule before career v2, for the series that existed then: their rounds' weather must not move
  const OLD_WET = new Set(["gt3", "endurance", "grandPrix", "touringCup"]);
  const oldConditions = (seed: number, history: number, seriesId: string, i: number) => {
    const rng = careerRng(seed ^ (history * 7349) ^ ((i + 1) * 1597) ^ (seriesId.length * 31));
    const all = OLD_WET.has(seriesById(seriesId)!.family);
    const w = rng();
    return all && w < 0.12 ? "light_rain" : w < (all ? 0.3 : 0.15) ? "overcast" : "clear";
  };
  const OLD_FAMILIES = new Set(["clubCup", "coupeCup", "touringCup", "classicGt", "protoCup", "gt3", "endurance", "grandPrix", "procar", "group4", "canAm"]);
  let unchanged = true;
  const wetSeen = new Map<string, boolean>();
  for (const s of CAREER_SERIES) {
    for (let seed = 1; seed < 120; seed++)
      for (let i = 0; i < 6; i++) {
        const c = roundConditions({ seed, history: [] }, s.id, i, false);
        if (OLD_FAMILIES.has(s.family) && c.weather !== oldConditions(seed, 0, s.id, i)) unchanged = false;
        if (c.weather === "light_rain") wetSeen.set(s.family, true);
      }
  }
  check("the series that existed: the same weather in every round as before", unchanged);
  const WET = ["formulaClassic", "formula25", "formula26", "gtChallenge", "gt4Cup", "hypercar", "protoSprint", "stockCup"];
  const DRY = ["formulaStudent", "gt1Legends", "protoChallenge"];
  check("new all-weather families get wet rounds", WET.every((f) => wetSeen.get(f)), WET.filter((f) => !wetSeen.get(f)).join(", "));
  check("new dry families never do", DRY.every((f) => !wetSeen.get(f)), DRY.filter((f) => wetSeen.get(f)).join(", "));
}

// ---- The round's tally from race statuses
section("the round's tally");
const row = (code: string, isPlayer: boolean, lap: number, lastLapMs: number | null, extra: Partial<RaceStandingEntry> = {}): RaceStandingEntry =>
  ({ driverCode: code, teamColorHex: "#fff", isPlayer, lap, gapToLeaderS: 0, bestLapMs: null, lastLapMs, ...extra }) as RaceStandingEntry;
{
  const tally = new RoundTally();
  const laps = 5;
  const status = (phase: RaceStatus["phase"], lap: number, position: number, rows: RaceStandingEntry[], extra: Partial<RaceStatus> = {}): RaceStatus =>
    ({ phase, lightsOn: 0, position, fieldSize: 3, lap, totalLaps: laps, standings: rows, ...extra }) as RaceStatus;
  tally.observe(status("lights", 1, 3, [row("", true, 1, null), row("AAA", false, 1, null), row("BBB", false, 1, null)]), "full", laps);
  // Lap 1 → 2: P2; lap 2 → 3: P1 (led), AAA in the pits on lap 3; realism lowered to standard on lap 3; VSC on lap 4
  tally.observe(status("racing", 1, 3, [row("", true, 1, null), row("AAA", false, 1, null), row("BBB", false, 1, null)]), "full", laps);
  tally.observe(status("racing", 2, 2, [row("AAA", false, 2, 95000), row("", true, 2, 96000), row("BBB", false, 2, 97000)]), "full", laps);
  tally.observe(status("racing", 3, 1, [row("", true, 3, 90000), row("AAA", false, 3, 91000, { inPit: true }), row("BBB", false, 3, 92000)]), "standard", laps);
  tally.observe(status("racing", 4, 1, [row("", true, 4, 89000), row("AAA", false, 4, 99000), row("BBB", false, 4, 93000)], { vsc: { phase: "deployed", deltaS: 0, graceS: 0, speedKmh: 80 } }), "full", laps);
  tally.observe(status("racing", 5, 2, [row("AAA", false, 5, 94000), row("", true, 5, 120000), row("BBB", false, 5, 94500, { retired: true })]), "full", laps);
  const final = status("finished", 5, 2, [row("AAA", false, 5, 93500, { finished: true }), row("", true, 5, 91500, { finished: true }), row("BBB", false, 5, 94500, { retired: true })], {
    results: [
      { position: 1, driverCode: "AAA", isPlayer: false, lapsCompleted: 5, bestLapMs: 91000, dnf: false } as never,
      { position: 2, driverCode: "ZZZ", isPlayer: true, lapsCompleted: 5, bestLapMs: 89000, dnf: false } as never,
      { position: 3, driverCode: "BBB", isPlayer: false, lapsCompleted: 4, bestLapMs: 92000, dnf: true } as never,
    ],
    resultsFinal: true,
    playerCalls: [
      { lap: 2, reason: "contact_warning" },
      { lap: 5, reason: "yellow_overtake" },
      { lap: 5, reason: "pit_stop_missed" },
    ],
    qualifying: [
      { code: "AAA", isPlayer: false, lapMs: 88000 },
      { code: "ZZZ", isPlayer: true, lapMs: 87500 },
      { code: "BBB", isPlayer: false, lapMs: 89000 },
    ],
  });
  tally.observe(final, "full", laps);
  const res = tally.result(final, { strikes: [4], offs: [4, 3] }, 0.995);
  check("laps led: the laps the player led as they ended", res.lapsLed === 2, String(res.lapsLed));
  check("running position: the mean of each lap's end (2, 1, 1, 2, 2)", Math.abs((res.avgPos ?? 0) - 1.6) < 1e-9, String(res.avgPos));
  check("clean laps: lap 1 and 5 (2 a contact warning, 3 an excursion, 4 a strike)", res.cleanLaps === 2, String(res.cleanLaps));
  check("incidents: the strike, the warning, the pass under yellow (not the stop missed)", res.incidents === 3, String(res.incidents));
  check("realism: the lowest in force", res.realism === "standard");
  // Player laps 2..5: 90000 (lap 2, its lap 2 spoiled? no: dirty by the warning), 89000 (3: an excursion), 120000 (4: a strike + VSC), 91500 (5): only lap 5 is clean
  check("the player's pace: clean laps from lap 2 only (lap 5's)", res.pace.playerMedianMs === 91500, String(res.pace.playerMedianMs));
  // AAA: 91000 (lap 2), 99000 (3: pits), 94000 (4: VSC), 93500 (5); BBB retired: out
  check("the field's pace: laps out of the pits, off the VSC, cars still racing", res.pace.fieldMedianMs === (91000 + 93500) / 2, String(res.pace.fieldMedianMs));
  const auto = tally.result(final, { strikes: [4], offs: [4, 3], autopilot: [5] }, 0.995);
  check("a lap the autopilot drove some of: not clean, not the player's pace, no incident", auto.cleanLaps === 1 && auto.incidents === 3 && auto.pace.playerMedianMs === null, JSON.stringify(auto));
  check("qualifying's laps and base passed on", res.pace.playerQualifyingMs === 87500 && res.pace.fieldQualifyingMedianMs === 88500 && res.pace.qualifyingRefBase === 0.995);
  // The same race recorded: version 2's fields as the tally gave them
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, 61)!, { length: "short" }, allContent));
  run = race(run, 2, { cleanLaps: res.cleanLaps, avgPos: res.avgPos!, incidents: res.incidents, realism: res.realism! });
  const r = run.season!.rounds[0]!;
  check("recorded with the round", r.cleanLaps === 2 && r.avgPos === 1.6 && r.incidents === 3 && r.realism === "standard");
  // A restart: a new tally starts from nothing
  const restart = new RoundTally();
  check("a restart's tally starts over", restart.lapsLed === 0 && restart.lapsDone === 0 && restart.result(undefined, { strikes: [], offs: [] }).incidents === 0);
  // A DNF: no place for the lap not finished
  const dnf = new RoundTally();
  dnf.observe(status("racing", 1, 1, [row("", true, 1, null)]), "full", laps);
  dnf.observe(status("racing", 2, 1, [row("", true, 2, 90000)]), "full", laps);
  const out = status("finished", 2, 3, [row("", true, 2, 90000, { retired: true })], { results: [{ position: 3, driverCode: "ZZZ", isPlayer: true, lapsCompleted: 1, bestLapMs: 90000, dnf: true } as never] });
  dnf.observe(out, "full", laps);
  const dres = dnf.result(out, { strikes: [], offs: [] });
  check("a retirement: places and clean laps of the laps completed only", dres.avgPos === 1 && dres.cleanLaps === 1 && dres.lapsCompleted === 1);
}

// ---- The pause menu's panel
section("the live panel");
{
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, 71)!, { length: "short", mulligans: 3 }, allContent));
  run = race(run, 5);
  const plan = racePlan(run, lapLen, "ZZZ")!;
  const order = [{ code: "ZZZ", isPlayer: true }, ...plan.drivers.map((d) => ({ code: d.code, isPlayer: false }))];
  const panel = liveRoundPanel(run, plan, { order, grid: 4, position: 1, laps: plan.laps, lapsDone: 2, lapsLed: 2, fastestLap: true, penaltyS: 0, stopsRequired: 1, stopsMade: 0 })!;
  check("its round and the season's rounds", panel.roundIndex === 1 && panel.rounds === run.season!.rounds.length);
  check("three objectives, each with this race's number and the season's", panel.objectives.length === 3 && panel.objectives.every((o) => o.season !== undefined));
  // P5 then leading now: 10 + 25 = 35 points; anyone else at most 25 + 18
  check("the championship as it stands with this race's order", panel.promotion.standing >= 1 && panel.promotion.points === 10 + 25 && panel.promotion.places >= 1, JSON.stringify(panel.promotion));
  check("the stops", panel.stops?.required === 1 && panel.stops.made === 0);
  check("the season itself is untouched", run.season!.rounds[1] === null);
}

// ---- Saves with version 2's fields read back byte for byte
section("saves");
{
  let run = startSeason(updateSeasonSettings(newCareer("formula", "formulaStudent", allContent, 81)!, { length: "short" }, allContent));
  run = spendMulligan(run)!;
  run = race(run, 1, { cleanLaps: 3, avgPos: 1.33, incidents: 0, realism: "full" });
  run = spendMulligan(run)!;
  const text = JSON.stringify(withRun(EMPTY_SAVE, run));
  check("a version 2 save (adaptive, rounds with their fields, a mulligan on the round) reads back byte for byte", JSON.stringify(parseCareerSave(JSON.parse(text))) === text);
  // Every v1 fixture still reads back as it is (no field added on load)
  for (const name of ["preseason", "midseason", "choosing", "complete", "over", "several"]) {
    const t = readFileSync(`scripts/verify/fixtures/career-v1/${name}.json`, "utf8");
    check(`v1 ${name}: no version 2 field added on load`, JSON.stringify(parseCareerSave(JSON.parse(t))) === t);
  }
}

// ---- A headless AI race: race control's calls on the stand-in by lap, read by the tally
section("a headless race");
(() => {
  const TRACK = "vir_patriot";
  if (!existsSync(`public/tracks/${TRACK}/track_data.json`)) {
    console.log(`SKIP: the headless race needs public/tracks/${TRACK} (hosted content)`);
    return;
  }
  const tally = new RoundTally();
  let last: RaceStatus | undefined;
  let sampleS = 0;
  let collisions = 0;
  let warnings = 0;
  let calls: { lap: number; reason: string }[] = [];
  const LAPS = 3;
  // Stand-in races rarely make contact (a few in two dozen races), so race control's calls are also made on purpose:
  // a pit-lane speeding call on lap 2, a pass under yellow on lap 3, through the path a page's own calls take
  const made = new Set<number>();
  const result = runStandInRace({ trackId: TRACK, car: "liana", seed: 7, laps: LAPS, aiCars: 5, standIn: "weave", playerGrid: "middle" }, (field, t) => {
    if (t - sampleS < 0.2 && field.phase !== "finished") return;
    sampleS = t;
    last = field.status();
    if (last.phase === "racing" && last.lap >= 2 && !made.has(2)) {
      made.add(2);
      field.penalisePlayer(5, "pit_speeding", "verify");
    }
    if (last.phase === "racing" && last.lap >= 3 && !made.has(3)) {
      made.add(3);
      field.penalisePlayer(5, "yellow_overtake", "verify");
    }
    tally.observe(last, "full", LAPS);
    collisions = field.raceControl.playerCollisions;
    warnings = field.raceControl.playerContactWarnings;
    calls = field.raceControl.playerCalls.map((c) => ({ ...c }));
  });
  const res = tally.result(last, { strikes: [], offs: [] });
  console.log(`  (race: finished ${result.finished}, ${result.vsStandIn.events} contacts with the stand-in, calls ${JSON.stringify(calls)})`);
  check("race control's calls on the player come with the status, by lap", same(last?.playerCalls ?? [], calls));
  check("…every contact charged to the player is one", calls.filter((c) => c.reason === "collision").length === collisions && calls.filter((c) => c.reason === "contact_warning").length === warnings);
  check("…each on a lap of the race", calls.every((c) => c.lap >= 1 && c.lap <= LAPS));
  check(
    "the calls made on purpose, on the laps they were made",
    calls.some((c) => c.reason === "pit_speeding" && c.lap === 2) && calls.some((c) => c.reason === "yellow_overtake" && c.lap === 3),
    JSON.stringify(calls)
  );
  check("a speeding call spoils its lap, a pass under yellow does not", res.cleanLaps <= res.lapsCompleted - 1 && (res.lapsCompleted < 3 || res.cleanLaps >= res.lapsCompleted - 1 - collisions - warnings), `${res.cleanLaps} of ${res.lapsCompleted}`);
  check("the tally's incidents count them", res.incidents === calls.filter((c) => c.reason !== "pit_stop_missed" && c.reason !== "compound_rule_missed").length);
  const me = last?.results?.find((r) => r.isPlayer);
  check("laps completed as classified, clean laps no more than those", res.lapsCompleted === (me?.lapsCompleted ?? 0) && res.cleanLaps <= res.lapsCompleted);
  check("the running position within the field", res.avgPos === null || (res.avgPos >= 1 && res.avgPos <= (last?.fieldSize ?? 6)), String(res.avgPos));
  check("the field's pace from its race laps", res.pace.fieldMedianMs !== null && res.pace.fieldMedianMs > 20000 && res.pace.fieldMedianMs < 400000, String(res.pace.fieldMedianMs));
})();

console.log(failures ? `\n${failures} check(s) failed, ${passed} passed` : `\nall ${passed} checks passed`);
if (failures) process.exit(1);
