/**
 * Headless checks of a drive's rules as a session overlay (src/lib/sim/session-rules.ts, playtest 4 Dec 2026 #3b and
 * owner decision D5): the player's own settings are the only ones saved, a scheduled race's rules lie over them while
 * entered and racing, and the saved settings in storage are byte for byte the same before and after a scheduled race
 * session in which the rows the race fixes were edited. Edits made outside a race are saved. A scheduled race runs at
 * its circuit's own time of day where it has one (a night race), else midday, on the default track grip.
 *
 * The steps follow LibreCorsaSimulator's: the save is `savePlayerSettings(own)` after every change of the player's own
 * settings, every edit goes through `holdDriveRules`, and the entry's overlay through `scheduledEntryOverlay`.
 *
 *   npx tsx scripts/verify/verify-session-rules.ts
 */
import { scheduledRaceRules } from '../../src/lib/sim/race-entry';
import {
  careerOverlay,
  holdDriveRules,
  overlayAfterOwnEdit,
  SCHEDULED_RACE_GRIP,
  scheduledEntryOverlay,
  scheduledRaceConditions,
  scheduledRaceOverlay,
  scheduledRaceTimeOfDay,
  trialOverlay,
  withRulesOverlay,
  type RulesOverlay,
} from '../../src/lib/sim/session-rules';
import { challengeById } from '../../src/lib/net/weekly-challenge';
import { withTrialRules } from '../../src/lib/sim/race-entry';
import { resolveTimeOfDay, DEFAULT_SESSION_CONDITIONS } from '../../src/lib/sim/weather';
import { DEFAULT_PLAYER_SETTINGS, loadPlayerSettings, savePlayerSettings, type PlayerSettings } from '../../src/lib/settings/player-settings';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

/** This browser's storage, stood in for */
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
} as Storage;
/** Everything saved, as the bytes in storage */
const saved = () => JSON.stringify([...store.entries()].sort(([a], [b]) => a.localeCompare(b)));

const WEEK = '2026-W51';
const week = challengeById(WEEK)!;
const raceRules = () => scheduledRaceOverlay(scheduledRaceRules({ week: WEEK }));

/**
 * The simulator's settings state, as LibreCorsaSimulator keeps it: the player's own (saved on every change), the drive's
 * overlay, and what holds it (a scheduled race's entry, the week's AI race while it runs)
 */
class SimulatorSettings {
  own: PlayerSettings;
  overlay: RulesOverlay | null = null;
  raceKind: 'practice' | 'ai' | 'mp' = 'practice';
  constructor() {
    // Read after mount, then saved by the effect that saves every change
    this.own = loadPlayerSettings();
    savePlayerSettings(this.own);
  }
  get held(): boolean {
    return this.overlay?.source === 'online' || (this.overlay?.source === 'weekly' && this.raceKind === 'ai');
  }
  /** What the game drives on */
  get settings(): PlayerSettings {
    return withRulesOverlay(this.own, this.overlay);
  }
  /** `handleChangeSettings`: an edit through the menus (refused for what a race holds), saved when it changed anything */
  edit(update: (prev: PlayerSettings) => PlayerSettings): void {
    const before = this.own;
    const next = holdDriveRules(before, update(before), null, this.held ? this.overlay : null);
    if (next === before) return;
    this.own = next;
    savePlayerSettings(next);
    // An edit with nothing holding the overlay takes back the fields it changed
    if (!this.held) this.overlay = overlayAfterOwnEdit(this.overlay, before, next);
  }
  /** The race entry's state as the effect sees it */
  entry(entered: boolean): void {
    this.overlay = scheduledEntryOverlay(this.overlay, { entered, inMpRace: this.raceKind === 'mp', inAiRace: this.raceKind === 'ai' }, raceRules);
  }
}

function main(): void {
  // ---- The player's own settings, set as they like them, then saved
  store.clear();
  savePlayerSettings({
    ...DEFAULT_PLAYER_SETTINGS,
    assistPreset: 'assisted',
    realism: 'casual',
    cockpitFovDeg: 70,
    timeOfDayChosen: true,
    conditions: { ...DEFAULT_SESSION_CONDITIONS, weather: 'heavy_rain', timeOfDay: 'golden_hour', timeScale: 4, seed: 7 },
  });
  const sim = new SimulatorSettings();
  const before = saved();
  const ownBefore = sim.own;

  // ---- Entered in the next scheduled race: its rules lie over the player's own, nothing written
  sim.entry(true);
  const s = sim.settings;
  check('entered: the week\'s assists and realism are driven', s.assistPreset === week.assists && s.realism === week.realism, `${s.assistPreset}, ${s.realism}`);
  const c = resolveTimeOfDay(s.conditions, s.timeOfDayChosen, 'night');
  check('entered on a day circuit: midday 14:00 on a dry track, the clock still (D5)', c.weather === 'clear' && c.timeOfDay === 'midday' && c.timeScale === 0 && c.weatherNodes === undefined && c.seed === 1, JSON.stringify(c));
  check('entered: the default grip ("natural"), building up as usual (1x)', c.surfacePreset === 'natural' && c.surfaceTimeScale === 1, `${c.surfacePreset}, ${c.surfaceTimeScale}x`);
  check('entered: the player\'s own settings untouched', sim.own === ownBefore && saved() === before);
  check('entered: the race holds its rules', sim.held);

  // ---- While entered and in the race, every row the race fixes is edited: refused, nothing saved
  const tries: [string, (p: PlayerSettings) => PlayerSettings][] = [
    ['assist preset', (p) => ({ ...p, assistPreset: 'pro' })],
    ['realism', (p) => ({ ...p, realism: 'full' })],
    ['weather', (p) => ({ ...p, conditions: { ...p.conditions, weather: 'light_rain' } })],
    ['time of day', (p) => ({ ...p, conditions: { ...p.conditions, timeOfDay: 'morning' }, timeOfDayChosen: false })],
    ['clock', (p) => ({ ...p, conditions: { ...p.conditions, timeScale: 1 } })],
    ['forecast', (p) => ({ ...p, conditions: { ...p.conditions, weather: 'dynamic', weatherNodes: [] } })],
    ['track grip', (p) => ({ ...p, conditions: { ...p.conditions, surfacePreset: 'saturated' } })],
    ['grip evolution', (p) => ({ ...p, conditions: { ...p.conditions, surfaceTimeScale: 5 } })],
    ['the whole conditions panel at once (as the panel sends them)', (p) => ({ ...p, conditions: { ...sim.settings.conditions, seed: 3 } })],
  ];
  for (const [what, update] of tries) {
    sim.edit(update);
    check(`practice while entered: an edit of the ${what} leaves the save as it was`, saved() === before);
  }
  // The race starts: the same rules put on again (startMpRace), then the race and its results
  sim.raceKind = 'mp';
  sim.overlay = raceRules();
  sim.entry(true);
  for (const [what, update] of tries) sim.edit(update);
  check('racing: the same edits change nothing saved', saved() === before);
  check('racing: still on the race\'s rules', sim.settings.assistPreset === week.assists && sim.settings.conditions.timeOfDay === 'midday');
  // The race server lets go after the flag; the results stay up in the race's session
  sim.entry(false);
  check('results: the race\'s rules stay on through its own session', sim.overlay?.source === 'online');
  for (const [, update] of tries) sim.edit(update);
  // Out of the race: the player's own back, the save the bytes it was
  sim.raceKind = 'practice';
  sim.entry(false);
  check('after: no rules over the player\'s own', sim.overlay === null);
  check('after: the settings driven are the player\'s own', JSON.stringify(sim.settings) === JSON.stringify(ownBefore));
  check('after: saved settings byte-identical to before the race session', saved() === before, `${before.length} bytes`);
  const reloaded = loadPlayerSettings();
  check('after: a reload reads the player\'s own', reloaded.assistPreset === 'assisted' && reloaded.realism === 'casual' && reloaded.conditions.weather === 'heavy_rain' && reloaded.conditions.timeOfDay === 'golden_hour');

  // ---- An edit the race doesn't fix, made during it, is the player's own and saved
  {
    sim.entry(true);
    sim.edit((p) => ({ ...p, cockpitFovDeg: 82 }));
    check('during: a field of view picked in the race is saved', loadPlayerSettings().cockpitFovDeg === 82);
    check('during: and the race\'s rules are still the ones driven', sim.settings.assistPreset === week.assists && sim.settings.realism === week.realism);
    sim.entry(false);
    check('during: the player\'s own rules came through untouched', loadPlayerSettings().assistPreset === 'assisted' && loadPlayerSettings().conditions.weather === 'heavy_rain');
  }

  // ---- Edits outside races persist
  {
    sim.edit((p) => ({ ...p, assistPreset: 'pro', realism: 'full', conditions: { ...p.conditions, weather: 'light_rain' } }));
    const r = loadPlayerSettings();
    check('outside races: assist preset, realism and weather saved', r.assistPreset === 'pro' && r.realism === 'full' && r.conditions.weather === 'light_rain');
    // ... and survive a race session afterwards
    const mid = saved();
    sim.entry(true);
    sim.edit((p) => ({ ...p, assistPreset: 'assisted' }));
    sim.entry(false);
    check('outside races: a race session after them leaves them saved', saved() === mid && loadPlayerSettings().assistPreset === 'pro');
  }

  // ---- The old way, for comparison: the race's rules written into the save, the player's own put back only on leaving
  {
    store.clear();
    const own = { ...DEFAULT_PLAYER_SETTINGS, assistPreset: 'assisted' as const };
    savePlayerSettings(own);
    const old = saved();
    savePlayerSettings(withTrialRules(own, week));
    check('the old way did write the race\'s rules into the save (what this fixes)', saved() !== old);
  }

  // ---- D5: every player the same sky and road, whatever their own
  {
    const a = withRulesOverlay(
      { ...DEFAULT_PLAYER_SETTINGS, timeOfDayChosen: true, conditions: { ...DEFAULT_SESSION_CONDITIONS, weather: 'heavy_rain', timeOfDay: 'golden_hour', timeScale: 4, seed: 7 } },
      raceRules()
    );
    const b = withRulesOverlay(
      { ...DEFAULT_PLAYER_SETTINGS, timeOfDayChosen: false, conditions: { ...DEFAULT_SESSION_CONDITIONS, weather: 'dynamic', timeOfDay: 'night', seed: 99 } },
      raceRules()
    );
    const pick = (x: PlayerSettings, circuit: 'night' | undefined) => {
      const r = resolveTimeOfDay(x.conditions, x.timeOfDayChosen, circuit);
      return JSON.stringify([r.weather, r.timeOfDay, r.timeScale, r.seed, r.weatherNodes ?? null]);
    };
    check('D5: two players with other own conditions race the same ones', pick(a, undefined) === pick(b, 'night'), pick(a, undefined));
    check('D5: the conditions name midday 14:00, a dry track and the default grip', scheduledRaceConditions('midday').timeOfDay === 'midday' && scheduledRaceConditions('midday').weather === 'clear' && scheduledRaceConditions('midday').surfacePreset === SCHEDULED_RACE_GRIP);
    const rules = scheduledRaceRules({ week: WEEK });
    check('D5: the race rules summary says midday, dry, natural grip', rules.timeOfDay === 'midday' && rules.dry && rules.grip === 'natural');
    const night = scheduledRaceOverlay(scheduledRaceRules({ week: WEEK }, Date.now(), 'night'));
    const nightOf = (x: PlayerSettings) => resolveTimeOfDay(withRulesOverlay(x, night).conditions, true, 'night');
    check('night: a circuit raced under lights races at night, for every player', nightOf(a).timeOfDay === 'night' && JSON.stringify(nightOf(a)) === JSON.stringify(nightOf(b)), JSON.stringify(nightOf(a)));
    check('night: the rules say so (badge "Night, 21:30")', scheduledRaceRules({ week: WEEK }, Date.now(), 'night').timeOfDay === 'night');
    check('night: as a fixed-setup week of the time trial picks it (weeklyTimeOfDay)', scheduledRaceTimeOfDay('night') === 'night' && scheduledRaceTimeOfDay(undefined) === 'midday');
    const weekly = withRulesOverlay(DEFAULT_PLAYER_SETTINGS, scheduledRaceOverlay(week, 'weekly'));
    check('D5: the week\'s race against the AI (a scheduled race nobody else entered) runs at midday too', weekly.conditions.timeOfDay === 'midday' && weekly.timeOfDayChosen);
  }

  // ---- The entry's overlay over time
  {
    const cases: [string, RulesOverlay | null, { entered: boolean; inMpRace: boolean; inAiRace: boolean }, RulesOverlay['source'] | null][] = [
      ['not entered, nothing on', null, { entered: false, inMpRace: false, inAiRace: false }, null],
      ['entered in practice', null, { entered: true, inMpRace: false, inAiRace: false }, 'online'],
      ['entered, a time trial on: the race\'s rules take over', trialOverlay(week), { entered: true, inMpRace: false, inAiRace: false }, 'online'],
      ['entered while an AI race runs: its own rules', null, { entered: true, inMpRace: false, inAiRace: true }, null],
      ['entered while a career round runs: the round\'s conditions', careerOverlay({ weather: 'light_rain', timeOfDay: 'dusk' }), { entered: true, inMpRace: false, inAiRace: true }, 'career'],
      ['left the queue in practice: gone', raceRules(), { entered: false, inMpRace: false, inAiRace: false }, null],
      ['the race\'s results after the entry ended: kept', raceRules(), { entered: false, inMpRace: true, inAiRace: false }, 'online'],
      ['a time trial left alone by an entry that never was', trialOverlay(week), { entered: false, inMpRace: false, inAiRace: false }, 'trial'],
    ];
    for (const [name, prev, state, want] of cases) {
      const got = scheduledEntryOverlay(prev, state, raceRules);
      check(`entry: ${name}`, (got?.source ?? null) === want, String(got?.source ?? null));
    }
    const on = raceRules();
    check('entry: the same rules keep the same overlay (no new state each render)', scheduledEntryOverlay(on, { entered: true, inMpRace: false, inAiRace: false }, raceRules) === on);
  }

  // ---- A time trial's overlay is the time trial's settings, as before
  {
    const own: PlayerSettings = { ...DEFAULT_PLAYER_SETTINGS, assistPreset: 'assisted', conditions: { ...DEFAULT_SESSION_CONDITIONS, weather: 'heavy_rain', timeOfDay: 'afternoon' } };
    const viaOverlay = withRulesOverlay(own, trialOverlay(week, { timeOfDay: 'morning' }));
    const viaOld = withTrialRules(own, week, { timeOfDay: 'morning' });
    check('trial: the overlay gives the same settings the old write did', JSON.stringify(viaOverlay) === JSON.stringify(viaOld));
  }

  // ---- Nothing holding the overlay: an edit of a field it set takes that field back
  {
    const own: PlayerSettings = { ...DEFAULT_PLAYER_SETTINGS, conditions: { ...DEFAULT_SESSION_CONDITIONS, weather: 'clear', timeOfDay: 'morning' } };
    const round = careerOverlay({ weather: 'light_rain', timeOfDay: 'dusk' });
    const grip = { ...own, conditions: { ...own.conditions, surfacePreset: 'green' as const } };
    check('free edit: an edit of another field keeps the overlay', overlayAfterOwnEdit(round, own, grip) === round);
    const rain = { ...own, conditions: { ...own.conditions, weather: 'heavy_rain' as const } };
    const left = overlayAfterOwnEdit(round, own, rain);
    check('free edit: the weather picked is the player\'s, the round\'s time stays', left?.conditions?.weather === undefined && left?.conditions?.timeOfDay === 'dusk', JSON.stringify(left));
    const time = { ...rain, conditions: { ...rain.conditions, timeOfDay: 'noon' as const }, timeOfDayChosen: true };
    const gone = overlayAfterOwnEdit(left, rain, time);
    check('free edit: the time picked too: the time and clock are the player\'s', gone?.conditions?.timeOfDay === undefined && gone?.conditions?.timeScale === undefined, JSON.stringify(gone));
    const trial = trialOverlay(week);
    const preset = overlayAfterOwnEdit(trial, own, { ...own, assistPreset: 'pro' });
    check('free edit: a time trial\'s assists taken back after it ended, its realism and dry track kept', preset?.assistPreset === undefined && preset?.realism === week.realism && preset?.conditions?.weather === 'clear');
    const all = overlayAfterOwnEdit(careerOverlay({ weather: 'light_rain', timeOfDay: 'dusk' }), own, { ...own, conditions: { ...own.conditions, weather: 'dynamic', timeOfDay: 'noon', weatherNodes: [], timeScale: 2 } });
    check('free edit: every field taken back: no overlay left', all === null, JSON.stringify(all));
  }

  console.log(failures.length === 0 ? '\nAll session rules checks passed' : `\n${failures.length} failed:\n  ${failures.join('\n  ')}`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main();
