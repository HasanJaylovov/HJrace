/**
 * Headless checks of the touch controls' layout (src/lib/input/touch-layout.ts, issue #228): at 100 %, at the edges
 * and at the bottom every control lands where the overlay drew it before the size settings; from the smallest size to
 * the largest, at any distance from the edge and any height, on phones and tablets either way up (with a notch's safe
 * area too), nothing overlaps the other cluster, the Phone HUD's panels, the overlay's own buttons or tilt's readout;
 * a 13-inch and an 11-inch tablet get the full 150 % with every driving button an F1 car shows; the distance and
 * height run as far as they can and no further; and the three settings are saved, clamped and kept on the device.
 *
 *   node scripts/verify/run-verify.mjs touch-layout
 */
import {
  TOUCH_CHROME,
  TOUCH_NOTE_MIN,
  TOUCH_PART_MARGIN,
  TOUCH_TARGET_MIN,
  clampTouchPart,
  fitTouchLayout,
  placeTouchParts,
  touchPartBoxes,
  touchPartFromFit,
  touchPartOf,
  touchPartSide,
  type TouchClusters,
  type TouchPartsContext,
  phoneHudKeepOuts,
  touchButtonSlots,
  touchClusters,
  touchMetrics,
  type Box,
  type SafeInsets,
  type TouchCarButtons,
  type TouchFit,
  type TouchFitInput,
} from '../../src/lib/input/touch-layout';
import {
  TOUCH_WHEEL_LOCK_DEG,
  deltaAngleDeg,
  stepWheelAngleDeg,
  wheelAngleToSteer,
  wheelLockDeg,
} from '../../src/lib/input/touch-wheel';
import { touchPresetOf, withTouchPreset } from '../../src/lib/settings/touch-presets';
import {
  DEFAULT_TOUCH_SETTINGS,
  TOUCH_SIZE_MAX,
  TOUCH_SIZE_MIN,
  parsePlayerSettings,
  type TouchLayout,
} from '../../src/lib/settings/player-settings';
import {
  TOUCH_PART_IDS,
  TOUCH_PART_SCALE_MAX,
  TOUCH_PART_SCALE_MIN,
  parseTouchParts,
  touchOrientation,
  touchPartsMoved,
  withTouchLayoutParts,
  type TouchLayoutParts,
  type TouchPartId,
} from '../../src/lib/settings/touch-parts';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

const NO_SAFE: SafeInsets = { top: 0, right: 0, bottom: 0, left: 0 };
/** A notched phone on its side: the notch's side and the far side both kept clear, the home indicator under */
const NOTCH_SAFE: SafeInsets = { top: 0, right: 47, bottom: 21, left: 47 };
const F1: TouchCarButtons = { autoGearbox: false, hasErs: true, hasAero: true, headlights: true };
const PLAIN: TouchCarButtons = { autoGearbox: true, hasErs: false, hasAero: false, headlights: false };

interface Case {
  width: number;
  height: number;
  safe?: SafeInsets;
  layout: TouchLayout;
  tilt?: boolean;
  tiltNote?: boolean;
  car?: TouchCarButtons;
  hudScale?: number | null;
  size?: number;
  inset?: number;
  lift?: number;
}

function inputOf(c: Case): TouchFitInput {
  const safe = c.safe ?? NO_SAFE;
  const tilt = Boolean(c.tilt);
  const m = touchMetrics(c.width, c.height);
  const clusters = touchClusters(m, { layout: c.layout, tilt, tiltNote: Boolean(c.tiltNote), slots: touchButtonSlots(c.car ?? F1, tilt) });
  const hudScale = c.hudScale === undefined ? 1 : c.hudScale;
  const keepOuts = [TOUCH_CHROME, ...(hudScale === null ? [] : phoneHudKeepOuts(c.width, c.height, safe, hudScale))];
  return { width: c.width, height: c.height, safe, clusters, keepOuts, size: c.size ?? 1, inset: c.inset ?? 0, lift: c.lift ?? 0 };
}
const fit = (c: Case) => fitTouchLayout(inputOf(c));

const round = (b: Box) => [b.x, b.y, b.w, b.h].map((v) => Math.round(v * 10) / 10).join(',');
const boxOf = (f: TouchFit, id: string, side?: string) => f.items.find((it) => it.id === id && (!side || it.side === side))?.box;
const overlaps = (a: Box, b: Box, gap = 0) =>
  a.x < b.x + b.w + gap - 1e-6 && b.x < a.x + a.w + gap - 1e-6 && a.y < b.y + b.h + gap - 1e-6 && b.y < a.y + a.h + gap - 1e-6;
const clearance = (a: Box, b: Box) => Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w), b.y - (a.y + a.h), a.y - (b.y + b.h));

// ---- Every size, distance and height: nothing overlaps

const SCREENS: { name: string; width: number; height: number; safe?: SafeInsets }[] = [
  { name: 'phone 844x390', width: 844, height: 390 },
  { name: 'notched phone 932x430', width: 932, height: 430, safe: NOTCH_SAFE },
  { name: 'small phone 667x375', width: 667, height: 375 },
  { name: 'portrait phone 390x844', width: 390, height: 844, safe: { top: 47, right: 0, bottom: 34, left: 0 } },
  { name: 'small portrait phone 360x740', width: 360, height: 740 },
  { name: '13" tablet 1366x1024', width: 1366, height: 1024 },
  { name: '11" tablet 1180x820', width: 1180, height: 820, safe: { top: 24, right: 0, bottom: 20, left: 0 } },
  { name: 'portrait tablet 1024x1366', width: 1024, height: 1366 },
];
const SIZES = [TOUCH_SIZE_MIN, 0.85, 1, 1.2, 1.35, TOUCH_SIZE_MAX];
const SHARES = [0, 0.5, 1];

let placements = 0;
for (const screen of SCREENS) {
  const issues: string[] = [];
  for (const layout of ['sliders', 'wheel', 'buttons'] as const) {
    for (const mode of ['plain', 'tilt', 'note'] as const) {
      for (const car of [F1, PLAIN]) {
        for (const hudScale of [1, 1.25, null]) {
          const base: Case = { ...screen, layout, tilt: mode === 'tilt', tiltNote: mode === 'note', car, hudScale };
          const input = inputOf(base);
          const at100 = fitTouchLayout(input);
          for (const size of SIZES) {
            for (const inset of SHARES) {
              for (const lift of SHARES) {
                const f = fitTouchLayout({ ...input, size, inset, lift });
                placements++;
                const tag = `${layout}/${mode}/${car === F1 ? 'f1' : 'plain'}/hud ${hudScale}/size ${size} inset ${inset} lift ${lift}`;
                const frameW = screen.width - input.safe.left - input.safe.right;
                const frameH = screen.height - input.safe.top - input.safe.bottom;
                const controls = f.items.filter((it) => it.side !== 'centre');
                const centre = f.items.find((it) => it.side === 'centre');
                for (const it of controls) {
                  const b = it.box;
                  if (b.x < 16 - 1e-6 || b.x + b.w > frameW - 16 + 1e-6 || b.y < 8 - 1e-6 || b.y + b.h > frameH - 16 + 1e-6) issues.push(`${tag}: ${it.id} off the screen`);
                  // Only what the 100 % layout already touched may touch at another size
                  for (const k of input.keepOuts) {
                    const was = at100.items.find((a) => a.id === it.id && a.side === it.side)!.box;
                    if (overlaps(b, k, 8) && !overlaps(was, k, 8)) issues.push(`${tag}: ${it.id} over a HUD panel ${round(k)}`);
                  }
                  // Tilt's readout keeps its 8 px, or on a screen where 100 % has the pedals closer, never less than that
                  if (centre) {
                    const was = at100.items.find((a) => a.id === it.id && a.side === it.side)!.box;
                    if (clearance(b, centre.box) < Math.min(8, clearance(was, centre.box)) - 1e-6) issues.push(`${tag}: ${it.id} over tilt's readout`);
                  }
                }
                for (const l of controls.filter((it) => it.side === 'left')) {
                  for (const r of controls.filter((it) => it.side === 'right')) {
                    const wasL = at100.items.find((a) => a.id === l.id && a.side === 'left')!.box;
                    const wasR = at100.items.find((a) => a.id === r.id && a.side === 'right')!.box;
                    if (clearance(l.box, r.box) < Math.min(12, clearance(wasL, wasR)) - 1e-6) issues.push(`${tag}: ${l.id} into ${r.id}`);
                  }
                }
                if (f.scale > size + 1e-9 && size >= 1) issues.push(`${tag}: drawn bigger than asked`);
                if (size <= 1 && f.scale !== size && !f.sizeCapped) issues.push(`${tag}: smaller size not kept`);
                // The note keeps its least width, or what the 100 % layout gave it on a screen too narrow for that
                if (mode === 'note' && f.noteMaxW.left < Math.min(TOUCH_NOTE_MIN, at100.noteMaxW.left)) issues.push(`${tag}: no room for the tilt note`);
                if (mode === 'tilt' && f.noteMaxW.centre < Math.min(TOUCH_NOTE_MIN, at100.noteMaxW.centre)) issues.push(`${tag}: no room for the tilt note between the pedals`);
              }
            }
          }
        }
      }
    }
  }
  check(`${screen.name}: nothing overlaps at any size, distance or height`, issues.length === 0, issues.slice(0, 3).join(' | '));
}
console.log(`      (${placements} placements)`);

// ---- Small sizes keep what a finger and an eye need (docs/DESIGN.md)

{
  const issues: string[] = [];
  for (const screen of SCREENS) {
    for (const layout of ['sliders', 'wheel', 'buttons'] as const) {
      for (const mode of ['plain', 'tilt', 'note'] as const) {
        const f = fit({ ...screen, layout, tilt: mode === 'tilt', tiltNote: mode === 'note', size: TOUCH_SIZE_MIN });
        const m = touchMetrics(screen.width, screen.height);
        for (const it of f.items) {
          if ((it.id === 'buttons' || it.id === 'shiftUp' || it.id === 'shiftDown') && m.button * it.scale < 44 - 1e-6) issues.push(`${screen.name} ${layout}/${mode}: ${it.id} ${m.button * it.scale} px`);
          if (it.id === 'note' && it.scale < 1) issues.push(`${screen.name} ${layout}/${mode}: tilt note at ${it.scale}`);
          if (['steer', 'pedals', 'brake', 'throttle'].includes(it.id) && Math.min(it.box.w, it.box.h) < 44 - 1e-6) issues.push(`${screen.name} ${layout}/${mode}: ${it.id} ${round(it.box)}`);
        }
      }
    }
  }
  check('at 70 %: no control under 44 px, round buttons included; the tilt note at full size', issues.length === 0, issues.slice(0, 3).join(' | '));
}

// ---- What the sizes give

const screenNamed = (name: string) => SCREENS.find((sc) => sc.name.startsWith(name))!;
for (const screen of [screenNamed('13"'), screenNamed('11"')]) {
  const sizes = (['sliders', 'buttons'] as const).flatMap((layout) =>
    [false, true].map((tilt) => fit({ ...screen, layout, tilt, size: TOUCH_SIZE_MAX, inset: 1, lift: 1 })),
  );
  check(`${screen.name}: the full 150 % with every F1 button, moved fully in and up`, sizes.every((f) => f.scale === TOUCH_SIZE_MAX), sizes.map((f) => f.scale).join(','));
  const lifted = fit({ ...screen, layout: 'sliders', size: TOUCH_SIZE_MAX, lift: 1 });
  check(`${screen.name}: at 150 % the pedals still rise a third of the screen or more`, lifted.lift >= screen.height / 3, `${lifted.lift} px`);
}
{
  const phone = fit({ width: 844, height: 390, layout: 'sliders', size: TOUCH_SIZE_MAX, car: PLAIN });
  check('phone, a car with one driving button: the full 150 %', phone.scale === TOUCH_SIZE_MAX, String(phone.scale));
  const f1 = fit({ width: 844, height: 390, layout: 'sliders', size: TOUCH_SIZE_MAX });
  check('phone, an F1 car: as big as fits under race control\'s notices, said so', f1.sizeCapped && f1.scale > 1.2 && f1.scale < TOUCH_SIZE_MAX, String(f1.scale));
  const small = fit({ width: 844, height: 390, layout: 'sliders', size: TOUCH_SIZE_MIN });
  check('phone: 70 % is always 70 %', small.scale === TOUCH_SIZE_MIN && !small.sizeCapped);
  const portrait = fit({ width: 390, height: 844, layout: 'sliders', size: TOUCH_SIZE_MAX });
  check('portrait phone: no bigger than the width allows', portrait.sizeCapped && portrait.scale < 1.05, String(portrait.scale));
}

// ---- Distance from edge and height: as far as they go, and no further

for (const screen of [screenNamed('phone 844'), screenNamed('13"'), screenNamed('11"')]) {
  const c: Case = { ...screen, layout: 'sliders', size: 1.2 };
  const full = fit({ ...c, inset: 1, lift: 1 });
  const input = inputOf(c);
  // One px further up, or in, runs a control into something
  const blocked = (dx: number, dy: number) => {
    const moved = full.items
      .filter((it) => it.side !== 'centre')
      .map((it) => ({ ...it, box: { ...it.box, x: it.box.x + (it.side === 'left' ? dx : -dx), y: it.box.y + dy } }));
    return moved.some(
      (it) =>
        it.box.y < 8 ||
        input.keepOuts.some((k) => overlaps(it.box, k, 8)) ||
        moved.some((o) => o.side !== it.side && overlaps(it.box, o.box, 12)),
    );
  };
  check(`${screen.name}: full height is the most the controls can rise`, full.lift === full.liftMax && full.liftMax > 0, `${full.lift}/${full.liftMax}`);
  check(`${screen.name}: full distance is the most they can move in at that height`, full.inset === full.insetMax && full.insetMax > 0, `${full.inset}/${full.insetMax}`);
  check(`${screen.name}: one px further in runs into something`, blocked(1, 0));
  check(`${screen.name}: one px higher (at the edges) runs into something`, (() => {
    const edge = fit({ ...c, lift: 1 });
    const moved = edge.items.filter((it) => it.side !== 'centre').map((it) => ({ ...it, box: { ...it.box, y: it.box.y - 1 } }));
    return moved.some((it) => it.box.y < 8 || input.keepOuts.some((k) => overlaps(it.box, k, 8)) || moved.some((o) => o.side !== it.side && overlaps(it.box, o.box, 12)));
  })());
  const halves = fit({ ...c, inset: 0.5, lift: 0.5 });
  check(`${screen.name}: half way is half the room`, Math.abs(halves.lift - full.liftMax / 2) <= 1, `${halves.lift} of ${full.liftMax}`);
  let monotonic = true;
  let prev = -1;
  for (let share = 0; share <= 1.0001; share += 0.05) {
    const l = fit({ ...c, lift: share }).lift;
    if (l < prev) monotonic = false;
    prev = l;
  }
  check(`${screen.name}: more height never lowers the controls`, monotonic);
}
{
  // A panel in the way: the controls stop under it rather than jump past it
  const c: Case = { width: 1366, height: 1024, layout: 'sliders', hudScale: null };
  const input = inputOf(c);
  const shelf: Box = { x: 900, y: 500, w: 466, h: 40 };
  const f = fitTouchLayout({ ...input, keepOuts: [...input.keepOuts, shelf], lift: 1 });
  const top = Math.min(...f.items.filter((it) => it.side === 'right').map((it) => it.box.y));
  check('a HUD panel above the pedals: they rise to just under it, not past it', top >= shelf.y + shelf.h + 8 && top <= shelf.y + shelf.h + 10, `top ${top}`);
  const under: Box = { x: 1100, y: 900, w: 200, h: 60 };
  const g = fitTouchLayout({ ...input, keepOuts: [...input.keepOuts, under], size: 1.5, lift: 1, inset: 1 });
  check('a panel the 100 % pedals already cover (a third-party layout) holds nothing back', g.scale === 1.5 && g.lift > 400);
}
{
  const f = fit({ width: 844, height: 390, layout: 'sliders', size: Number.NaN, inset: Number.NaN, lift: 7 });
  check('a bad size or share falls back or clamps', f.scale === 1 && f.inset === 0 && f.lift === f.liftMax);
}

// ---- Placed in the layout editor (touch-parts.ts, #292)

/** The context a placement is worked out in: the car's clusters, the widest the car could get, the safe frame */
function partsCtx(c: Case): { input: TouchFitInput; ctx: TouchPartsContext; f: TouchFit } {
  const input = inputOf(c);
  const tilt = Boolean(c.tilt);
  const m = touchMetrics(c.width, c.height);
  const widest: TouchClusters = touchClusters(m, {
    layout: c.layout,
    tilt,
    tiltNote: Boolean(c.tiltNote),
    slots: touchButtonSlots({ autoGearbox: (c.car ?? F1).autoGearbox, hasErs: true, hasAero: true, headlights: true }, tilt),
  });
  const f = fitTouchLayout(input);
  return { input, ctx: { clusters: input.clusters, widest, frame: f.frame }, f };
}
const partsUsed = (ctx: TouchPartsContext) =>
  TOUCH_PART_IDS.filter((id) => [...ctx.clusters.left.map((it) => touchPartOf(it.id, 'left')), ...ctx.clusters.right.map((it) => touchPartOf(it.id, 'right'))].includes(id));
/** Within a quarter of a pixel: a part is saved to a hundredth of a percent */
const near = (a: Box, b: Box) => Math.abs(a.x - b.x) < 0.25 && Math.abs(a.y - b.y) < 0.25 && Math.abs(a.w - b.w) < 0.25 && Math.abs(a.h - b.h) < 0.25;
const sameItems = (a: TouchFit, b: TouchFit) => a.items.length === b.items.length && a.items.every((it, i) => it.id === b.items[i].id && near(it.box, b.items[i].box) && Math.abs(it.scale - b.items[i].scale) < 1e-3);

{
  // No part, or parts the controls up now do not use: today's layout, the very same object
  const issues: string[] = [];
  let n = 0;
  for (const screen of SCREENS) {
    for (const layout of ['sliders', 'wheel', 'buttons'] as const) {
      for (const mode of ['plain', 'tilt', 'note'] as const) {
        for (const size of [TOUCH_SIZE_MIN, 1, TOUCH_SIZE_MAX]) {
          for (const share of SHARES) {
            const c: Case = { ...screen, layout, tilt: mode === 'tilt', tiltNote: mode === 'note', size, inset: share, lift: share };
            const { input, ctx } = partsCtx(c);
            const f = fitTouchLayout(input);
            n++;
            if (placeTouchParts(f, ctx, undefined) !== f || placeTouchParts(f, ctx, {}) !== f) issues.push(`${screen.name} ${layout}/${mode}: no parts moved something`);
            const other: TouchLayoutParts = mode === 'tilt' ? { steer: { x: 10, y: -10, scale: 1.4 }, pedals: { x: -10, y: -10, scale: 1.4 } } : { brake: { x: 10, y: -10, scale: 1.4 }, gearButtons: { x: 5, y: -5, scale: 1 } };
            if (placeTouchParts(f, ctx, other) !== f) issues.push(`${screen.name} ${layout}/${mode}: another arrangement's parts moved something`);
            // A part taken from the fit (the editor's first touch of a cluster) puts it back where it was
            const fromFit: TouchLayoutParts = {};
            for (const id of partsUsed(ctx)) fromFit[id] = touchPartFromFit(f, ctx, id) ?? undefined;
            const g = placeTouchParts(f, ctx, fromFit);
            if (!sameItems(f, g)) issues.push(`${screen.name} ${layout}/${mode} size ${size} share ${share}: a cluster jumped when first touched`);
          }
        }
      }
    }
  }
  check(`no parts: the layout exactly as before (${n} layouts); a first touch moves nothing`, issues.length === 0, issues.slice(0, 3).join(' | '));
}
{
  // Anywhere, at any size: every cluster stays inside the safe frame (so out of the home indicator), at its widest row
  const issues: string[] = [];
  let n = 0;
  for (const screen of SCREENS) {
    for (const layout of ['sliders', 'wheel', 'buttons'] as const) {
      for (const mode of ['plain', 'tilt', 'note'] as const) {
        for (const car of [F1, PLAIN]) {
          const c: Case = { ...screen, layout, tilt: mode === 'tilt', tiltNote: mode === 'note', car };
          const { ctx, f } = partsCtx(c);
          const wide = partsCtx({ ...c, car: { ...car, hasErs: true, hasAero: true, headlights: true } });
          for (const id of partsUsed(ctx)) {
            for (const x of [-100, -37, 0, 41, 100]) {
              for (const y of [-100, -20, 0, 100]) {
                for (const scale of [TOUCH_PART_SCALE_MIN, 1, 1.5, TOUCH_PART_SCALE_MAX]) {
                  n++;
                  const parts: TouchLayoutParts = { [id]: { x, y, scale } };
                  const placed = placeTouchParts(f, ctx, parts);
                  // The same part with every button the car can show must fit too
                  const widePlaced = placeTouchParts(wide.f, { ...wide.ctx, clusters: ctx.widest }, parts);
                  for (const fitted of [placed, widePlaced]) {
                    for (const it of fitted.items) {
                      if (touchPartOf(it.id, it.side) !== id) continue;
                      const b = it.box;
                      const M = TOUCH_PART_MARGIN - 1e-6;
                      if (b.x < M || b.y < M || b.x + b.w > f.frame.W - M || b.y + b.h > f.frame.H - M) issues.push(`${screen.name} ${layout}/${mode} ${id} at ${x},${y} ×${scale}: ${it.id} ${round(b)} off the frame ${f.frame.W}x${f.frame.H}`);
                      if ((it.id === 'buttons' || it.id === 'shiftUp' || it.id === 'shiftDown') && touchMetrics(screen.width, screen.height).button * it.scale < 44 - 1e-6) issues.push(`${screen.name} ${id} ×${scale}: ${it.id} under 44 px`);
                      if (overlaps(b, TOUCH_CHROME)) issues.push(`${screen.name} ${layout}/${mode} ${id} at ${x},${y} ×${scale}: ${it.id} ${round(b)} over Pause / Camera`);
                      if (it.id === 'note' && it.scale < 1) issues.push(`${screen.name} ${id} ×${scale}: tilt note shrunk`);
                    }
                  }
                  const once = clampTouchPart(ctx, id, parts[id]!);
                  const twice = clampTouchPart(ctx, id, once);
                  if (JSON.stringify(once) !== JSON.stringify(twice)) issues.push(`${screen.name} ${id}: clamping twice moved it again`);
                }
              }
            }
          }
        }
      }
    }
  }
  check(`placed anywhere at any size (${n} placements): inside the safe frame, off Pause and Camera, buttons 44 px or more`, issues.length === 0, issues.slice(0, 3).join(' | '));
}
{
  const c: Case = { width: 844, height: 390, safe: NOTCH_SAFE, layout: 'sliders' };
  const { input, ctx, f } = partsCtx(c);
  const parts: TouchLayoutParts = { pedals: { x: -20, y: -25, scale: 1.3 } };
  const a = placeTouchParts(fitTouchLayout({ ...input, size: TOUCH_SIZE_MIN }), ctx, parts);
  const b = placeTouchParts(fitTouchLayout({ ...input, size: TOUCH_SIZE_MAX, inset: 1, lift: 1 }), ctx, parts);
  check('a placed cluster stays put whatever Size, Distance and Height say', round(boxOf(a, 'pedals')!) === round(boxOf(b, 'pedals')!), `${round(boxOf(a, 'pedals')!)} vs ${round(boxOf(b, 'pedals')!)}`);
  check('… while the clusters left where they were still follow them', round(boxOf(a, 'steer')!) !== round(boxOf(b, 'steer')!));
  const home = boxOf(placeTouchParts(f, ctx, { pedals: { x: 0, y: 0, scale: 1 } }), 'pedals')!;
  const moved = boxOf(placeTouchParts(f, ctx, parts), 'pedals')!;
  check('a part moves its bottom-right corner by a share of the safe frame', Math.abs(moved.x + moved.w - (home.x + home.w - 0.2 * f.frame.W)) < 0.01 && Math.abs(moved.y + moved.h - (home.y + home.h - 0.25 * f.frame.H)) < 0.01);
  check('… and grows from that corner', Math.abs(moved.w - 1.3 * home.w) < 0.01 && Math.abs(moved.h - 1.3 * home.h) < 0.01);
  // An automatic gearbox: the tilt note over the steering, as ever
  const autoNote = { ...c, tiltNote: true, car: { ...F1, autoGearbox: true } };
  const steer = placeTouchParts(fit(autoNote), partsCtx(autoNote).ctx, { steer: { x: 30, y: -40, scale: 0.8 } });
  const pad = boxOf(steer, 'steer')!;
  const note = boxOf(steer, 'note')!;
  check('the tilt note goes with the steering, over it', Math.abs(note.x - pad.x) < 0.01 && note.y + note.h < pad.y && pad.y - (note.y + note.h) < 12 && steer.noteMaxW.left > 0);
  // A manual one with Shift down over the steering (#396): beside it on its inner side, or over Shift down's row on a
  // narrow portrait phone
  const manualSteer = placeTouchParts(fit({ ...c, tiltNote: true }), partsCtx({ ...c, tiltNote: true }).ctx, { steer: { x: 30, y: -40, scale: 0.8 } });
  const mPad = boxOf(manualSteer, 'steer')!;
  const mNote = boxOf(manualSteer, 'note')!;
  check('… beside it on its inner side with Shift down over it', Math.abs(mNote.x - (mPad.x + mPad.w + 8)) < 0.01 && mNote.y > mPad.y && mNote.y + mNote.h < mPad.y + mPad.h && manualSteer.noteMaxW.left >= TOUCH_NOTE_MIN);
  const tall = { width: 390, height: 844, layout: 'sliders' as const, tiltNote: true };
  const tallFit = fit(tall);
  const tallNote = boxOf(tallFit, 'note')!;
  const tallDown = boxOf(tallFit, 'shiftDown')!;
  check('… and over Shift down\'s row on a narrow portrait phone', Math.abs(tallNote.x - boxOf(tallFit, 'steer')!.x) < 0.01 && tallDown.y - (tallNote.y + tallNote.h) >= 8 - 1e-6 && tallFit.noteMaxW.left >= TOUCH_NOTE_MIN, `${round(tallNote)} over ${round(tallDown)}`);
  const tilt = partsCtx({ ...c, tilt: true });
  const left = placeTouchParts(tilt.f, tilt.ctx, { gearButtons: { x: 10, y: 0, scale: 1 } });
  check('tilt: legacy gearButtons placement still moves shiftDown alone, brake stays', round(boxOf(left, 'brake', 'left')!) === round(boxOf(tilt.f, 'brake', 'left')!) && boxOf(left, 'shiftDown', 'left')!.x > boxOf(tilt.f, 'shiftDown', 'left')!.x + 50);
  // Where these placements drew before the shift buttons split between the thumbs (#396), and must still
  const legacyRight = placeTouchParts(f, ctx, { buttons: { x: -20, y: -15, scale: 1 } });
  check('sliders: legacy buttons placement still moves shiftUp, shiftDown and the row together, as before', round(boxOf(legacyRight, 'shiftUp')!) === '536,125.7,48,48' && round(boxOf(legacyRight, 'shiftDown')!) === '480,125.7,48,48' && round(boxOf(legacyRight, 'buttons')!) === '256,125.7,216,48', `${round(boxOf(legacyRight, 'shiftUp')!)} ${round(boxOf(legacyRight, 'shiftDown')!)}`);
  const postSplitRight = placeTouchParts(f, ctx, { buttons: { x: -20, y: -15, scale: 1 } }, { legacyShifts: false });
  check('sliders: post-split buttons placement leaves shiftUp and shiftDown in place', round(boxOf(postSplitRight, 'shiftUp')!) === round(boxOf(f, 'shiftUp')!) && round(boxOf(postSplitRight, 'shiftDown')!) === round(boxOf(f, 'shiftDown')!) && round(boxOf(postSplitRight, 'buttons')!) === '256,125.7,216,48');
  const movedDown = placeTouchParts(f, ctx, { shiftDown: { x: -40, y: -10, scale: 1 } });
  check('sliders: shiftDown moves independently of shiftUp and driving buttons (#364)', round(boxOf(movedDown, 'shiftDown')!) === '330,144.1,48,48' && round(boxOf(movedDown, 'shiftUp')!) === round(boxOf(f, 'shiftUp')!) && round(boxOf(movedDown, 'buttons')!) === round(boxOf(f, 'buttons')!), round(boxOf(movedDown, 'shiftDown')!));
  const boxes = touchPartBoxes(placeTouchParts(f, ctx, parts));
  check('the editor frames each cluster: steering, pedals, shift up, shift down, driving buttons', Object.keys(boxes).sort().join(',') === 'buttons,pedals,shiftDown,shiftUp,steer' && round(boxes.pedals!) === round(moved));
  // A layout made with a one-button car keeps a six-button car's row on screen
  const plain = partsCtx({ ...c, car: PLAIN });
  const far = placeTouchParts(plain.f, plain.ctx, { buttons: { x: -100, y: 0, scale: 1 } });
  const row = boxOf(far, 'buttons')!;
  // An automatic gearbox's widest: reverse, Boost, Overtake, active aero and the headlamp
  const widestRow = touchMetrics(844, 390).button * 5 + 8 * 4;
  check('the driving buttons are kept on screen at the widest row the car could show', row.x + row.w - widestRow >= TOUCH_PART_MARGIN - 1e-6, `${row.x + row.w - widestRow}`);
}
{
  // Kept per orientation, saved on the device, clamped, malformed dropped
  check('a phone on its side and stood up keep their own placements', touchOrientation(844, 390) === 'landscape' && touchOrientation(390, 844) === 'portrait' && touchOrientation(1024, 1024) === 'landscape');
  const landscape: TouchLayoutParts = { pedals: { x: -12.346, y: -20, scale: 1.25 }, steer: { x: 0, y: 0, scale: 1 } };
  const parts = withTouchLayoutParts({}, 'landscape', landscape);
  check('placing in landscape leaves portrait as it comes', touchPartsMoved(parts, 'landscape') && !touchPartsMoved(parts, 'portrait') && touchPartsMoved(parts));
  const saved = parsePlayerSettings(JSON.parse(JSON.stringify({ touch: { mode: 'on', size: 1.2, parts } }))).touch;
  check('placements survive a save and reload, to a hundredth', saved.parts.landscape?.pedals?.x === -12.35 && saved.parts.landscape?.pedals?.scale === 1.25 && saved.size === 1.2);
  check('a part at its 100 % spot is kept (it holds the cluster there at any Size)', saved.parts.landscape?.steer?.scale === 1);
  const bad = parseTouchParts({ landscape: { pedals: { x: 500, y: -500, scale: 9 }, wheel: { x: 1, y: 1, scale: 1 }, steer: { x: 'a', y: 0, scale: 1 } }, sideways: { pedals: { x: 1, y: 1, scale: 1 } }, portrait: {} });
  check('out of range clamped; unknown, malformed and empty dropped', bad.landscape?.pedals?.x === 100 && bad.landscape?.pedals?.y === -100 && bad.landscape?.pedals?.scale === TOUCH_PART_SCALE_MAX && Object.keys(bad.landscape ?? {}).join() === 'pedals' && Object.keys(bad).join() === 'landscape');
  check('a save from before the editor has no placements', Object.keys(parsePlayerSettings({ touch: { mode: 'on', size: 1.3 } }).touch.parts).length === 0 && Object.keys(parsePlayerSettings({}).touch.parts).length === 0);
  check('reset: an orientation emptied is dropped', !('landscape' in withTouchLayoutParts(parts, 'landscape', {})) && !('split' in withTouchLayoutParts(parts, 'landscape', {})));
  const dual = withTouchLayoutParts({ landscape: { buttons: { x: -10, y: 0, scale: 1 } }, portrait: { buttons: { x: -10, y: 0, scale: 1 } } }, 'landscape', { buttons: { x: -12, y: 0, scale: 1 } });
  const dualSaved = parseTouchParts(JSON.parse(JSON.stringify(dual)));
  check('split marker is tracked per orientation so untouched legacy orientations keep their fallback', dualSaved.split?.landscape === true && !dualSaved.split?.portrait);
  check('every cluster has a part id', (['steer', 'note', 'pedals', 'brake', 'throttle', 'shiftUp', 'shiftDown'] as const).every((id) => touchPartOf(id, 'left') !== null) && touchPartOf('buttons', 'left') === ('gearButtons' satisfies TouchPartId) && touchPartOf('buttons', 'right') === 'buttons' && touchPartOf('centre', 'centre') === null);
}

// ---- A manual gearbox splits its shift buttons between the thumbs (discussion #396)

/** Manual cars with short rows: none at all, the headlamp alone, active aero alone */
const MANUAL_BARE: TouchCarButtons = { autoGearbox: false, hasErs: false, hasAero: false, headlights: false };
const MANUAL_CARS: [string, TouchCarButtons][] = [
  ['f1', F1],
  ['bare', MANUAL_BARE],
  ['lamps', { ...MANUAL_BARE, headlights: true }],
  ['aero', { ...MANUAL_BARE, hasAero: true }],
];
const SPLIT_SCREENS: { name: string; width: number; height: number; safe?: SafeInsets }[] = [
  ...SCREENS,
  { name: 'short phone 800x360', width: 800, height: 360 },
  { name: 'tablet 1024x768', width: 1024, height: 768 },
];
const r2 = (v: number) => Math.round(v * 100) / 100;
const box2 = (b: Box) => [b.x, b.y, b.w, b.h].map(r2).join(',');

{
  const issues: Record<'left' | 'inner' | 'throttle' | 'gap' | 'same' | 'hud', string[]> = { left: [], inner: [], throttle: [], gap: [], same: [], hud: [] };
  let n = 0;
  const e = 1e-6;
  for (const screen of SPLIT_SCREENS) {
    const m = touchMetrics(screen.width, screen.height);
    for (const layout of ['sliders', 'wheel'] as const) {
      for (const mode of ['plain', 'note'] as const) {
        for (const [carName, car] of MANUAL_CARS) {
          for (const size of [TOUCH_SIZE_MIN, 1, TOUCH_SIZE_MAX]) {
            for (const share of [0, 1]) {
              const input = inputOf({ ...screen, layout, tiltNote: mode === 'note', car, size, inset: share, lift: share });
              const f = fitTouchLayout(input);
              n++;
              const tag = `${screen.name} ${layout}/${mode}/${carName} size ${size} share ${share}`;
              const s = f.scale;
              const steer = boxOf(f, 'steer', 'left')!;
              const down = boxOf(f, 'shiftDown', 'left');
              const up = boxOf(f, 'shiftUp', 'right');
              const pedals = boxOf(f, 'pedals', 'right')!;
              const row = boxOf(f, 'buttons', 'right');
              // Shift down over the steering at its inner end, a slider's no further in than a wheel's, for the left
              // thumb; none left on the right
              const reach = steer.x + Math.min(steer.w, s * m.wheelSize);
              const over = down ? down.w - s * m.button : 0;
              if (!down || boxOf(f, 'shiftDown', 'right') || down.y + down.h > steer.y || down.x < steer.x - e || Math.abs(down.x + down.w - over - reach) > e) {
                issues.left.push(`${tag}: shiftDown ${down ? round(down) : 'missing'} vs steering ${round(steer)}`);
              }
              // Shift up at the row's inner end, the end nearest the middle of the screen ...
              if (!up || (row && up.x > row.x + e)) issues.inner.push(`${tag}: shiftUp ${up ? round(up) : 'missing'} vs row ${row ? round(row) : '-'}`);
              // ... and never over the throttle, the pedal pair's outer half, however short the car's row
              const throttleX = pedals.x + pedals.w - s * m.pedalW;
              if (up && up.x + up.w > throttleX - e) issues.throttle.push(`${tag}: shiftUp ${round(up)} over the throttle from x ${throttleX.toFixed(1)}`);
              // ... nor over the brake's top edge, where a thumb braking fully rests: over either pedal only a whole
              // button clear of it (a narrow portrait phone's row line)
              if (up && up.x + up.w > pedals.x + e && up.x < pedals.x + pedals.w - e && pedals.y - (up.y + up.h) < s * (m.button + m.thumbGap) - e) {
                issues.throttle.push(`${tag}: shiftUp ${round(up)} over the pedals ${round(pedals)}, ${(pedals.y - up.y - up.h).toFixed(1)} px off`);
              }
              // A thumb's gap from the pedals up to the row, and from the steering up to Shift down
              for (const b of [up, row]) {
                if (b && pedals.y - (b.y + b.h) < m.thumbGap * s - e) issues.gap.push(`${tag}: ${round(b)} ${(pedals.y - b.y - b.h).toFixed(1)} px off the pedals`);
              }
              if (down && steer.y - (down.y + down.h) < m.thumbGap * s - e) issues.gap.push(`${tag}: shiftDown ${(steer.y - down.y - down.h).toFixed(1)} px off the steering`);
              // Nothing in a cluster on anything else in it, the tilt note included: a button gap apart at the least
              // (the gap between two driving buttons, at their smallest)
              const least = (m.buttonGap * TOUCH_TARGET_MIN) / m.button;
              for (const side of ['left', 'right'] as const) {
                const its = f.items.filter((it) => it.side === side);
                for (let i = 0; i < its.length; i++) {
                  for (let j = i + 1; j < its.length; j++) {
                    if (clearance(its[i].box, its[j].box) < least - e) issues.same.push(`${tag}: ${its[i].id} ${round(its[i].box)} on ${its[j].id} ${round(its[j].box)}`);
                  }
                }
              }
              // At 100 % and 150 % the fit keeps every control off the Phone HUD's panels and Pause / Camera
              if (size >= 1) {
                for (const it of f.items) for (const k of input.keepOuts) if (overlaps(it.box, k, 8)) issues.hud.push(`${tag}: ${it.id} ${round(it.box)} on ${round(k)}`);
              }
            }
          }
        }
      }
    }
  }
  console.log(`      (${n} manual layouts with the slider or the wheel)`);
  check('manual, slider or wheel: Shift down over the steering, at its inner end (a slider\'s no further in than a wheel\'s)', issues.left.length === 0, issues.left.slice(0, 3).join(' | '));
  check('manual, slider or wheel: Shift up at the inner end of the row', issues.inner.length === 0, issues.inner.slice(0, 3).join(' | '));
  check('manual, slider or wheel: Shift up never over the throttle or the brake, whatever the car\'s row', issues.throttle.length === 0, issues.throttle.slice(0, 3).join(' | '));
  check('manual, slider or wheel: a thumb\'s gap under the row and under Shift down', issues.gap.length === 0, issues.gap.slice(0, 3).join(' | '));
  check('manual, slider or wheel: nothing in a cluster on anything else in it (tilt note too)', issues.same.length === 0, issues.same.slice(0, 3).join(' | '));
  check('manual, slider or wheel, 100 % and 150 %: clear of the Phone HUD and Pause / Camera', issues.hud.length === 0, issues.hud.slice(0, 3).join(' | '));

  const phone = touchMetrics(844, 390);
  const tablet = touchMetrics(1024, 768);
  const f = fit({ width: 844, height: 390, layout: 'sliders' });
  const gapNow = boxOf(f, 'pedals')!.y - (boxOf(f, 'buttons')!.y + boxOf(f, 'buttons')!.h);
  check('the gap is 16 px on a phone and 20 on a tablet at 100 % (was 8 and 12)', phone.thumbGap === 16 && tablet.thumbGap === 20 && Math.abs(gapNow - 16) < e, `${gapNow} px`);
}
{
  // Everything else lays out exactly as before #396: the fit (at half distance and height) pinned to its old boxes
  const PINNED: [string, Case, string][] = [
    ['auto, slider, 150 %', { width: 844, height: 390, layout: 'sliders', car: { ...F1, autoGearbox: true }, size: 1.5 }, 'left:steer:60,282.48,362.08,91.52 right:pedals:520.88,208.12,263.12,165.88 right:buttons:395.04,128.04,388.96,68.64'],
    ['auto, wheel', { width: 844, height: 390, layout: 'wheel', car: { ...F1, autoGearbox: true } }, 'left:steer:116,209,128,128 right:pedals:544,221,184,116 right:buttons:456,165,272,48'],
    ['auto, slider, portrait', { width: 390, height: 844, safe: { top: 47, right: 0, bottom: 34, left: 0 }, layout: 'sliders', car: { ...F1, autoGearbox: true } }, 'left:steer:17,549,174,64 right:pedals:205,497,168,116 right:buttons:213,385,160,104'],
    ['tilt, manual', { width: 844, height: 390, layout: 'sliders', tilt: true }, 'left:brake:126,221,88,116 left:shiftDown:126,165,48,48 right:throttle:630,221,88,116 right:shiftUp:670,165,48,48 right:buttons:446,165,216,48 centre:centre:338,340,168,36'],
    ['tilt, auto, 150 %', { width: 844, height: 390, layout: 'wheel', tilt: true, car: { ...F1, autoGearbox: true }, size: 1.5 }, 'left:brake:107,208.12,125.84,165.88 left:buttons:107,128.04,68.64,68.64 right:throttle:611.16,208.12,125.84,165.88 right:buttons:428.12,128.04,308.88,68.64 centre:centre:338,340,168,36'],
    ['tilt, manual, portrait, 150 %', { width: 390, height: 844, safe: { top: 47, right: 0, bottom: 34, left: 0 }, layout: 'sliders', tilt: true, size: 1.5 }, 'left:brake:46,528.14,86.8,125.86 left:shiftDown:46,467.38,52.08,52.08 right:throttle:257.2,528.14,86.8,125.86 right:shiftUp:291.92,467.38,52.08,52.08 right:buttons:170.4,345.86,173.6,112.84 centre:centre:111,713,168,36'],
    ['tilt, manual, tablet', { width: 1366, height: 1024, layout: 'wheel', tilt: true }, 'left:brake:261,527,100,150 left:shiftDown:261,463,52,52 right:throttle:1005,527,100,150 right:shiftUp:1053,463,52,52 right:buttons:813,463,232,52 centre:centre:599,974,168,36'],
    ['buttons layout, manual, 150 %', { width: 844, height: 390, layout: 'buttons', size: 1.5 }, 'left:steer:84,257,264,108 right:pedals:496,221,264,144 right:shiftUp:688,137,72,72 right:shiftDown:604,137,72,72 right:buttons:268,137,324,72'],
    ['buttons layout, manual, tilt note', { width: 844, height: 390, layout: 'buttons', tiltNote: true }, 'left:steer:94,255,176,72 left:note:94,215,160,32 right:pedals:574,231,176,96 right:shiftUp:702,175,48,48 right:shiftDown:646,175,48,48 right:buttons:422,175,216,48'],
    ['buttons layout, manual, portrait', { width: 390, height: 844, safe: { top: 47, right: 0, bottom: 34, left: 0 }, layout: 'buttons' }, 'left:steer:35,559,136,72 right:pedals:219,535,136,96 right:shiftUp:307,479,48,48 right:shiftDown:251,479,48,48 right:buttons:195,367,160,104'],
    ['buttons layout, manual, tablet, 150 %', { width: 1366, height: 1024, layout: 'buttons', size: 1.5 }, 'left:steer:194,590,306,132 right:pedals:866,530,306,192 right:shiftUp:1094,434,78,78 right:shiftDown:1004,434,78,78 right:buttons:644,434,348,78'],
  ];
  const moved = PINNED.flatMap(([name, c, was]) => {
    const now = fit({ ...c, inset: 0.5, lift: 0.5 }).items.map((it) => `${it.side}:${it.id}:${box2(it.box)}`).join(' ');
    return now === was ? [] : [`${name}: ${now}`];
  });
  check(`auto, tilt and the buttons layout exactly as before (${PINNED.length} pinned layouts)`, moved.length === 0, moved.slice(0, 2).join(' | '));
  const homes = (['sliders', 'wheel', 'buttons'] as const).flatMap((layout) =>
    [false, true].flatMap((tilt) => [F1, PLAIN].map((car) => ({ layout, tilt, car, c: inputOf({ width: 844, height: 390, layout, tilt, car }).clusters }))),
  );
  check('only a manual gearbox with the slider or the wheel keeps old spots for saved parts', homes.every(({ layout, tilt, car, c }) => Boolean(c.partHomes) === (!tilt && !car.autoGearbox && layout !== 'buttons')));
}
{
  // A part placed in the layout editor stays exactly where the player put it: the boxes these drew before #396
  const SAVED: { name: string; c: Case; parts: TouchLayoutParts; legacy: boolean; was: Partial<Record<'shiftUp' | 'shiftDown' | 'buttons', string>> }[] = [];
  const screens: [string, Case, Record<string, Partial<Record<'shiftUp' | 'shiftDown' | 'buttons', string>>>][] = [
    ['notched 844x390 slider', { width: 844, height: 390, safe: NOTCH_SAFE, layout: 'sliders' }, {
      shiftDown: { shiftDown: '330,144.1,48,48' },
      shiftUp: { shiftUp: '577.85,92.8,62.4,62.4' },
      both: { shiftUp: '702,170.24,44,44', shiftDown: '602.7,161.44,52.8,52.8' },
      buttons: { buttons: '256,125.65,216,48' },
      legacy: { shiftUp: '536,125.65,48,48', shiftDown: '480,125.65,48,48', buttons: '256,125.65,216,48' },
    }],
    ['portrait 390x844 wheel', { width: 390, height: 844, safe: { top: 47, right: 0, bottom: 34, left: 0 }, layout: 'wheel' }, {
      shiftDown: { shiftDown: '114,498.7,48,48' },
      shiftUp: { shiftUp: '262.85,408,62.4,62.4' },
      both: { shiftUp: '341.7,548.48,44,44', shiftDown: '253.5,539.68,52.8,52.8' },
      buttons: { buttons: '136,348.55,160,104' },
      legacy: { shiftUp: '248,460.55,48,48', shiftDown: '192,460.55,48,48', buttons: '136,348.55,160,104' },
    }],
    ['tablet 1180x820 slider', { width: 1180, height: 820, safe: { top: 24, right: 0, bottom: 20, left: 0 }, layout: 'sliders' }, {
      shiftDown: { shiftDown: '580,468.4,52,52' },
      shiftUp: { shiftUp: '948.9,375.2,67.6,67.6' },
      both: { shiftUp: '1132,522.96,44,44', shiftDown: '1011.4,509.76,57.2,57.2' },
      buttons: { buttons: '576,429.6,232,52' },
      legacy: { shiftUp: '876,429.6,52,52', shiftDown: '816,429.6,52,52', buttons: '576,429.6,232,52' },
    }],
  ];
  const buttonsPart: TouchLayoutParts = { buttons: { x: -20, y: -15, scale: 1 } };
  for (const [name, c, was] of screens) {
    SAVED.push(
      { name: `${name}, Shift down`, c, parts: { shiftDown: { x: -40, y: -10, scale: 1 } }, legacy: false, was: was.shiftDown },
      { name: `${name}, Shift up`, c, parts: { shiftUp: { x: -12.5, y: -20, scale: 1.3 } }, legacy: false, was: was.shiftUp },
      { name: `${name}, both shifts`, c, parts: { shiftUp: { x: 3, y: -4, scale: 0.8 }, shiftDown: { x: -3, y: -4, scale: 1.1 } }, legacy: false, was: was.both },
      { name: `${name}, the row`, c, parts: buttonsPart, legacy: false, was: was.buttons },
      { name: `${name}, a save from before the shifts split`, c, parts: buttonsPart, legacy: true, was: was.legacy },
      // A pre-split save with tilt's left buttons placed too: they never moved a slider's Shift down
      { name: `${name}, a pre-split save with tilt's left buttons`, c, parts: { ...buttonsPart, gearButtons: { x: 10, y: -5, scale: 1.2 } }, legacy: true, was: was.legacy },
    );
  }
  const moved: string[] = [];
  for (const sv of SAVED) {
    const { ctx, f } = partsCtx(sv.c);
    const g = placeTouchParts(f, ctx, sv.parts, { legacyShifts: sv.legacy });
    for (const [id, box] of Object.entries(sv.was)) {
      const now = boxOf(g, id);
      if (!now || box2(now) !== box) moved.push(`${sv.name}: ${id} ${now ? box2(now) : 'missing'}, was ${box}`);
    }
    // The editor's clamp measures from the same spot: the part it saves draws where the saved one did
    for (const id of ['shiftUp', 'shiftDown', 'buttons'] as const) {
      const p = sv.parts[id];
      if (!p) continue;
      const resaved = placeTouchParts(f, ctx, { [id]: clampTouchPart(ctx, id, p) }, { legacyShifts: false });
      const saved = placeTouchParts(f, ctx, { [id]: p }, { legacyShifts: false });
      if (box2(boxOf(resaved, id)!) !== box2(boxOf(saved, id)!)) moved.push(`${sv.name}: ${id} clamped moves it to ${box2(boxOf(resaved, id)!)}`);
    }
  }
  check(`saved placements land exactly where they did (${SAVED.length} saves): only the default spots moved`, moved.length === 0, moved.slice(0, 3).join(' | '));
  const { ctx, f } = partsCtx({ width: 844, height: 390, layout: 'sliders' });
  const drawn = placeTouchParts(f, ctx, { shiftDown: { x: -40, y: -10, scale: 1 } });
  check('a placed Shift down is still drawn by the overlay (left of the default, found on its side)', drawn.items.filter((it) => it.id === 'shiftDown').length === 1 && drawn.items.find((it) => it.id === 'shiftDown')!.side === 'left');
  check('the editor grows a slider\'s Shift up and Shift down from their old corner, bottom right', touchPartSide(ctx.clusters, 'shiftDown') === 'right' && touchPartSide(ctx.clusters, 'shiftUp') === 'right' && touchPartSide(ctx.clusters, 'steer') === 'left');
}
{
  // What the gap costs at the most Size asks for, with every driving button an F1 car shows
  const at = (width: number, height: number, layout: TouchLayout) => fit({ width, height, layout, size: TOUCH_SIZE_MAX }).scale;
  const sizes = ([[800, 360], [390, 844], [1024, 768]] as const).map(([w, h]) => `${w}x${h} slider ${at(w, h, 'sliders')}, wheel ${at(w, h, 'wheel')}`);
  check('at 150 %: a tablet gets the full 150 %; a short phone still over 115 %', at(1024, 768, 'sliders') === TOUCH_SIZE_MAX && at(1024, 768, 'wheel') === TOUCH_SIZE_MAX && at(800, 360, 'sliders') >= 1.2 && at(800, 360, 'wheel') >= 1.15, sizes.join('; '));
}

// ---- The saved settings

check('a save from before keeps the default layout', JSON.stringify(parsePlayerSettings({ touch: { mode: 'on', layout: 'buttons' } }).touch) === JSON.stringify({ ...DEFAULT_TOUCH_SETTINGS, mode: 'on', layout: 'buttons' }));
{
  const p = parsePlayerSettings({ touch: { size: 1.3, inset: 0.4, lift: 0.75 } }).touch;
  check('size, distance and height survive a reload', p.size === 1.3 && p.inset === 0.4 && p.lift === 0.75);
  const q = parsePlayerSettings({ touch: { size: 9, inset: -1, lift: 'high' } }).touch;
  check('out of range or malformed: clamped or default', q.size === TOUCH_SIZE_MAX && q.inset === 0 && q.lift === 0);
}

// ---- On-screen steering wheel math and presets (discussion #330)

{
  check('wheelLockDeg scales inversely with sensitivity and clamps', wheelLockDeg(1) === TOUCH_WHEEL_LOCK_DEG && wheelLockDeg(2) === TOUCH_WHEEL_LOCK_DEG / 2 && wheelLockDeg(0.5) === TOUCH_WHEEL_LOCK_DEG * 2 && wheelLockDeg(99) === TOUCH_WHEEL_LOCK_DEG / 2);
  // Crossing the ±π branch cut (175° → −175° is +10° clockwise, not −350°)
  const dWrap = deltaAngleDeg((175 * Math.PI) / 180, (-175 * Math.PI) / 180);
  check('deltaAngleDeg wraps smoothly across ±π', Math.abs(dWrap - 10) < 1e-6, `${dWrap.toFixed(4)}°`);
  const stepped = stepWheelAngleDeg(120, 0, (45 * Math.PI) / 180, 135);
  check('stepWheelAngleDeg clamps at ±maxLockDeg', stepped === 135 && wheelAngleToSteer(stepped, 135) === 1);
  const back = stepWheelAngleDeg(-100, 0, (-60 * Math.PI) / 180, 135);
  check('stepWheelAngleDeg clamps symmetrically left', back === -135 && wheelAngleToSteer(back, 135) === -1);
  const wheelPreset = withTouchPreset(DEFAULT_TOUCH_SETTINGS, 'wheel');
  check('wheel preset selects wheel layout with tilt off and round-trips through parsePlayerSettings', touchPresetOf(wheelPreset) === 'wheel' && !wheelPreset.tiltSteer && parsePlayerSettings({ touch: wheelPreset }).touch.layout === 'wheel');
  const phoneWheel = fit({ width: 844, height: 390, layout: 'wheel' });
  const wb = boxOf(phoneWheel, 'steer')!;
  check('wheel layout renders a square wheel bottom-left without overlap', wb.w === wb.h && wb.w === 128 && wb.x === 16, round(wb));
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\nAll touch layout checks passed.');
