/**
 * A driving run of the LC-GT3 on the flat pad for the sound bank's drive preview: idle, a launch and full throttle
 * through the gears to ≈ 260 km/h, a lift and hard braking with the auto box's downshifts, then a second pull from
 * 3rd. Writes `t,rpm,throttle,gear,kmh,shaftRadS,shaftNm` every 10 ms (the driveshafts' mean speed and torque last):
 * Engine Simulator's DriveRecorder drives its engine along it (docs/cars/lc-gt3.md, "Sound") and
 * scripts/audio/render-bank-drive.ts plays a bank along it through the game's player. `--car` runs the same drive in
 * another GT3 (the AMG or the M6, to compare their banks), `--idle` holds the idle that long first (s, default 1.5).
 *
 *   npx tsx scripts/physics/lc-gt3-drive-trace.ts [out.csv] [--car lc-gt3|amg-gt3|bmw-m6-gt3] [--idle 1.5]
 */
import { writeFileSync } from 'node:fs';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createBmwM6Gt3Sim } from '../../src/lib/sim/gt3/BmwM6Gt3Sim';
import { createLcGt3Sim } from '../../src/lib/sim/gt3/LcGt3Sim';
import { createFlatTestTrack } from '../lib/flat-track';

const argv = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
const positional = argv.filter((a, i) => !a.startsWith('--') && (i === 0 || !argv[i - 1].startsWith('--')));
const CREATE = { 'lc-gt3': createLcGt3Sim, 'amg-gt3': createAmgGt3Sim, 'bmw-m6-gt3': createBmwM6Gt3Sim } as const;
const carId = opt('car', 'lc-gt3') as keyof typeof CREATE;
if (!CREATE[carId]) throw new Error(`--car: one of ${Object.keys(CREATE).join(', ')}`);
const IDLE_S = Number(opt('idle', '1.5'));

const DT = 1 / 500;
const car = CREATE[carId](createFlatTestTrack());
car.assistPreset = 'semi_pro';
car.autoGearbox = true;
car.teleportToDistance(500, 0, 0);

const rows: string[] = ['t,rpm,throttle,gear,kmh,shaftRadS,shaftNm'];
let t = 0;
let phase: 'idle' | 'blip' | 'pull' | 'brake' | 'pull2' | 'coast' = 'idle';
let phaseT = 0;
let next = 0;
while (t < 40 + IDLE_S) {
  const kmh = car.vxMs * 3.6;
  let input: { throttle?: number; brake?: number; analogSteer: number } = { analogSteer: 0 };
  if (phase === 'idle') {
    input = { throttle: 0, brake: 1, analogSteer: 0 };
    if (phaseT > IDLE_S) (phase = 'blip'), (phaseT = 0);
  } else if (phase === 'blip') {
    // Two revs on the brake, then go
    const on = (phaseT > 0.1 && phaseT < 0.45) || (phaseT > 0.9 && phaseT < 1.25);
    input = { throttle: on ? 0.8 : 0, brake: 1, analogSteer: 0 };
    if (phaseT > 1.8) (phase = 'pull'), (phaseT = 0);
  } else if (phase === 'pull') {
    input = { throttle: 1, analogSteer: 0 };
    if (kmh > 262) (phase = 'brake'), (phaseT = 0);
  } else if (phase === 'brake') {
    input = { brake: phaseT < 0.15 ? phaseT / 0.15 : 1, throttle: 0, analogSteer: 0 };
    if (kmh < 95) (phase = 'pull2'), (phaseT = 0);
  } else if (phase === 'pull2') {
    input = { throttle: 1, analogSteer: 0 };
    if (kmh > 215) (phase = 'coast'), (phaseT = 0);
  } else {
    input = { throttle: 0, analogSteer: 0 };
    if (phaseT > 3) break;
  }
  car.step(DT, input);
  t += DT;
  phaseT += DT;
  if (t >= next) {
    const tel = car.telemetry;
    rows.push(
      [
        t.toFixed(3),
        tel.rpm.toFixed(0),
        (input.throttle ?? 0).toFixed(3),
        tel.gear,
        kmh.toFixed(1),
        (tel.driveshaftRadS ?? 0).toFixed(2),
        (tel.driveshaftTorqueNm ?? 0).toFixed(0),
      ].join(',')
    );
    next += 0.01;
  }
}
const out = positional[0] ?? `${carId}-drive.csv`;
writeFileSync(out, rows.join('\n') + '\n');
console.log(`${rows.length - 1} samples, ${t.toFixed(1)} s -> ${out}`);
