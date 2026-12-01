/**
 * Checks of the scheduled races' timetable (src/lib/net/race-schedule.ts) and of which circuit and car each race is on
 * (src/lib/net/race-rotation.ts): 15-minute slots, the weekly challenge's pair at the top of every hour, a shuffled
 * list in between with no venue and no car twice in a row, races that fit their slot, and the list's pairs against
 * the circuits' track files where those are on this machine.
 *
 *   npx tsx scripts/verify/verify-race-schedule.ts
 *   LC_TRACK_FILES=<dir>[:<dir>…] npx tsx scripts/verify/verify-race-schedule.ts   (folders of <id>/track_data.json)
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_RACE_SLOT_S,
  nextRaceSlot,
  RACE_COUNTDOWN_MS,
  RACE_JOIN_CUTOFF_MS,
  raceSlot,
  START_GRID_MS,
} from '../../src/lib/net/race-schedule';
import {
  DRIVER_PACE,
  isWeeklySlot,
  pairsClash,
  RACE_PAIRS,
  RACE_TARGET_S,
  raceLapsFor,
  racesFrom,
  scheduledRace,
  SLOW_PACE,
  venueOf,
  type RacePair,
  type ScheduledRace,
} from '../../src/lib/net/race-rotation';
import { challengeAt, challengeRaceLapS, CHALLENGE_ROTATION } from '../../src/lib/net/weekly-challenge';
import { isVehicleModelId } from '../../src/types/f1';
import { CARS } from '../../src/lib/cars/car-registry';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(70)} ${detail}`);
  if (!ok) failures.push(name);
};

const S = DEFAULT_RACE_SLOT_S;
const DAY_MS = 86_400_000;
const pairKey = (p: Pick<RacePair, 'trackId' | 'vehicle' | 'car'>) => `${p.trackId}|${p.car ?? p.vehicle}`;
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);

// The slots
{
  check('slots: one race every 15 minutes', S === 900);
  const monday = Date.UTC(2026, 11, 7);
  const first = nextRaceSlot(monday - RACE_JOIN_CUTOFF_MS, S);
  check('slots: on :00, :15, :30 and :45', [0, 1, 2, 3, 4].map((i) => clock(raceSlot(first.index + i, S).startsMs)).join() === '00:00,00:15,00:30,00:45,01:00');
  const at = raceSlot(first.index + 5, S);
  check(
    'slots: entries close 35 s before the lights, the grid forms 30 s before (kept)',
    RACE_JOIN_CUTOFF_MS === 35_000 && START_GRID_MS === 30_000 && RACE_COUNTDOWN_MS === START_GRID_MS &&
      nextRaceSlot(at.startsMs - RACE_JOIN_CUTOFF_MS, S).index === at.index && nextRaceSlot(at.startsMs - RACE_JOIN_CUTOFF_MS + 1, S).index === at.index + 1,
  );
  // A 20-minute race's number and a 15-minute one's never meet: the old numbers stand for times years back
  const old = nextRaceSlot(Date.UTC(2026, 11, 1, 12), 1200);
  check('slots: a 20-minute race\'s number is a 15-minute race long past', raceSlot(old.index, S).startsMs < Date.UTC(2026, 11, 1) - 365 * DAY_MS);
  check('slots: the hour\'s first is the weekly one at any slot length', isWeeklySlot(first.index, S) && !isWeeklySlot(first.index + 1, S) && isWeeklySlot(first.index + 4, S));
}

// Five weeks of races, from a Monday, across a week's turn and the turn of the days
const FROM = Date.UTC(2026, 10, 30);
const WEEKS = 5;
const firstIndex = Math.ceil(FROM / (S * 1000));
const races: ScheduledRace[] = racesFrom(firstIndex, (WEEKS * 7 * DAY_MS) / (S * 1000), S);
{
  const clashes = races.slice(1).flatMap((r, i) => (pairsClash(r, races[i]) ? [`${clock(r.startsMs)} ${new Date(r.startsMs).toISOString().slice(0, 10)} ${pairKey(races[i])} -> ${pairKey(r)}`] : []));
  check('shuffle: no venue and no car twice in a row, over five weeks (day and week turns included)', clashes.length === 0, clashes.slice(0, 3).join('; '));

  const weekly = races.filter((r) => new Date(r.startsMs).getUTCMinutes() === 0);
  const notWeekly = races.filter((r) => new Date(r.startsMs).getUTCMinutes() !== 0);
  check(
    'shuffle: every :00 race is the weekly challenge\'s pair, and says so',
    weekly.every((r) => {
      const w = challengeAt(r.startsMs).race;
      return r.weekly && r.trackId === w.trackId && r.vehicle === w.vehicle && r.car === w.car && r.week === challengeAt(r.startsMs).id;
    }),
  );
  check(
    'shuffle: and no other race is on it (it runs once an hour)',
    notWeekly.every((r) => {
      const w = challengeAt(r.startsMs).race;
      return !r.weekly && !(r.trackId === w.trackId && r.vehicle === w.vehicle);
    }),
  );

  // Every pair, every day (but the week's own pair, if listed)
  const days = new Map<number, Set<string>>();
  for (const r of notWeekly) {
    const d = Math.floor(r.startsMs / DAY_MS);
    if (!days.has(d)) days.set(d, new Set());
    days.get(d)!.add(pairKey(r));
  }
  const missing = [...days].flatMap(([d, seen]) => {
    const w = challengeAt(d * DAY_MS).race;
    return RACE_PAIRS.filter((p) => !(p.trackId === w.trackId && p.vehicle === w.vehicle) && !seen.has(pairKey(p))).map((p) => `${new Date(d * DAY_MS).toISOString().slice(0, 10)} ${pairKey(p)}`);
  });
  check('shuffle: every pair of the list runs every day', missing.length === 0, missing.slice(0, 3).join('; '));

  // The same clock time on different days: different races (the old rotation's fault)
  const byTime = new Map<string, Set<string>>();
  const timesOfPair = new Map<string, Set<string>>();
  for (const r of notWeekly.slice(0, 28 * 72)) {
    const t = clock(r.startsMs);
    if (!byTime.has(t)) byTime.set(t, new Set());
    byTime.get(t)!.add(pairKey(r));
    if (!timesOfPair.has(pairKey(r))) timesOfPair.set(pairKey(r), new Set());
    timesOfPair.get(pairKey(r))!.add(t);
  }
  const fewest = Math.min(...[...byTime.values()].map((s) => s.size));
  check('shuffle: over four weeks each clock time sees at least 10 different pairs', byTime.size === 72 && fewest >= 10, `fewest ${fewest} at one of ${byTime.size} times`);
  const narrowest = Math.min(...[...timesOfPair.values()].map((s) => s.size));
  check('shuffle: and each pair runs at 40 or more different clock times', timesOfPair.size === RACE_PAIRS.length && narrowest >= 40, `narrowest ${narrowest} of 72`);
  const dayOrder = (d: number) => notWeekly.filter((r) => Math.floor(r.startsMs / DAY_MS) === d).map(pairKey).join();
  const d0 = Math.floor(FROM / DAY_MS);
  check('shuffle: two days never run in the same order', new Set(Array.from({ length: 28 }, (_, i) => dayOrder(d0 + i))).size === 28);
  // The same pair again within six races only when nothing else fits
  let soon = 0;
  for (let i = 0; i < notWeekly.length; i++) {
    for (let j = Math.max(0, i - 4); j < i; j++) if (pairKey(notWeekly[j]) === pairKey(notWeekly[i])) soon++;
  }
  check('shuffle: a pair seldom comes back within the next four shuffled races', soon <= notWeekly.length * 0.01, `${soon} of ${notWeekly.length}`);
}

// The server works any race out alone: the same answer in any order, and a day leans on no other
{
  const copy = [...RACE_PAIRS];
  const at = firstIndex + 9 * 96 + 37;
  const later = [at + 96 * 3, at + 1, at, at - 96].map((i) => scheduledRace(i, S, copy));
  const sooner = [at - 96, at, at + 1, at + 96 * 3].map((i) => scheduledRace(i, S, RACE_PAIRS)).reverse();
  check('server: a race is the same worked out cold, in any order', JSON.stringify(later) === JSON.stringify(sooner));
}

// The races fit their slot
{
  const slack = (S * 1000 - RACE_JOIN_CUTOFF_MS) / 1000;
  /** A slow driver's race: start and formation, then the laps at SLOW_PACE */
  const slowS = (lapS: number, laps: number) => 60 + laps * lapS * SLOW_PACE;
  const goodMin = (lapS: number) => (raceLapsFor(lapS) * lapS * DRIVER_PACE) / 60;
  const listBad = RACE_PAIRS.filter((p) => raceLapsFor(p.lapS) < 3 || goodMin(p.lapS) < 6.5 || goodMin(p.lapS) > 9.5 || slowS(p.lapS, raceLapsFor(p.lapS)) > slack - 120);
  check(
    'length: every listed pair is 3 laps or more and 6.5-9.5 min at a good pace, a slow driver done 2 min before entries close',
    RACE_TARGET_S === 480 && listBad.length === 0,
    listBad.map(pairKey).join(),
  );
  const weekBad = CHALLENGE_ROTATION.flatMap(({ race }) => {
    const lapS = challengeRaceLapS(race.trackId, race.vehicle);
    if (lapS === null) return [`${race.trackId}|${race.vehicle}: no lap estimate`];
    return slowS(lapS, raceLapsFor(lapS)) > slack - 120 || goodMin(lapS) > 9.5 ? [`${race.trackId}|${race.vehicle}`] : [];
  });
  check('length: every week\'s hourly race fits too (Le Mans in two laps)', weekBad.length === 0, weekBad.join());
}

// The list itself
{
  check('list: 20 pairs, each a known circuit id and car', RACE_PAIRS.length === 20 && RACE_PAIRS.every((p) => isVehicleModelId(p.vehicle) && /^[a-z0-9_]+$/.test(p.trackId)));
  // (The car list is the hosted build's: NEXT_PUBLIC_HOSTED_CONTENT=1)
  const hosted = CARS.some((c) => c.physics === 'amg-gt3');
  check(
    `list: a named car is one of its vehicle's${hosted ? '' : ' (skipped: no hosted car list)'}`,
    !hosted || RACE_PAIRS.every((p) => p.car === undefined || CARS.some((c) => c.id === p.car && c.physics === p.vehicle)),
  );
  check('list: no pair twice', new Set(RACE_PAIRS.map((p) => `${p.trackId}|${p.vehicle}`)).size === RACE_PAIRS.length);
  const classes = new Map<string, number>();
  for (const p of RACE_PAIRS) classes.set(p.vehicle, (classes.get(p.vehicle) ?? 0) + 1);
  check('list: GT3 most, but under half (no car twice in a row)', (classes.get('amg-gt3') ?? 0) >= 5 && (classes.get('amg-gt3') ?? 0) < RACE_PAIRS.length / 2, JSON.stringify(Object.fromEntries(classes)));
  // Venues: layouts of one venue share the first word of their id, different venues never do
  const ids = [...new Set([...RACE_PAIRS.map((p) => p.trackId), ...CHALLENGE_ROTATION.map((c) => c.race.trackId)])];
  const VENUES: Record<string, string[]> = {
    rwanda: ['rwanda_official', 'rwanda_official_short'],
    okayama: ['okayama'],
    spielberg: ['spielberg', 'spielberg_south'],
    riverside: ['riverside', 'riverside_short'],
    watkins: ['watkins_glen', 'watkins_glen_short'],
    vir: ['vir', 'vir_north'],
  };
  check(
    'list: a venue\'s layouts count as one circuit',
    Object.entries(VENUES).every(([v, layouts]) => layouts.every((id) => venueOf(id) === v)) && ids.every((id) => ids.filter((o) => venueOf(o) === venueOf(id)).every((o) => o.startsWith(venueOf(id)))),
  );
}

// No client file works a race's pair out: only the Worker and the checks import race-rotation.ts
{
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name) && !path.endsWith('race-rotation.ts') && /from ["'][^"']*race-rotation["']/.test(readFileSync(path, 'utf8'))) offenders.push(path);
    }
  };
  walk(join(__dirname, '../../src'));
  check('the game never imports the pair list: the server says each race\'s pair', offenders.length === 0, offenders.join());
}

// Against the circuits' files, where they are here: the car's plan check passed, the grid holds 24, the lap is the plan's
{
  const dirs = (process.env.LC_TRACK_FILES ?? join(__dirname, '../../public/tracks')).split(':').filter((d) => d.length > 0);
  const fileOf = (id: string) => dirs.map((d) => join(d, id, 'track_data.json')).find((f) => existsSync(f));
  type Check = { ok: boolean; planLapS: number };
  let looked = 0;
  const bad: string[] = [];
  for (const p of RACE_PAIRS) {
    const file = fileOf(p.trackId);
    if (!file) continue;
    looked++;
    const data = JSON.parse(readFileSync(file, 'utf8')) as {
      metadata: { aiPlans?: Record<string, Check>; aiPlansByLine?: Record<string, Record<string, Check>>; sampleSpacingM: number; lengthMeters: number };
      samples: { t: [number, number, number] }[];
      spawnGrid: { s: number }[];
    };
    const m = data.metadata;
    // As planCheckFor reads them: the cars that track plans their own way have their checks under aiPlansByLine
    const ownChecks = ['liana', 'vw-scirocco-gtx', 'nissan-r32-jtcc', 'nissan-r33-jgtc', 'bmw-m1-procar', 'porsche-934-rsr', 'mtr-496r', 'lc-lmdh'].includes(p.vehicle);
    const plan = ownChecks ? m.aiPlansByLine?.gt3?.[p.vehicle] : (m.aiPlansByLine?.[p.vehicle === 'lc26' ? 'f1' : 'gt3']?.[p.vehicle] ?? m.aiPlans?.[p.vehicle]);
    if (!plan?.ok) bad.push(`${pairKey(p)}: no passed plan check`);
    else if (Math.abs(plan.planLapS - p.lapS) > 1) bad.push(`${pairKey(p)}: lap ${p.lapS} vs plan ${plan.planLapS.toFixed(1)}`);
    // The road's heading over 24 grid slots (12 rows of 16 m) behind the pole
    const head = (s: number) => {
      const n = data.samples.length;
      const t = data.samples[((Math.floor((((s % m.lengthMeters) + m.lengthMeters) % m.lengthMeters) / m.sampleSpacingM) % n) + n) % n].t;
      return Math.atan2(t[0], t[2]);
    };
    const pole = data.spawnGrid[0].s;
    let turn = 0;
    for (let k = 0; k < 24; k++) turn = Math.max(turn, Math.abs(((head(pole - k * 8) - head(pole) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI));
    if ((turn * 180) / Math.PI > 20) bad.push(`${p.trackId}: the grid turns ${((turn * 180) / Math.PI).toFixed(0)} degrees`);
  }
  check(`track files: plan check passed, lap within 1 s of the plan's, 24-car grid straight (${looked} of ${RACE_PAIRS.length} pairs here)`, bad.length === 0, bad.join('; '));
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\nAll race schedule checks passed');
