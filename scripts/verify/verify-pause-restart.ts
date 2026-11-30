/**
 * The pause menu's restart of an AI race, headless:
 *
 *   npx tsx scripts/verify/verify-pause-restart.ts
 *
 * 1. The start Restart race says (Standing start / Rolling start) is the one the restart gives: `startAiRace`'s own
 *    default for the setup's start choice
 * 2. The rows waiting for a restart: each setup row is either watched or left out on purpose (the field size restarts
 *    the race at once, qualifying only runs from the title menu), a change shows, a change undone does not
 */
import {
  DEFAULT_RACE_SETUP,
  NEXT_START_RACE_KEYS,
  pendingRaceSetupKeys,
  raceStartKindOf,
  startAiRace,
  type RaceSetup,
} from '../../src/lib/sim/race-setup';
import type { AiRace } from '../../src/lib/sim/ai-race';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

console.log('== The start Restart race says');
{
  /** The start a fake field is given by `startAiRace` with this setup, as the pause menu's restart calls it */
  const startGiven = (setup: RaceSetup): 'standing' | 'rolling' => {
    let standing: boolean | null = null;
    const field = { startRace: (s: boolean) => (standing = s) } as unknown as AiRace;
    startAiRace(field, setup, null);
    return standing ? 'standing' : 'rolling';
  };
  for (const startMode of ['auto', 'standing', 'rolling'] as const) {
    const setup = { ...DEFAULT_RACE_SETUP, startMode };
    check(`${startMode}: the line says what the restart gives`, raceStartKindOf(setup) === startGiven(setup), `${raceStartKindOf(setup)} / ${startGiven(setup)}`);
  }
}

console.log('== Rows waiting for a restart');
{
  const LEFT_OUT = new Set<keyof RaceSetup>(['opponents', 'qualifying']);
  const keys = Object.keys(DEFAULT_RACE_SETUP) as (keyof RaceSetup)[];
  const unaccounted = keys.filter((k) => !LEFT_OUT.has(k) && !(NEXT_START_RACE_KEYS as readonly string[]).includes(k));
  check('Every setup row is watched or left out on purpose', unaccounted.length === 0, unaccounted.join(', '));
  check('Pit stops are watched', (NEXT_START_RACE_KEYS as readonly string[]).includes('pitStops'));
  const base = { ...DEFAULT_RACE_SETUP };
  check('The same setup has nothing waiting', pendingRaceSetupKeys(base, { ...base }).length === 0);
  check('Nothing waits without a race setup on track', pendingRaceSetupKeys(null, base).length === 0 && pendingRaceSetupKeys(undefined, base).length === 0);
  check('A new field size does not wait (it restarts the race at once)', pendingRaceSetupKeys(base, { ...base, opponents: 9 }).length === 0);
  check('Qualifying does not wait (a restart runs none)', pendingRaceSetupKeys(base, { ...base, qualifying: 10 }).length === 0);
  const edited: RaceSetup = { ...base, laps: 10, damage: 'full', startMode: 'rolling', pitStops: 1 };
  const waiting = pendingRaceSetupKeys(base, edited);
  check('Laps, damage, the start and pit stops wait', ['laps', 'damage', 'startMode', 'pitStops'].every((k) => waiting.includes(k as never)) && waiting.length === 4, waiting.join(', '));
  check('A change undone waits no more', pendingRaceSetupKeys(base, { ...edited, laps: base.laps, damage: base.damage, startMode: base.startMode, pitStops: base.pitStops }).length === 0);
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll pause restart checks passed.');
