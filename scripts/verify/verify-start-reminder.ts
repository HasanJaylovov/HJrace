/**
 * The multiplayer start reminder (`start-reminder.ts`, issue #222):
 *   npx tsx scripts/verify/verify-start-reminder.ts
 *
 * Driven at 60 frames a second towards a start: the reminder comes once, as the clock passes 30 s, and stays up about
 * 8 s. A player who first sees the start with under 30 s left gets none, nor does a frame that finds the clock well
 * past 30 s after the tab was away. A start time stamped again on a reconnect never brings it back, while the next
 * race, or a new qualifying session, arms it again. Losing the start (left the race, the host skipped or aborted
 * qualifying, the grid formed) clears it. The launch tip follows the session's own call on a manual start.
 */
import {
  scheduledStartKey,
  START_REMINDER_LATE_S,
  START_REMINDER_S,
  START_REMINDER_SHOWN_S,
  startLaunch,
  startReminderDue,
  StartReminderWatch,
  type StartReminderFrame,
} from '../../src/lib/sim/start-reminder';
import { raceSlot, DEFAULT_RACE_SLOT_S, RACE_COUNTDOWN_MS, RACE_JOIN_CUTOFF_MS, START_GRID_MS } from '../../src/lib/net/race-schedule';
import { GridCallWatch, startView, type StartNotice } from '../../src/lib/sim/start-reminder';
import { ROOM_GRID_MS, roomStartCountdownMs } from '../../src/lib/sim/multiplayer-sync';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};
const FRAME_S = 1 / 60;

/** Runs a watch from `fromS` to `toS` seconds before the lights, frame by frame; the seconds left of each reminder, and how long it was up */
function run(watch: StartReminderWatch, key: string | null, fromS: number, toS: number, stepS = FRAME_S) {
  const reminders: number[] = [];
  let shownS = 0;
  let last: StartReminderFrame = { remind: false, showing: false };
  for (let left = fromS; left >= toS; left -= stepS) {
    last = watch.update(key, left);
    if (last.remind) reminders.push(left);
    if (last.showing) shownS += stepS;
  }
  return { reminders, shownS, last };
}

console.log('== The pure call');
check('due as the clock passes 30 s', startReminderDue(30.01, 29.99));
check('due on the frame that lands on 30 s', startReminderDue(30.02, START_REMINDER_S));
check('not due above 30 s', !startReminderDue(31, 30.5));
check('not due on the first sight of the start, even at 30 s', !startReminderDue(null, 29.99));
check('not due once the clock is already under 30 s', !startReminderDue(29, 28.98));
check(`not due on a frame that finds the clock over ${START_REMINDER_LATE_S} s past 30 s`, !startReminderDue(45, 30 - START_REMINDER_LATE_S - 0.01));
check('due on a long frame that lands just past 30 s', startReminderDue(31.2, 28.4));

console.log('\n== A player waiting from 2 minutes out');
{
  const w = new StartReminderWatch();
  const { reminders, shownS, last } = run(w, 'race:1', 120, 0.5);
  check('one reminder', reminders.length === 1, `${reminders.length}`);
  check('at 30 s', reminders.length === 1 && Math.abs(reminders[0] - START_REMINDER_S) < 2 * FRAME_S, reminders.map((r) => r.toFixed(3)).join(', '));
  check(`up for about ${START_REMINDER_SHOWN_S} s`, Math.abs(shownS - START_REMINDER_SHOWN_S) < 0.1, `${shownS.toFixed(2)} s`);
  check('gone by the last seconds', !last.showing);
}

console.log('\n== Joined late');
{
  const w = new StartReminderWatch();
  const { reminders, shownS } = run(w, 'race:1', 29.5, 0.5);
  check('joined with 29.5 s left: no reminder', reminders.length === 0 && shownS === 0);
  const w2 = new StartReminderWatch();
  check('joined at exactly 30 s: no reminder', run(w2, 'race:1', 30, 0.5).reminders.length === 0);
  const w3 = new StartReminderWatch();
  check('joined at 30.5 s: the reminder comes', run(w3, 'race:1', 30.5, 0.5).reminders.length === 1);
}

console.log('\n== The tab was away');
{
  const w = new StartReminderWatch();
  w.update('race:1', 45);
  // Back after 33 s in the background: the clock reads 12 s
  const back = w.update('race:1', 12);
  const rest = run(w, 'race:1', 12 - FRAME_S, 0.5);
  check('back with 12 s left: no "30 s" reminder', !back.remind && !back.showing && rest.reminders.length === 0);
  const w2 = new StartReminderWatch();
  w2.update('race:1', 31);
  check('a 2 s hitch across 30 s still reminds', w2.update('race:1', 29).remind);
}

console.log('\n== A reconnect stamps the start again');
{
  const w = new StartReminderWatch();
  // The welcome moves the start by a fraction of a second either way around 30 s, more than once
  const steps = [31, 30.2, 29.9, 30.4, 29.7, 31.5, 29.2, 28];
  const reminders = steps.filter((s) => w.update('race:1', s).remind).length;
  check('jitter around 30 s reminds once', reminders === 1, `${reminders}`);
  const slot = raceSlot(1_500_000, DEFAULT_RACE_SLOT_S).startsMs;
  check('the trip a reconnect adds keeps the start\'s key', scheduledStartKey(slot) === scheduledStartKey(slot + 450) && scheduledStartKey(slot) === scheduledStartKey(slot - 450));
  check('the next race has another key', scheduledStartKey(slot) !== scheduledStartKey(slot + DEFAULT_RACE_SLOT_S * 1000));
}

console.log('\n== Two races in a row');
{
  const w = new StartReminderWatch();
  const first = run(w, scheduledStartKey(0), 60, 0.5);
  // The race runs: no start to wait for
  const between = w.update(null, null);
  const second = run(w, scheduledStartKey(DEFAULT_RACE_SLOT_S * 1000), 60, 0.5);
  check('each race reminds once', first.reminders.length === 1 && second.reminders.length === 1 && !between.showing);
  // Straight from one start to the next with no frame between (the key changes under it)
  const w2 = new StartReminderWatch();
  run(w2, 'quali:a', 40, 31);
  const next = run(w2, 'quali:b', 40, 0.5);
  check('a new qualifying session arms it again', next.reminders.length === 1);
}

console.log('\n== The start goes away');
{
  const w = new StartReminderWatch();
  run(w, 'quali:a', 40, 28);
  const skipped = w.update(null, null);
  check('the host starts the race now (or aborts, or the grid forms): the reminder is gone', !skipped.remind && !skipped.showing);
  // The same session would not come back, but if its key did, the clock under 30 s is a first sight again
  check('back under 30 s after that: no second reminder', run(w, 'quali:a', 27, 0.5).reminders.length === 0);
  const w2 = new StartReminderWatch();
  run(w2, 'race:1', 40, 29);
  check('a non-finite clock clears it', !w2.update('race:1', Number.NaN).showing && !w2.update('race:1', 28).showing);
}

console.log('\n== The launch tip');
const own = { ownLaunch: 'manual' as const, autoGearbox: false };
check('scheduled race, own Launch manual: manual', startLaunch(own) === 'manual');
check('scheduled race, own Launch assisted: assisted', startLaunch({ ...own, ownLaunch: 'assisted' }) === 'assisted');
check('scheduled race, automatic gearbox: assisted', startLaunch({ ...own, autoGearbox: true }) === 'assisted');
check('room Launch manual beats own assisted', startLaunch({ ownLaunch: 'assisted', autoGearbox: false, manualStart: true, startType: 'standing' }) === 'manual');
check('room Launch assisted beats own manual', startLaunch({ ...own, manualStart: false, startType: 'standing' }) === 'assisted');
check('room Launch manual, automatic gearbox: assisted', startLaunch({ ...own, autoGearbox: true, manualStart: true }) === 'assisted');
check('rolling start: rolling, whatever the gearbox', startLaunch({ ...own, autoGearbox: true, startType: 'rolling' }) === 'rolling');

console.log('\n== The grid phase');
check('scheduled races and rooms put everyone on the grid 30 s before the lights', START_GRID_MS === 30_000 && RACE_COUNTDOWN_MS === START_GRID_MS && ROOM_GRID_MS === START_GRID_MS && roomStartCountdownMs('standing') === START_GRID_MS && roomStartCountdownMs(undefined) === START_GRID_MS);
check('a rolling start keeps its short countdown', roomStartCountdownMs('rolling') === 6_000);
check('entries to a scheduled race close before its grid forms', RACE_JOIN_CUTOFF_MS > RACE_COUNTDOWN_MS);

console.log('\n== What the HUD shows, one message at a time');
const notice = (n: Partial<StartNotice>): StartNotice => ({ leftS: 25, clock: false, grid: true, launch: 'manual', penalties: true, ...n });
const waiting = notice({ leftS: 95, clock: true, grid: false });
const before = { lightsPhase: true, launchCue: false };
const driving = { lightsPhase: false, launchCue: false };
const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);
check('waiting for a scheduled race\'s grid: the clock only', same(startView(waiting, driving), { clock: true, tip: null, throttle: false }));
check('the clock never reads 0:00 with no grid formed', !startView({ ...waiting, leftS: 0 }, driving).clock);
check('on the grid, manual start: its tip, not the throttle cue, and no clock', same(startView(notice({}), before), { clock: false, tip: 'manual', throttle: false }));
check('on the grid, rolling start: the speed tip', startView(notice({ launch: 'rolling' }), before).tip === 'rolling');
check('on the grid, assisted start: the throttle cue it always had', same(startView(notice({ launch: 'assisted' }), before), { clock: false, tip: null, throttle: true }));
check('the lights on a manual start: the checklist only', same(startView(notice({ leftS: 0 }), { lightsPhase: true, launchCue: true }), { clock: false, tip: null, throttle: false }));
check('an AI race with no grid before its lights: the throttle cue, as before', same(startView(undefined, before), { clock: false, tip: null, throttle: true }));
check('an AI race\'s grid after qualifying, manual start: its tip', startView(notice({ leftS: 7 }), before).tip === 'manual');
check('a guest of an older host (a 6 s countdown) still gets the tip', startView(notice({ leftS: 6 }), before).tip === 'manual');
check('driving with no start coming: nothing', same(startView(undefined, driving), { clock: false, tip: null, throttle: false }));
let one = true;
for (const n of [undefined, waiting, notice({}), notice({ launch: 'rolling' }), notice({ launch: 'assisted' }), notice({ penalties: false })]) {
  for (const lightsPhase of [false, true]) {
    for (const launchCue of [false, true]) {
      const v = startView(n, { lightsPhase, launchCue });
      if ([v.clock, v.tip !== null, v.throttle].filter(Boolean).length > 1) one = false;
    }
  }
}
check('never two start messages at once', one);

console.log('\n== The pip as the grid forms');
{
  const w = new GridCallWatch();
  const calls = ['race7', 'race7', 'race7'].map((id) => w.update(id));
  check('once as the player is put on the grid', calls.join() === 'true,false,false');
  check('not again for the same race after the lights', !w.update(null) && !w.update('race7'));
  check('a restart (another race) has its own', w.update('race8'));
  check('none without a grid', !new GridCallWatch().update(null));
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll start reminder checks passed.');
