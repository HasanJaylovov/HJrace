/**
 * A steering wheel's car in the simulation worker, in lockstep with the page's frames (`sim-runtime.ts`), checked
 * without a worker: the worker's side in this process behind the same messages (`loopbackTransport`).
 *
 *   npx tsx scripts/verify/verify-wheel-sim-worker.ts
 *
 * The boards must not move: for the same wheel's controls, frame by frame, the worker's car is the car the page steps
 * itself (`?sim=main`), to the bit, for every car model, a timed lap and an AI race. A late frame: the worker runs the
 * car on meanwhile, and the late frame steps only what is left of its time.
 */
import '../lib/needs-rise';
import { setLc26OnRigidBody } from '../../src/lib/cars/lc26-engine';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { AiOpponentField, aiDriversFor } from '../../src/lib/sim/ai-opponents';
import { createSimHost, loopbackTransport } from '../../src/lib/sim/runtime/sim-host';
import { SIM_TICK_S } from '../../src/lib/sim/runtime/sim-protocol';
import { WorkerAiField } from '../../src/lib/sim/runtime/worker-ai-field';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { TrackEnvironment } from '../../src/lib/sim/track-environment';
import { DEFAULT_SESSION_CONDITIONS } from '../../src/lib/sim/weather';
import { getActiveTrackData } from '../../src/lib/track-data';
import type { ControlInputs, VehicleModelId } from '../../src/types/f1';
import { loadGlbGeometry } from '../lib/glb-geometry';
import * as THREE from 'three';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};

const track = getActiveTrackData(1200);
const L = track.totalLengthM;

/** The game's set-up of a new car (drive-session's createCar, shortened) */
function setUp(car: SimulatorCar, flying: boolean, autoGearbox = true): void {
  car.aiAutopilot = false;
  car.assistPreset = 'semi_pro';
  car.gamepadAssistEnabled = false;
  car.autoGearbox = autoGearbox;
  car.aeroPreset = 'balanced';
  car.tireCompound = 'medium';
  car.resetToStartGrid(flying);
}

/**
 * The page's frame times: 60 Hz with a little jitter, a slow frame now and then and a hitch every few seconds (the
 * page steps whatever time a frame took, so the worker must too)
 */
const frameDt = (f: number) => (f % 293 === 140 ? 0.071 : f % 61 === 30 ? 0.034 : 1 / 60 + (((f * 7919) % 13) - 6) * 0.0004);

/** A wheel's rim as the game reads it: 16-bit steps, `steerRim` (straight to the rack) */
const rim = (x: number) => Math.round(Math.max(-1, Math.min(1, x)) * 32767) / 32767;
const BASE: ControlInputs = { throttle: 0, brake: 0, steerLeft: 0, steerRight: 0, manualOverride: false, toggleXMode: false, shiftUp: false, shiftDown: false, clutchBound: true };

/** Open loop: a launch on the clutch, rim flicks and sweeps, paddles, a neutral, a mode and an overtake press */
function scripted(f: number, t: number): ControlInputs {
  const flick = f % 180 < 6 ? 0.6 * Math.sign(Math.sin(f)) : 0;
  return {
    ...BASE,
    throttle: t < 4 ? 1 : t < 4.6 ? 0.1 : 0.85,
    brake: t >= 4 && t < 4.6 ? 0.7 : 0,
    clutch: t < 0.4 ? 1 - t / 0.4 : 0,
    analogSteer: rim(0.05 * Math.sin(t * 1.3) + flick),
    steerRim: true,
    shiftUp: f === 140 || f === 260 || f === 330,
    shiftDown: f === 300,
    neutral: f === 420,
    toggleXMode: f === 200,
    overtake: f === 380,
  };
}

/** Closed loop, as a driver would: the rim towards the line ahead, the pedals for the corner's speed */
const sampleAt = (s: number) => track.samples[Math.floor(((((s % L) + L) % L) / L) * track.samples.length) % track.samples.length];
const _fwd = new THREE.Vector3();
function driver(c: SimulatorCar): ControlInputs {
  const v = Math.max(5, c.vxMs);
  const s = c.sMeters;
  const look = sampleAt(s + 6 + v * 0.35);
  const target = look.racingLinePos ?? look.position;
  const p = c.worldPosition;
  _fwd.set(0, 0, 1).applyQuaternion(c.worldQuaternion);
  let err = Math.atan2(target.x - p.x, target.z - p.z) - Math.atan2(_fwd.x, _fwd.z);
  while (err > Math.PI) err -= 2 * Math.PI;
  while (err < -Math.PI) err += 2 * Math.PI;
  let limit = Infinity;
  for (let d = 0; d < 160; d += 8) limit = Math.min(limit, sampleAt(s + d).brakeLimitKmh ?? sampleAt(s + d).optimalSpeedKmh);
  const errKmh = Math.min(limit, sampleAt(s).optimalSpeedKmh) * 0.78 - v * 3.6;
  return {
    ...BASE,
    analogSteer: rim(-err * 2.2),
    steerRim: true,
    throttle: Math.max(0, Math.min(1, errKmh / 15)),
    brake: Math.max(0, Math.min(1, -errKmh / 25)),
  };
}

const poseOf = (car: SimulatorCar) => [
  car.worldPosition.x,
  car.worldPosition.y,
  car.worldPosition.z,
  car.worldQuaternion.x,
  car.worldQuaternion.y,
  car.worldQuaternion.z,
  car.worldQuaternion.w,
  car.vxMs,
  car.vyMs,
  car.yawRateRadS,
  car.telemetry.rpm,
  car.telemetry.gear,
  car.telemetry.currentLapTimeMs,
  car.telemetry.ffbTorqueNorm ?? Number.NaN,
  ...car.wheels.map((w) => w.spinVel),
];
const worstDifference = (a: number[], b: number[]) => a.reduce((worst, v, i) => Math.max(worst, Number.isNaN(v) && Number.isNaN(b[i]) ? 0 : Math.abs(v - b[i])), 0);

/** The worker's side of a wheel's car: the stand-in the page drives, in lockstep */
interface Rig {
  host: ReturnType<typeof createSimHost>;
  loop: ReturnType<typeof loopbackTransport>;
  car: SimulatorCar;
}
function rig(vehicle: VehicleModelId, flying: boolean, autoGearbox = true, root: THREE.Object3D | null = null): Rig {
  const loop = loopbackTransport();
  const host = createSimHost(loop.transport, loop.wallNowMs);
  host.lockstep = true;
  const car = host.adopt(vehicleModelSpec(vehicle).createSim(track, root), vehicle, root ?? undefined);
  setUp(car, flying, autoGearbox);
  // The simulation takes the car over before it moves
  host.endFrame(true);
  return { host, loop, car };
}
/** One frame of the game in the worker: the frame's time passes, its controls step the car, the frame ends */
function frame(r: Rig, dt: number, inputs: ControlInputs): void {
  r.loop.advance(dt);
  r.car.step(dt, inputs);
  r.host.endFrame(true);
}

// ------------------------------------------------------------------------------------------------------------------
console.log('== Every car model: the same wheel controls, frame by frame, on the page and in the worker');
const MODELS: [string, VehicleModelId, boolean][] = [
  ['LC26', 'lc26', false],
  ['LC26 (rigid-body)', 'lc26', true],
  ['LC25 Prototype', 'lc25', false],
  ['f12026-car', 'f12026-car', false],
  ['AMG GT3', 'amg-gt3', false],
  ['MTR 496R', 'mtr-496r', false],
  ['LC-LMDH', 'lc-lmdh', false],
  ['Nissan R33 JGTC', 'nissan-r33-jgtc', false],
  ['Nissan R32 JTCC', 'nissan-r32-jtcc', false],
  ['BMW M1 Procar', 'bmw-m1-procar', false],
  ['VW Scirocco GTX 16V', 'vw-scirocco-gtx', false],
  ['Chaparral 2D', 'chaparral-2d', false],
  ['Chaparral 2D 1967', 'chaparral-2d-67', false],
  ['Porsche 934 Turbo RSR', 'porsche-934-rsr', false],
  ['F1 2007', 'f1-2007', false],
  ['BMW M6 GT3', 'bmw-m6-gt3', false],
  ['KA100 Kart', 'ka100', false],
  ['Liana', 'liana', false],
];
MODELS.forEach(([name, vehicle, rigid], i) => {
  setLc26OnRigidBody(rigid);
  // Every other car on the paddles
  const auto = i % 2 === 0;
  const r = rig(vehicle, false, auto);
  const sim = r.loop.runtime.simulatedCar!;
  const page = vehicleModelSpec(vehicle).createSim(track, null);
  setUp(page, false, auto);
  let t = 0;
  let worstAlong = 0;
  for (let f = 0; f < 480; f++) {
    const dt = frameDt(f);
    t += dt;
    const inputs = scripted(f, t);
    page.step(dt, inputs);
    frame(r, dt, inputs);
    if (f % 60 === 59) worstAlong = Math.max(worstAlong, worstDifference(poseOf(sim), poseOf(page)));
  }
  const worst = Math.max(worstAlong, worstDifference(poseOf(sim), poseOf(page)));
  check(
    `${name}: the worker's car is the page's, to the bit${auto ? '' : ' (paddles)'}`,
    worst === 0 && r.loop.runtime.inLockstep && r.host.remote,
    worst === 0 ? `${t.toFixed(1)} s, ${(sim.vxMs * 3.6).toFixed(0)} km/h, gear ${sim.telemetry.gear}` : `largest difference ${worst.toExponential(2)}`
  );
});
setLc26OnRigidBody(false);

// ------------------------------------------------------------------------------------------------------------------
console.log('\n== A timed lap: page against worker');
for (const [name, vehicle] of [
  ['f12026-car', 'f12026-car'],
  ['AMG GT3', 'amg-gt3'],
] as const) {
  // The lap on the page, the driver's controls kept, frame by frame
  const page = vehicleModelSpec(vehicle).createSim(track, null);
  setUp(page, true);
  const recorded: { dt: number; inputs: ControlInputs }[] = [];
  const pageLaps: (number | null)[] = [];
  const startLaps = page.telemetry.lapCount;
  for (let f = 0; f < 60 * 240 && page.telemetry.lapCount < startLaps + 2; f++) {
    const dt = frameDt(f);
    const inputs = driver(page);
    recorded.push({ dt, inputs });
    page.step(dt, inputs);
    if (pageLaps.length < page.telemetry.lapCount - startLaps) pageLaps.push(page.telemetry.lastLapTimeMs);
  }

  // The same controls to the worker's car
  const r = rig(vehicle, true);
  const workerLaps: (number | null)[] = [];
  let pageRead = true;
  for (const { dt, inputs } of recorded) {
    frame(r, dt, inputs);
    // What the page reads (and submits) is the worker's lap
    const t = r.car.telemetry;
    if (workerLaps.length < t.lapCount - startLaps) {
      workerLaps.push(t.lastLapTimeMs);
      pageRead &&= t.lastLapValid === page.telemetry.lastLapValid || workerLaps.length < pageLaps.length;
    }
  }
  const sim = r.loop.runtime.simulatedCar!;
  const worst = worstDifference(poseOf(sim), poseOf(page));
  check(`${name}: a flying lap and the next, on the driver's wheel: the same car to the bit`, worst === 0, `${recorded.length} frames, largest difference ${worst}`);
  const fmt = (ms: number | null) => (ms === null ? '—' : `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`);
  check(
    `${name}: the lap times the page reads are the page's own`,
    pageLaps.length >= 1 && pageLaps.every((v) => v !== null) && JSON.stringify(workerLaps) === JSON.stringify(pageLaps) && pageRead,
    `${pageLaps.map(fmt).join(', ')} (page) / ${workerLaps.map(fmt).join(', ')} (worker), valid ${page.telemetry.lastLapValid}`
  );
}

// ------------------------------------------------------------------------------------------------------------------
console.log('\n== An AI race on the wheel: the page\'s race against the worker\'s, frame by frame');
{
  const vehicle: VehicleModelId = 'amg-gt3';
  const OPPONENTS = 3;
  const SKILL = 80;
  const SEED = 4242;
  const conditions = { ...DEFAULT_SESSION_CONDITIONS, weather: 'clear' as const };
  const root = loadGlbGeometry(`public${track.meshUrl}`);
  const setUpRace = (field: { raceLaps: number; gridOrder: string; playerGrid: string; damageLevel: string; aggressionAdd: number }) => {
    field.raceLaps = 3;
    field.gridOrder = 'qualifying';
    field.playerGrid = 'middle';
    field.damageLevel = 'full';
    field.aggressionAdd = 0.1;
  };
  // The race on the page (`?sim=main`), stepped as drive-session steps a frame: the road, the player's car (held on
  // the grid until the lights go out), the field
  const pagePlayer = vehicleModelSpec(vehicle).createSim(track, root);
  setUp(pagePlayer, false);
  const pageEnv = new TrackEnvironment(track, conditions);
  const pageField = new AiOpponentField(track, pagePlayer, aiDriversFor(OPPONENTS), pageEnv, { skill: SKILL, seed: SEED });
  setUpRace(pageField as never);
  pageField.startRace(true);
  const recorded: { dt: number; inputs: ControlInputs }[] = [];
  let raceS = 0;
  for (let f = 0; raceS < 40; f++) {
    const dt = frameDt(f);
    raceS += dt;
    const inputs = driver(pagePlayer);
    recorded.push({ dt, inputs });
    pageEnv.update(dt, pageField.sims());
    const gridHeld = pageField.playerFrozen && pageField.manualStart && !pageField.gridStanding;
    pagePlayer.gridHold = gridHeld;
    if (!pageField.playerFrozen || gridHeld) pagePlayer.step(dt, inputs);
    pageField.update(dt);
  }

  // The same race in the worker, the car in lockstep
  const r = rig(vehicle, false, true, root);
  const link = r.host.raceLink();
  const env = new TrackEnvironment(track, conditions);
  const race = new WorkerAiField(link!, env, r.car, OPPONENTS, SKILL, () => r.car.groundQuery ?? null);
  race.seed = SEED;
  setUpRace(race as never);
  race.startRace(true);
  for (const { dt, inputs } of recorded) {
    frame(r, dt, inputs);
    race.update();
  }
  const workerField = r.loop.runtime.raceField!;
  const sim = r.loop.runtime.simulatedCar!;
  const pageReport = JSON.stringify(pageField.report());
  const workerReport = JSON.stringify(workerField.report());
  check(
    "the worker's race reports exactly what the page's does",
    pageReport === workerReport && race.phase === 'racing',
    pageReport === workerReport ? `${raceS.toFixed(0)} s, ${OPPONENTS + 1} cars, P${race.status().position}` : 'reports differ'
  );
  const worst = worstDifference(poseOf(sim), poseOf(pagePlayer));
  check("the player's car ends where the page's does, to the bit", worst === 0, `${(sim.vxMs * 3.6).toFixed(0)} km/h at ${sim.sMeters.toFixed(0)} m, largest difference ${worst}`);
}

// ------------------------------------------------------------------------------------------------------------------
console.log('\n== A late frame: the worker runs on');
{
  const vehicle: VehicleModelId = 'f12026-car';
  const r = rig(vehicle, true);
  const sim = r.loop.runtime.simulatedCar!;
  // The same frames on the page: its car steps each late frame's whole time at once
  const page = vehicleModelSpec(vehicle).createSim(track, null);
  setUp(page, true);
  const FRAME = 1 / 60;
  const STALL_S = 0.06;
  let pageTime = 0;
  let coasted = 0;
  for (let f = 0; f < 60 * 6; f++) {
    // A 60 ms task on the page every second: that frame comes late
    const dt = FRAME + (f % 60 === 45 ? STALL_S : 0);
    // The worker's clock meanwhile, a wake every tick (sim-worker.ts)
    const due = r.loop.wallNowMs() + dt * 1000;
    while (r.loop.wallNowMs() + SIM_TICK_S * 1000 < due - 1e-9) {
      r.loop.advance(SIM_TICK_S);
      coasted += r.loop.runtime.coast(r.loop.wallNowMs());
    }
    r.loop.advance((due - r.loop.wallNowMs()) / 1000);
    const inputs = driver(r.car);
    r.car.step(dt, inputs);
    r.host.endFrame(true);
    page.step(dt, inputs);
    pageTime += dt;
  }
  const simTimeS = (sim as unknown as { simTimeMs: number }).simTimeMs / 1000;
  const pageSimS = (page as unknown as { simTimeMs: number }).simTimeMs / 1000;
  check('a 60 ms stall a second: the worker runs the car on by its own clock meanwhile', coasted > 0, `${coasted} ticks (${((coasted * SIM_TICK_S * 1000) / 6).toFixed(0)} ms a stall)`);
  check(
    "the late frame steps only what is left of its time: the car's clock is the page's",
    Math.abs(simTimeS - pageSimS) < 0.0021 && Math.abs(pageSimS - pageTime) < 0.0021,
    `${simTimeS.toFixed(3)} s against ${pageSimS.toFixed(3)} s on the page (${pageTime.toFixed(3)} s of frames)`
  );
  check('and in lockstep again once the frames are on time', r.loop.runtime.inLockstep && sim.sMeters > 0, `${(sim.vxMs * 3.6).toFixed(0)} km/h`);
  // A pause: the worker does not run the car on
  r.host.endFrame(true);
  r.loop.advance(0.2);
  check('a pause: the worker does not run the car on', r.loop.runtime.coast(r.loop.wallNowMs()) === 0);
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll wheel-in-the-worker checks passed.');
