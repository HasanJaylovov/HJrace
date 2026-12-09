/**
 * Checks what the drive's twice-a-second weather readout hands the HUD, without a browser: the water depth the
 * weather badge is given moves a tenth of a millimetre at a time and still reads the same to every part of the HUD
 * as the sim's own depth, so no surface word, icon or tyre call moves.
 *
 *   npx tsx scripts/verify/verify-hud-commit.ts
 */
import assert from 'node:assert/strict';
import { HUD_WATER_EDGES_MM, HUD_WATER_STEP_MM, hudWaterBand, quantizeHudWaterMm } from '../../src/lib/sim/weather-hud';
import { recommendedCompound } from '../../src/lib/sim/wet-tyres';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

/* ---------------------------------------------------------------------------------------------- water for the HUD */

/** The surface word every HUD layout sorts the readout into (WeatherBadge `surface`, `trackSurfaceState`) */
const surface = (mm: number) => (mm < 0.03 ? 'dry' : mm < 0.14 ? 'damp' : mm < 1.1 ? 'wet' : 'flooded');
/** The GT-Like strip's drying icon: note it reads 0.03 mm as dry where the word above reads it as damp */
const drying = (mm: number) => mm > 0.03;
/** The pre-race show's wet track */
const showWet = (mm: number) => mm > 0.3;

/** Every hundredth of a millimetre the sim can report, up to a flooded road */
function sweep(): number[] {
  const out: number[] = [];
  for (let hundredths = 0; hundredths <= 400; hundredths++) out.push(hundredths / 100);
  return out;
}

check('the readout keeps every surface word, icon and tyre call of the depth it came from', () => {
  for (const mm of sweep()) {
    const q = quantizeHudWaterMm(mm);
    assert.equal(surface(q), surface(mm), `surface at ${mm} mm → ${q} mm`);
    assert.equal(drying(q), drying(mm), `drying icon at ${mm} mm → ${q} mm`);
    assert.equal(showWet(q), showWet(mm), `pre-race show at ${mm} mm → ${q} mm`);
    assert.equal(recommendedCompound(q, 'soft'), recommendedCompound(mm, 'soft'), `tyre call at ${mm} mm → ${q} mm`);
    assert.equal(recommendedCompound(q, 'medium'), recommendedCompound(mm, 'medium'), `tyre call at ${mm} mm → ${q} mm`);
  }
  // And on each depth a reader turns on, and a hair either side of it
  for (const edge of HUD_WATER_EDGES_MM) {
    for (const mm of [edge - 1e-9, edge, edge + 1e-9]) {
      const q = quantizeHudWaterMm(mm);
      assert.equal(surface(q), surface(mm), `surface at ${mm} mm → ${q} mm`);
      assert.equal(drying(q), drying(mm), `drying icon at ${mm} mm → ${q} mm`);
      assert.equal(showWet(q), showWet(mm), `pre-race show at ${mm} mm → ${q} mm`);
      assert.equal(recommendedCompound(q, 'soft'), recommendedCompound(mm, 'soft'), `tyre call at ${mm} mm → ${q} mm`);
    }
  }
});

check('the readout never leaves the band its depth is in', () => {
  const inBand = (mm: number) => {
    const q = quantizeHudWaterMm(mm);
    const [lo, hi] = hudWaterBand(mm);
    if (lo === hi) {
      assert.equal(q, lo, `${mm} mm sits on ${lo} mm and must pass through`);
      return;
    }
    assert.ok(q > lo || (lo === 0 && q === 0), `${mm} mm → ${q} mm is at or under ${lo}`);
    assert.ok(q < hi, `${mm} mm → ${q} mm is at or over ${hi}`);
  };
  for (const mm of sweep()) inBand(mm);
  for (const edge of HUD_WATER_EDGES_MM) for (const mm of [edge - 1e-9, edge, edge + 1e-9]) inBand(mm);
});

check('the readout moves far less often than the sim’s own depth', () => {
  const steps = sweep();
  const was = new Set(steps.map((mm) => Math.round(mm * 100) / 100));
  const now = new Set(steps.map((mm) => quantizeHudWaterMm(mm)));
  assert.ok(now.size * 4 < was.size, `${now.size} readings against ${was.size}`);
  // A road that is merely damp is one reading, so a drying line never re-renders the HUD on its own
  assert.equal(quantizeHudWaterMm(0), 0);
  assert.equal(quantizeHudWaterMm(0.029), 0);
  assert.equal(quantizeHudWaterMm(0.04), quantizeHudWaterMm(0.13));
});

check('the readout is a tenth of a millimetre, a depth a reader turns on, or a narrow band’s middle', () => {
  const edges = new Set<number>(HUD_WATER_EDGES_MM);
  const middles = new Set<number>();
  let lo = 0;
  for (const edge of HUD_WATER_EDGES_MM) {
    middles.add((lo + edge) / 2);
    lo = edge;
  }
  for (const mm of sweep()) {
    const q = quantizeHudWaterMm(mm);
    const onStep = Math.abs(q / HUD_WATER_STEP_MM - Math.round(q / HUD_WATER_STEP_MM)) < 1e-9;
    assert.ok(onStep || edges.has(q) || middles.has(q), `${mm} mm → ${q} mm is none of the three`);
  }
});

check('an impossible depth reads dry', () => {
  assert.equal(quantizeHudWaterMm(Number.NaN), 0);
  assert.equal(quantizeHudWaterMm(-5), 0);
  assert.equal(quantizeHudWaterMm(Number.POSITIVE_INFINITY), 0);
});

console.log(`\n${passed} checks passed`);
