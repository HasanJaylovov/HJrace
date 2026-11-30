/**
 * The pause menu's restart of an AI race, headless:
 *
 *   npx tsx scripts/verify/verify-pause-restart.ts
 *
 * 1. The start Restart race says (Standing start / Rolling start) is the one the restart gives: `startAiRace`'s own
 *    default for the setup's start choice
 */
import { DEFAULT_RACE_SETUP, raceStartKindOf, startAiRace, type RaceSetup } from '../../src/lib/sim/race-setup';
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

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll pause restart checks passed.');
