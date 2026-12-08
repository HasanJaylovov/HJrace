/**
 * What the replay records for its inputs view (#384) and its highlights (#351):
 *   1. The recording: each car's flags (pit lane, gear guessed from the speed, off the track) through the buffer and
 *      back, one value read without building a frame (`field`), a car's throttle, brake and steering trace
 *      (`inputTrace`), and the moments log (`pushEvent`/`events`: repeats of one contact merged, the window and a
 *      flashback cutting it).
 *   2. What drive-session.ts records with: the same car objects filled every frame (`ReplayFramePool`), and the
 *      moments noticed between recorded frames (`ReplayMomentWatch`: a touch paired with the nearest car, the player's
 *      contact counter, wall hits, new best laps, none taken from before the recording).
 *   3. The replay HUD (#384): the followed car's place from the recorded race distances, its gear hidden where it is a
 *      guess, its inputs, and the HUD switch kept with the player's settings.
 *
 * Run: npx tsx scripts/verify/verify-replay-highlights.ts
 */
import assert from 'node:assert/strict';
import {
  REPLAY_FIELD,
  REPLAY_FLAG_GEAR_ESTIMATED,
  REPLAY_FLAG_OFF_TRACK,
  REPLAY_FLAG_PIT,
  ReplayBuffer,
} from '../../src/lib/sim/replay-buffer';
import { nearestCarId, ReplayFramePool, ReplayMomentWatch } from '../../src/lib/sim/replay-record';
import { REPLAY_TRACE_MAX, REPLAY_TRACE_S, replayCarView } from '../../src/lib/sim/replay-view';
import { DEFAULT_PLAYER_SETTINGS, parsePlayerSettings } from '../../src/lib/settings/player-settings';
import type { ReplayCarState } from '../../src/lib/sim/lap-types';

let passed = 0;
function check(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const near = (a: number, b: number, eps: number, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} ≉ ${b} (eps=${eps})`);

const HZ = 20;

/** A car driving down the z axis at `speedKmh`, `lane` m to the side, with inputs that change with the time */
function carAt(id: string, tS: number, lane: number, extra: Partial<ReplayCarState> = {}): ReplayCarState {
  return {
    id,
    x: lane,
    y: 0,
    z: tS * 50,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
    speedKmh: 180,
    steer: Math.sin(tS) * 0.5,
    throttle: (tS * 10) % 1,
    brake: tS % 2 < 1 ? 0 : 0.5,
    gear: 5,
    rpm: 9000,
    s: tS * 50,
    lap: 1,
    ...extra,
  };
}

console.log('\n1. The recording');
{
  check('the pit, guessed-gear and off-track flags come back from the buffer, alone and together', () => {
    const b = new ReplayBuffer({ maxSeconds: 60, hz: HZ });
    b.push(0, [
      carAt('a', 0, 0, { pit: true }),
      carAt('b', 0, 3, { gearEstimated: true }),
      carAt('c', 0, 6, { offTrack: true }),
      carAt('d', 0, 9, { pit: true, gearEstimated: true, offTrack: true }),
      carAt('e', 0, 12),
    ]);
    const f = b.frameAt(0)!;
    const by = new Map(f.cars.map((c) => [c.id, c]));
    assert.equal(by.get('a')!.pit, true);
    assert.equal(by.get('a')!.gearEstimated, undefined);
    assert.equal(by.get('b')!.gearEstimated, true);
    assert.equal(by.get('b')!.pit, undefined);
    assert.equal(by.get('c')!.offTrack, true);
    assert.deepEqual([by.get('d')!.pit, by.get('d')!.gearEstimated, by.get('d')!.offTrack], [true, true, true]);
    assert.deepEqual([by.get('e')!.pit, by.get('e')!.gearEstimated, by.get('e')!.offTrack], [undefined, undefined, undefined]);
    const col = b.columnOf('d');
    assert.equal(b.field(0, col, REPLAY_FIELD.flags), REPLAY_FLAG_PIT | REPLAY_FLAG_GEAR_ESTIMATED | REPLAY_FLAG_OFF_TRACK);
  });

  check('push records only the first `count` cars of the array it is given', () => {
    const b = new ReplayBuffer({ maxSeconds: 60, hz: HZ });
    const cars = [carAt('a', 0, 0), carAt('b', 0, 3), carAt('stale', 0, 6)];
    b.push(0, cars, 2);
    assert.deepEqual(b.frameAt(0)!.cars.map((c) => c.id).sort(), ['a', 'b']);
    assert.equal(b.columnOf('stale'), -1);
  });

  check('field reads a value as stored, NaN where the car was not recorded; columnOf/columnId/indexAt agree', () => {
    const b = new ReplayBuffer({ maxSeconds: 60, hz: HZ });
    for (let f = 0; f < 40; f++) {
      const t = f / HZ;
      b.push(t, f < 20 ? [carAt('a', t, 0), carAt('b', t, 3)] : [carAt('a', t, 0)]);
    }
    const ca = b.columnOf('a');
    const cb = b.columnOf('b');
    assert.equal(b.columnId(ca), 'a');
    assert.equal(b.columnId(cb), 'b');
    assert.equal(b.columnOf('nobody'), -1);
    near(b.field(10, ca, REPLAY_FIELD.z), (10 / HZ) * 50, 1e-3, 'z');
    near(b.field(10, cb, REPLAY_FIELD.x), 3, 1e-6, 'x');
    assert.ok(Number.isNaN(b.field(30, cb, REPLAY_FIELD.x)), 'b left at frame 20');
    assert.ok(Number.isNaN(b.field(10, 99, REPLAY_FIELD.x)), 'no such column');
    assert.equal(b.indexAt(-5), 0);
    assert.equal(b.indexAt(1e9), 39);
    assert.equal(b.indexAt(10 / HZ + 0.01), 10);
    near(b.timeAt(10), 10 / HZ, 1e-9, 'timeAt');
  });

  check('inputTrace gives a car’s throttle, brake and steering up to a time, newest kept, nothing past it', () => {
    const b = new ReplayBuffer({ maxSeconds: 120, hz: HZ });
    for (let f = 0; f <= 60 * HZ; f++) {
      const t = f / HZ;
      b.push(t, [carAt('a', t, 0), carAt('b', t, 3)]);
    }
    const out = new Float32Array(4 * 200);
    const n = b.inputTrace('a', 30, 3, out);
    assert.ok(n >= 3 * HZ - 1 && n <= 3 * HZ + 1, `about 3 s of samples, got ${n}`);
    // The last sample is the frame at 30 s, the first about 3 s before it
    const ref = carAt('a', 30, 0);
    near(out[(n - 1) * 4], 0, 1e-6, 'age of the newest');
    near(out[(n - 1) * 4 + 1], ref.throttle, 1e-5, 'throttle');
    near(out[(n - 1) * 4 + 2], ref.brake, 1e-6, 'brake');
    near(out[(n - 1) * 4 + 3], ref.steer, 1e-6, 'steer');
    assert.ok(out[0] < 3 && out[0] > 3 - 2 / HZ, `age of the oldest ${out[0]}`);
    // A short out keeps the newest samples
    const small = new Float32Array(4 * 10);
    const m = b.inputTrace('a', 30, 3, small);
    assert.equal(m, 10);
    near(small[(m - 1) * 4 + 3], ref.steer, 1e-6, 'newest kept');
    near(small[0 * 4 + 3], carAt('a', 30 - 9 / HZ, 0).steer, 1e-5, 'oldest of the ten');
    near(small[0], 9 / HZ, 1e-4, 'its age');
    assert.equal(b.inputTrace('nobody', 30, 3, out), 0);
  });

  check('repeats of one contact within a second are one moment with the harder closing speed', () => {
    const b = new ReplayBuffer({ maxSeconds: 60, hz: HZ });
    for (let f = 0; f <= 20 * HZ; f++) b.push(f / HZ, [carAt('a', f / HZ, 0), carAt('b', f / HZ, 3)]);
    b.pushEvent(5, 'contact', 'a', 'b', 2);
    b.pushEvent(5.3, 'contact', 'b', 'a', 4); // the other car's view of it
    b.pushEvent(5.6, 'contact', 'a', 'b', 1);
    b.pushEvent(5.7, 'wall', 'a', undefined, 6);
    b.pushEvent(5.9, 'wall', 'a', undefined, 2);
    b.pushEvent(8, 'contact', 'a', 'b', 3); // later: a new moment
    b.pushEvent(9, 'best', 'a', undefined, 91000);
    b.pushEvent(9.05, 'best', 'a', undefined, 90500); // never merged
    const ev = b.events();
    assert.deepEqual(
      ev.map((e) => [e.kind, e.a, e.b ?? '', e.value]),
      [
        ['contact', 'a', 'b', 4],
        ['wall', 'a', '', 6],
        ['contact', 'a', 'b', 3],
        ['best', 'a', '', 91000],
        ['best', 'a', '', 90500],
      ],
    );
  });

  check('moments leave with the window, and a flashback cuts the ones after it', () => {
    const b = new ReplayBuffer({ maxSeconds: 10, hz: HZ });
    for (let f = 0; f <= 8 * HZ; f++) b.push(f / HZ, [carAt('a', f / HZ, 0)]);
    b.pushEvent(2, 'wall', 'a', undefined, 5);
    b.pushEvent(7, 'wall', 'a', undefined, 5);
    for (let f = 8 * HZ + 1; f <= 15 * HZ; f++) b.push(f / HZ, [carAt('a', f / HZ, 0)]);
    assert.deepEqual(b.events().map((e) => e.tS), [7], 'the 2 s hit scrolled out of the 10 s window');
    b.pushEvent(14, 'wall', 'a', undefined, 5);
    b.truncateAfter(10);
    assert.deepEqual(b.events().map((e) => e.tS), [7]);
    b.clear();
    assert.equal(b.events().length, 0);
  });
}

console.log('\n2. What drive-session records with');
{
  check('the frame pool hands back the same objects each frame, its optional values cleared', () => {
    const pool = new ReplayFramePool();
    pool.begin();
    const a1 = pool.next('a');
    a1.pit = true;
    a1.distM = 120;
    a1.gearEstimated = true;
    a1.offTrack = true;
    a1.outLap = true;
    const b1 = pool.next('b');
    assert.equal(pool.count, 2);
    pool.begin();
    const a2 = pool.next('c');
    assert.equal(a2, a1, 'the same object');
    assert.equal(a2.id, 'c');
    assert.deepEqual([a2.pit, a2.distM, a2.gearEstimated, a2.offTrack, a2.outLap, a2.s, a2.lap], [undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
    assert.equal(pool.count, 1);
    assert.equal(pool.cars[1], b1, 'the unused one is still there for the next frame');
    // The buffer records only the frame's cars
    const buf = new ReplayBuffer({ maxSeconds: 10, hz: HZ });
    a2.x = 1;
    buf.push(0, pool.cars, pool.count);
    assert.deepEqual(buf.frameAt(0)!.cars.map((c) => c.id), ['c']);
  });

  check('the first contact counter, wall hit and best lap seen are taken as they are, not as moments', () => {
    const w = new ReplayMomentWatch();
    assert.equal(w.playerContact(undefined), false);
    assert.equal(w.playerContact(4), false, 'first seen');
    assert.equal(w.playerContact(4), false);
    assert.equal(w.playerContact(5), true);
    assert.equal(w.wallHit(1000, 8), false, 'first seen');
    assert.equal(w.wallHit(2000, 8), true);
    assert.equal(w.wallHit(2000, 8), false, 'the same hit');
    assert.equal(w.wallHit(3000, 1), false, 'a brush');
    assert.equal(w.bestLap('a', 91000), false, 'first seen');
    assert.equal(w.bestLap('a', 92000), false);
    assert.equal(w.bestLap('a', 90000), true);
    assert.equal(w.bestLap('b', null), false, 'first seen, no lap yet');
    assert.equal(w.bestLap('b', 95000), true, 'its first lap after the recording began');
    w.reset();
    assert.equal(w.bestLap('a', 80000), false, 'after a reset the first seen is taken as it is');
    assert.equal(w.playerContact(9), false);
  });

  check('a touch the AI field reports for one car is paired with the nearest car within 7 m, once per frame', () => {
    const w = new ReplayMomentWatch();
    const buf = new ReplayBuffer({ maxSeconds: 10, hz: HZ });
    const cars = [carAt('a', 1, 0), carAt('b', 1, 2), carAt('c', 1, 5), carAt('far', 1, 40)];
    buf.push(1, cars);
    w.noteTouch('a');
    w.noteTouch('a');
    w.noteTouch('far');
    w.flushTouches(cars, cars.length, buf, 1);
    assert.deepEqual(buf.events().map((e) => [e.a, e.b]), [['a', 'b']], 'far has nobody within 7 m');
    w.flushTouches(cars, cars.length, buf, 1.05);
    assert.equal(buf.events().length, 1, 'touches are cleared once written');
    assert.equal(nearestCarId(cars, cars.length, cars[2]), 'b');
    assert.equal(nearestCarId(cars, 1, cars[0]), undefined, 'only the frame’s cars count');
  });
}

console.log('\n3. The replay HUD');
{
  check('the followed car’s place counts the frame’s cars with a race distance; none outside a race', () => {
    const cars = [
      carAt('player', 10, 0, { distM: 500 }),
      carAt('p1', 10, 3, { distM: 900 }),
      carAt('p2', 10, 6, { distM: 300 }),
      carAt('p3', 10, 9, { distM: 700, pit: true }),
    ];
    const trace = new Float32Array(4 * REPLAY_TRACE_MAX);
    const v = replayCarView({ t: 10, cars }, 'player', trace, 0)!;
    assert.deepEqual([v.position, v.of], [3, 4]);
    assert.deepEqual([replayCarView({ t: 10, cars }, 'p1', trace, 0)!.position, replayCarView({ t: 10, cars }, 'p3', trace, 0)!.pit], [1, true]);
    const practice = replayCarView({ t: 10, cars: [carAt('player', 10, 0), carAt('ai', 10, 3)] }, 'player', trace, 0)!;
    assert.equal(practice.position, null);
    assert.equal(replayCarView({ t: 10, cars }, 'nobody', trace, 0), null);
  });

  check('a guessed gear (a remote player’s) is not shown; the inputs are, clamped', () => {
    const trace = new Float32Array(4 * REPLAY_TRACE_MAX);
    const remote = replayCarView({ t: 1, cars: [carAt('r', 1, 0, { gearEstimated: true, throttle: 1.4, brake: -0.2, steer: -3 })] }, 'r', trace, 0)!;
    assert.deepEqual([remote.gear, remote.rpm], [null, null]);
    assert.deepEqual([remote.throttle, remote.brake, remote.steer], [1, 0, -1]);
    const own = replayCarView({ t: 1, cars: [carAt('player', 1, 0, { gear: -1 })] }, 'player', trace, 0)!;
    assert.deepEqual([own.gear, own.rpm], [-1, 9000]);
  });

  check('the HUD’s trace holds the recording’s rate over its seconds, and its switch is kept with the settings', () => {
    assert.ok(REPLAY_TRACE_MAX >= REPLAY_TRACE_S * HZ, 'room for every frame of the trace');
    assert.equal(DEFAULT_PLAYER_SETTINGS.hud.replayHud, true, 'on by default');
    const off = parsePlayerSettings({ ...DEFAULT_PLAYER_SETTINGS, hud: { ...DEFAULT_PLAYER_SETTINGS.hud, replayHud: false } });
    assert.equal(off.hud.replayHud, false);
    const older = parsePlayerSettings({ ...DEFAULT_PLAYER_SETTINGS, hud: { ...DEFAULT_PLAYER_SETTINGS.hud, replayHud: undefined } });
    assert.equal(older.hud.replayHud, true, 'a save from before the switch gets the default');
  });
}

console.log(`\nAll ${passed} replay highlight checks passed.`);
