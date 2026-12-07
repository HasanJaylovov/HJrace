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
  clampTouchPart,
  fitTouchLayout,
  fitTouchLayouts,
  placeTouchParts,
  touchPartBoxes,
  touchPartFromFit,
  touchPartOf,
  touchButtonItems,
  touchButtonPart,
  touchStackKeepsTop,
  type TouchClusters,
  type TouchPartsContext,
  phoneHudKeepOuts,
  touchButtonRows,
  touchButtonSlots,
  touchClusters,
  touchMetrics,
  touchStackCollides,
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
  TOUCH_BUTTON_IDS,
  TOUCH_PART_IDS,
  TOUCH_PART_SCALE_MAX,
  TOUCH_PART_SCALE_MIN,
  parseTouchParts,
  touchOrientation,
  touchPartsMoved,
  withTouchLayoutParts,
  isTouchButtonId,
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
    for (const layout of ['sliders', 'buttons'] as const) {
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
    for (const layout of ['sliders', 'buttons'] as const) {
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
  const steer = placeTouchParts(fit({ ...c, tiltNote: true }), partsCtx({ ...c, tiltNote: true }).ctx, { steer: { x: 30, y: -40, scale: 0.8 } });
  const pad = boxOf(steer, 'steer')!;
  const note = boxOf(steer, 'note')!;
  check('the tilt note goes with the steering, over it', Math.abs(note.x - pad.x) < 0.01 && note.y + note.h < pad.y && pad.y - (note.y + note.h) < 12 && steer.noteMaxW.left > 0);
  const tilt = partsCtx({ ...c, tilt: true });
  const left = placeTouchParts(tilt.f, tilt.ctx, { gearButtons: { x: 10, y: 0, scale: 1 } });
  check('tilt: legacy gearButtons placement still moves shiftDown alone, brake stays', round(boxOf(left, 'brake', 'left')!) === round(boxOf(tilt.f, 'brake', 'left')!) && boxOf(left, 'shiftDown', 'left')!.x > boxOf(tilt.f, 'shiftDown', 'left')!.x + 50);
  const legacyRight = placeTouchParts(f, ctx, { buttons: { x: -20, y: -15, scale: 1 } });
  check('sliders: legacy buttons placement still moves right-side shiftUp and shiftDown together', boxOf(legacyRight, 'shiftUp')!.x < boxOf(f, 'shiftUp')!.x - 100 && boxOf(legacyRight, 'shiftDown')!.x < boxOf(f, 'shiftDown')!.x - 100 && boxOf(legacyRight, 'buttons')!.x < boxOf(f, 'buttons')!.x - 100);
  const postSplitRight = placeTouchParts(f, ctx, { buttons: { x: -20, y: -15, scale: 1 } }, { legacyShifts: false });
  check('sliders: post-split buttons placement leaves shiftUp and shiftDown in place', round(boxOf(postSplitRight, 'shiftUp')!) === round(boxOf(f, 'shiftUp')!) && round(boxOf(postSplitRight, 'shiftDown')!) === round(boxOf(f, 'shiftDown')!) && boxOf(postSplitRight, 'buttons')!.x < boxOf(f, 'buttons')!.x - 100);
  const movedDown = placeTouchParts(f, ctx, { shiftDown: { x: -40, y: -10, scale: 1 } });
  check('sliders: shiftDown moves independently of shiftUp and driving buttons (#364)', boxOf(movedDown, 'shiftDown')!.x < boxOf(f, 'shiftDown')!.x - 200 && round(boxOf(movedDown, 'shiftUp')!) === round(boxOf(f, 'shiftUp')!) && round(boxOf(movedDown, 'buttons')!) === round(boxOf(f, 'buttons')!));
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

// ---- The saved settings

check('a save from before keeps the default layout', JSON.stringify(parsePlayerSettings({ touch: { mode: 'on', layout: 'buttons' } }).touch) === JSON.stringify({ ...DEFAULT_TOUCH_SETTINGS, mode: 'on', layout: 'buttons' }));
{
  const p = parsePlayerSettings({ touch: { size: 1.3, inset: 0.4, lift: 0.75 } }).touch;
  check('size, distance and height survive a reload', p.size === 1.3 && p.inset === 0.4 && p.lift === 0.75);
  const q = parsePlayerSettings({ touch: { size: 9, inset: -1, lift: 'high' } }).touch;
  check('out of range or malformed: clamped or default', q.size === TOUCH_SIZE_MAX && q.inset === 0 && q.lift === 0);
}

// ---- Two rows of driving buttons: overtake and the headlamp over the rest, where that row fits

{
  const AUTO_F1: TouchCarButtons = { ...F1, autoGearbox: true };
  const ERS_LAMPS: TouchCarButtons = { autoGearbox: false, hasErs: true, hasAero: false, headlights: true };
  const LAMPS: TouchCarButtons = { autoGearbox: false, hasErs: false, hasAero: false, headlights: true };
  const land = touchMetrics(844, 390);
  const rows = (car: TouchCarButtons, tilt = false) => touchButtonRows(land, touchButtonSlots(car, tilt), true).join('+');
  check('stacked rows, bottom first: F1 2+2, automatic F1 3+2, tilt 2+2', rows(F1) === '2+2' && rows(AUTO_F1) === '3+2' && rows(F1, true) === '2+2' && rows(AUTO_F1, true) === '2+2', `${rows(F1)} ${rows(AUTO_F1)} ${rows(F1, true)} ${rows(AUTO_F1, true)}`);
  check('… boost alone under overtake and the headlamp; one or two buttons stay one row', rows(ERS_LAMPS) === '1+2' && rows(LAMPS) === '1' && rows(PLAIN) === '1', `${rows(ERS_LAMPS)} ${rows(LAMPS)} ${rows(PLAIN)}`);
  check('one row as before when not stacked: F1 4 over the pedals, 3+1 on a narrow phone stood up', touchButtonRows(land, touchButtonSlots(F1, false), false).join('+') === '4' && touchButtonRows(touchMetrics(390, 844), touchButtonSlots(F1, false), false).join('+') === '3+1');

  const pair = (c: Case) => {
    const input = inputOf(c);
    const m = touchMetrics(c.width, c.height);
    const stacked = touchClusters(m, { layout: c.layout, tilt: Boolean(c.tilt), tiltNote: Boolean(c.tiltNote), slots: touchButtonSlots(c.car ?? F1, Boolean(c.tilt)), stack: true });
    const fits = fitTouchLayouts(input, stacked);
    return { input, stacked, fits: fits.stacked !== null, both: fits };
  };
  const stacks = (c: Case) => pair(c).fits;
  check('stacked on a phone on its side at 100 %, and on a phone stood up', stacks({ width: 844, height: 390, layout: 'sliders' }) && stacks({ width: 390, height: 844, layout: 'sliders' }));
  check('stacked on tablets at 150 %, moved fully in', stacks({ ...screenNamed('11"'), layout: 'sliders', size: TOUCH_SIZE_MAX, inset: 1 }) && stacks({ ...screenNamed('13"'), layout: 'sliders', size: TOUCH_SIZE_MAX, inset: 1 }));
  check('… but one row at full height: the pedals still rise as high as one row lets them', !stacks({ ...screenNamed('11"'), layout: 'sliders', size: TOUCH_SIZE_MAX, lift: 1 }));
  check('one row on a phone at 150 %, so stacking never shrinks the controls', !stacks({ width: 844, height: 390, layout: 'sliders', size: TOUCH_SIZE_MAX }));
  check('one row with a notch at 800x360, or a 125 % HUD: the top row would sit under the lap times', !stacks({ width: 800, height: 360, safe: NOTCH_SAFE, layout: 'sliders' }) && !stacks({ width: 800, height: 360, layout: 'sliders', hudScale: 1.25 }));

  // Wherever it stacks, the fit is the one row's: every other control where the one row has it, and the buttons clear
  // of everything the one row keeps clear of
  const issues: string[] = [];
  let oneRow = 0;
  let twoRows = 0;
  const screens: [number, number, SafeInsets][] = [[844, 390, NO_SAFE], [800, 360, NO_SAFE], [800, 360, NOTCH_SAFE], [932, 430, NOTCH_SAFE], [740, 360, NO_SAFE], [667, 375, NO_SAFE], [640, 360, NO_SAFE], [390, 844, NO_SAFE], [1180, 820, NO_SAFE], [1024, 768, NO_SAFE]];
  for (const [width, height, safe] of screens)
    for (const car of [F1, AUTO_F1, ERS_LAMPS])
      for (const layout of ['sliders', 'wheel', 'buttons'] as const)
        for (const tilt of [false, true])
          for (const hudScale of [1, 1.25])
            for (const [size, inset, lift] of [[1, 0, 0], [TOUCH_SIZE_MAX, 0, 0], [1.2, 1, 1], [TOUCH_SIZE_MIN, 0.5, 0.5]]) {
              const c: Case = { width, height, safe, car, layout, tilt, hudScale, size, inset, lift };
              const { input, both } = pair(c);
              if (!both.stacked) {
                oneRow++;
                continue;
              }
              twoRows++;
              const flat = both.flat;
              const two = both.stacked;
              const name = `${width}x${height} ${layout}${tilt ? '+tilt' : ''} hud ${hudScale} size ${size} in ${inset} up ${lift}`;
              if (round(flat.items[0].box) !== round(fitTouchLayout(input).items[0].box)) issues.push(`${name}: the one-row fit moved`);
              if (two.scale !== flat.scale || two.inset !== flat.inset || two.lift !== flat.lift) issues.push(`${name}: ${two.scale}/${two.inset}/${two.lift} vs ${flat.scale}/${flat.inset}/${flat.lift}`);
              for (const it of two.items) {
                if (it.side === 'centre') continue;
                const was = flat.items.find((o) => o.id === it.id && o.side === it.side)!;
                if (it.id !== 'buttons' || it.side === 'left') {
                  if (round(it.box) !== round(was.box)) issues.push(`${name}: ${it.side} ${it.id} moved`);
                } else if (Math.abs(it.box.x + it.box.w - (was.box.x + was.box.w)) > 0.01 || Math.abs(it.box.y + it.box.h - (was.box.y + was.box.h)) > 0.01) {
                  issues.push(`${name}: the buttons' corner moved`);
                }
                for (const k of input.keepOuts) if (overlaps(it.box, k, 8) && !overlaps(was.box, k, 8)) issues.push(`${name}: ${it.id} under a HUD panel`);
                for (const o of two.items) if (o.side !== it.side && o.side !== 'centre' && overlaps(it.box, o.box)) issues.push(`${name}: ${it.id} over ${o.id}`);
              }
            }
  check('stacked: the one row\'s size, distance and height, every other control in place, clear of all the one row clears', issues.length === 0, issues.slice(0, 3).join(' | '));
  check('… over cases that stack and cases that keep one row', twoRows > 100 && oneRow > 100, `${twoRows} stacked, ${oneRow} one row`);

  // The shift buttons stay where they were, over the pedals on the right
  const phone = pair({ width: 844, height: 390, layout: 'sliders' });
  const one = phone.both.flat;
  const two = phone.both.stacked!;
  check('stacked: Shift up and Shift down where the one row has them', round(boxOf(two, 'shiftUp')!) === round(boxOf(one, 'shiftUp')!) && round(boxOf(two, 'shiftDown')!) === round(boxOf(one, 'shiftDown')!));
  const b1 = boxOf(one, 'buttons')!;
  const b2 = boxOf(two, 'buttons')!;
  check('stacked: half as wide, a row taller, from the same corner', b2.w < b1.w / 2 + 8 && b2.h > b1.h + 40 && Math.abs(b2.x + b2.w - (b1.x + b1.w)) < 0.01 && Math.abs(b2.y + b2.h - (b1.y + b1.h)) < 0.01, `${round(b1)} → ${round(b2)}`);
}

// ---- Stacked buttons and the player's own placements

{
  const c: Case = { width: 844, height: 390, layout: 'sliders' };
  const m = touchMetrics(c.width, c.height);
  const slots = touchButtonSlots(F1, false);
  const flatClusters = touchClusters(m, { layout: 'sliders', tilt: false, tiltNote: false, slots });
  const stackedClusters = touchClusters(m, { layout: 'sliders', tilt: false, tiltNote: false, slots, stack: true });
  const both = fitTouchLayouts(inputOf(c), stackedClusters);
  const placedBoth = (parts: Parameters<typeof placeTouchParts>[2]) => {
    const flat = placeTouchParts(both.flat, { clusters: flatClusters, widest: flatClusters, frame: both.flat.frame }, parts, { legacyShifts: false });
    const stacked = placeTouchParts(both.stacked!, { clusters: stackedClusters, widest: stackedClusters, frame: both.flat.frame }, parts, { legacyShifts: false });
    return touchStackCollides(flat, stacked, inputOf(c).keepOuts);
  };
  check('placements: nothing placed, or Shift down moved far left, still stacks', both.stacked !== null && !placedBoth(undefined) && !placedBoth({ shiftDown: { x: -40, y: 0, scale: 1 } }));
  // Shift up moved two buttons left and a row up (in % of the frame), onto where overtake goes when stacked
  const step = m.button + m.buttonGap;
  const ontoOvertake = { x: ((-2 * step) / both.flat.frame.W) * 100, y: (-step / both.flat.frame.H) * 100, scale: 1 };
  check('placements: Shift up placed where the top row would go keeps one row', placedBoth({ shiftUp: ontoOvertake }));
}

// ---- Each driving button on its own (discussion #414): moved alone out of its row, the rest closing up

{
  const AUTO_F1: TouchCarButtons = { ...F1, autoGearbox: true };
  const ids = (car: TouchCarButtons, tilt = false) => touchButtonSlots(car, tilt).rightIds.join(',');
  check(
    'the row\'s buttons from the side: aero, Boost, Overtake, reverse / drive, headlamp',
    ids(F1) === 'aero,boost,overtake,headlights' && ids(AUTO_F1) === 'aero,boost,overtake,reverse,headlights' && ids(AUTO_F1, true) === 'aero,boost,overtake,headlights' && ids(PLAIN) === 'reverse',
    `${ids(F1)} | ${ids(AUTO_F1)} | ${ids(AUTO_F1, true)} | ${ids(PLAIN)}`,
  );
  check('… each a part of its own', TOUCH_BUTTON_IDS.every((id) => (TOUCH_PART_IDS as readonly string[]).includes(id) && touchPartOf(id, 'right') === id));

  // A layout as the overlay lays it: stacked where that fits, with the player's parts
  const laid = (c: Case, parts?: TouchLayoutParts) => {
    const input = inputOf(c);
    const m = touchMetrics(c.width, c.height);
    const tilt = Boolean(c.tilt);
    const stacked = touchClusters(m, { layout: c.layout, tilt, tiltNote: Boolean(c.tiltNote), slots: touchButtonSlots(c.car ?? F1, tilt), stack: true });
    const fits = fitTouchLayouts(input, stacked);
    const frame = fits.flat.frame;
    const flatCtx: TouchPartsContext = { clusters: input.clusters, widest: input.clusters, frame };
    const flatShown = placeTouchParts(fits.flat, flatCtx, parts, { legacyShifts: false });
    const stackedCtx: TouchPartsContext = { clusters: stacked, widest: stacked, frame };
    const stackedShown = fits.stacked ? placeTouchParts(fits.stacked, stackedCtx, parts, { legacyShifts: false }) : null;
    const stack = Boolean(stackedShown && touchStackKeepsTop(stacked, parts) && !touchStackCollides(flatShown, stackedShown, input.keepOuts));
    return stack ? { ctx: stackedCtx, shown: stackedShown!, stack, flatShown, stackedShown } : { ctx: flatCtx, shown: flatShown, stack, flatShown, stackedShown };
  };
  const inRow = (l: ReturnType<typeof laid>, up: ReadonlySet<string> | null = null) =>
    touchButtonItems(l.shown, l.ctx.clusters, up as ReadonlySet<never> | null);
  const own = (l: ReturnType<typeof laid>, id: string) => l.shown.items.find((it) => it.id === id);

  // The editor's first touch of a button in its row: a part from where it is, which puts it back exactly there, stacked
  // or not, at any size (under the round buttons' least too), on either side, with tilt steering and an automatic
  const jumps: string[] = [];
  const seq: string[] = [];
  const apart: string[] = [];
  let n = 0;
  const screens: [number, number, SafeInsets][] = [[844, 390, NO_SAFE], [390, 844, NO_SAFE], [800, 360, NOTCH_SAFE], [1024, 768, NO_SAFE]];
  for (const [width, height, safe] of screens)
    for (const layout of ['sliders', 'buttons', 'wheel'] as const)
      for (const tilt of [false, true])
        for (const car of [F1, AUTO_F1])
          for (const size of [TOUCH_SIZE_MIN, 1, TOUCH_SIZE_MAX])
            for (const mirrored of [false, true]) {
              const c: Case = { width, height, safe, layout, tilt, car, size };
              const base: TouchLayoutParts = mirrored ? { buttons: { x: -70, y: -10, scale: size } } : {};
              const l = laid(c, base);
              const name = `${width}x${height} ${layout}${tilt ? '+tilt' : ''} ${car.autoGearbox ? 'auto' : 'manual'} size ${size}${mirrored ? ' mirrored' : ''}`;
              for (const it of inRow(l)) {
                n++;
                const part = touchButtonPart(l.ctx, it)!;
                const again = laid(c, { ...base, [it.id]: part });
                const at = own(again, it.id);
                if (!at || !near(at.box, it.box) || Math.abs(at.scale - it.scale) > 1e-3) jumps.push(`${name}: ${it.id} ${round(it.box)} → ${at ? round(at.box) : 'gone'}`);
                // Stacked or not, a button placed on its own is in the same place
                if (again.stackedShown) {
                  const a = again.flatShown.items.find((o) => o.id === it.id)!;
                  const b = again.stackedShown.items.find((o) => o.id === it.id)!;
                  if (round(a.box) !== round(b.box)) apart.push(`${name}: ${it.id} ${round(a.box)} one row, ${round(b.box)} stacked`);
                  const key = (f: TouchFit) => f.items.map((o) => `${o.side}:${o.id}`).join(',');
                  if (key(again.flatShown) !== key(again.stackedShown)) seq.push(`${name}: ${key(again.flatShown)} vs ${key(again.stackedShown)}`);
                }
              }
            }
  check(`a button taken out of its row stays where it was (${n} buttons)`, jumps.length === 0 && n > 500, jumps.slice(0, 3).join(' | '));
  check('… and in the same place stacked or in one row', apart.length === 0, apart.slice(0, 3).join(' | '));
  check('… with the controls in the same order either way (so the stacking check compares like with like)', seq.length === 0, seq.slice(0, 2).join(' | '));

  // The rest close up, as when a button is not up
  const phone: Case = { width: 844, height: 390, layout: 'sliders' };
  const m = touchMetrics(844, 390);
  const step = m.button + m.buttonGap;
  const plain = laid(phone);
  const row = boxOf(plain.shown, 'buttons', 'right')!;
  const cols = (l: ReturnType<typeof laid>, up: ReadonlySet<string> | null = null) =>
    inRow(l, up).map((it) => `${it.id}@${Math.round((row.x + row.w - it.box.x - it.box.w) / step)},${Math.round((row.y + row.h - it.box.y - it.box.h) / step)}`).join(' ');
  check('stacked, as before: aero and Boost under Overtake and the headlamp, from the right', plain.stack && cols(plain) === 'aero@0,0 boost@1,0 overtake@0,1 headlights@1,1', cols(plain));
  check('… Overtake not up: the headlamp closes up, as it always has', cols(plain, new Set(['aero', 'boost', 'headlights'])) === 'aero@0,0 boost@1,0 headlights@0,1', cols(plain, new Set(['aero', 'boost', 'headlights'])));
  const otAlone = laid(phone, { overtake: { x: -45, y: -40, scale: 1 } });
  check('… Overtake moved on its own: the same, and Overtake where it was put', otAlone.stack && cols(otAlone) === 'aero@0,0 boost@1,0 headlights@0,1' && own(otAlone, 'overtake')!.box.x < row.x - 200, cols(otAlone));
  const aeroAlone = laid(phone, { aero: { x: -45, y: -40, scale: 1 } });
  check('… active aero moved on its own: Boost takes its place', cols(aeroAlone) === 'boost@0,0 overtake@0,1 headlights@1,1', cols(aeroAlone));
  // A nudge: the button keeps its place in the row while it is still over it, so nothing slides under it, and the row
  // stays stacked
  const nudged = (id: string, dx: number) => {
    const it = inRow(plain).find((b) => b.id === id)!;
    const p = touchButtonPart(plain.ctx, it)!;
    return laid(phone, { [id]: { ...p, x: p.x + (dx / plain.shown.frame.W) * 100 } });
  };
  const aeroNudged = nudged('aero', -10);
  check('active aero nudged 10 px: Boost stays beside it, not under it', aeroNudged.stack && cols(aeroNudged) === 'boost@1,0 overtake@0,1 headlights@1,1' && Math.abs(own(aeroNudged, 'aero')!.box.x - (row.x + row.w - m.button - 10)) < 0.3, cols(aeroNudged));
  const otNudged = nudged('overtake', -10);
  check('Overtake nudged 10 px: still stacked, the headlamp where it was', otNudged.stack && cols(otNudged) === 'aero@0,0 boost@1,0 headlights@1,1', `${otNudged.stack ? 'stacked' : 'one row'} ${cols(otNudged)}`);
  const otUp = nudged('overtake', 0);
  check('… and put back exactly, the same as never moved', otUp.stack && cols(otUp) === 'aero@0,0 boost@1,0 headlights@1,1' && near(own(otUp, 'overtake')!.box, inRow(plain).find((b) => b.id === 'overtake')!.box));
  const bothTop = laid(phone, { overtake: { x: -45, y: -40, scale: 1 }, headlights: { x: -55, y: -40, scale: 1 } });
  check('both of the top row moved on their own: one row, nothing kept for them', !bothTop.stack && !touchStackKeepsTop(touchClusters(m, { layout: 'sliders', tilt: false, tiltNote: false, slots: touchButtonSlots(F1, false), stack: true }), { overtake: { x: 0, y: 0, scale: 1 }, headlights: { x: 0, y: 0, scale: 1 } }) && cols(bothTop) === 'aero@0,0 boost@1,0', cols(bothTop));
  const big = laid({ ...phone, size: TOUCH_SIZE_MAX });
  const bigRow = boxOf(big.shown, 'buttons', 'right')!;
  const bigStep = step * big.shown.items.find((it) => it.id === 'buttons' && it.side === 'right')!.scale;
  const bigCols = (l: ReturnType<typeof laid>) => inRow(l).map((it) => `${it.id}@${Math.round((bigRow.x + bigRow.w - it.box.x - it.box.w) / bigStep)}`).join(' ');
  check('one row (150 %): aero, Boost, Overtake, headlamp from the right; Overtake moved, the headlamp closes up', !big.stack && bigCols(big) === 'aero@0 boost@1 overtake@2 headlights@3' && bigCols(laid({ ...phone, size: TOUCH_SIZE_MAX }, { overtake: { x: -45, y: -40, scale: 1 } })) === 'aero@0 boost@1 headlights@2', bigCols(big));
  const auto = laid({ ...phone, car: AUTO_F1 });
  const autoRow = boxOf(auto.shown, 'buttons', 'right')!;
  const autoCols = (up: ReadonlySet<string> | null) => inRow(auto, up).map((it) => `${it.id}@${Math.round((autoRow.x + autoRow.w - it.box.x - it.box.w) / step)},${Math.round((autoRow.y + autoRow.h - it.box.y - it.box.h) / step)}`).join(' ');
  check('automatic: reverse / drive comes up last in the bottom row, moving no other button', autoCols(new Set(['aero', 'boost', 'overtake', 'headlights'])) === 'aero@0,0 boost@1,0 overtake@0,1 headlights@1,1' && autoCols(null) === 'aero@0,0 boost@1,0 reverse@2,0 overtake@0,1 headlights@1,1', autoCols(null));
  // Moved to the left half, the row fills from the left
  const left = laid(phone, { buttons: { x: -70, y: -10, scale: 1 } });
  const leftRow = boxOf(left.shown, 'buttons', 'right')!;
  const first = inRow(left).find((it) => it.id === 'aero')!;
  check('the row moved to the left half fills from its left edge', Math.abs(first.box.x - leftRow.x) < 0.01 && Math.abs(first.box.y + first.box.h - (leftRow.y + leftRow.h)) < 0.01, `${round(first.box)} in ${round(leftRow)}`);
  const framed = touchPartBoxes({ ...otAlone.shown, items: [...otAlone.shown.items, ...inRow(otAlone)] });
  check('the editor frames each button, and the row', TOUCH_BUTTON_IDS.filter((id) => id !== 'reverse').every((id) => framed[id]) && Boolean(framed.buttons));

  // A button placed anywhere, at any size: inside the safe frame, off Pause and Camera, never under 44 px
  const off: string[] = [];
  let placedN = 0;
  for (const screen of SCREENS)
    for (const layout of ['sliders', 'buttons'] as const)
      for (const tilt of [false, true]) {
        const c: Case = { ...screen, layout, tilt, car: AUTO_F1 };
        const l = laid(c);
        for (const id of TOUCH_BUTTON_IDS) {
          if (!l.ctx.clusters.right.some((it) => it.block?.rows.some((r) => r.includes(id)))) continue;
          for (const x of [-100, -37, 0, 41, 100])
            for (const y of [-100, -20, 0, 100])
              for (const scale of [TOUCH_PART_SCALE_MIN, 1, TOUCH_PART_SCALE_MAX]) {
                placedN++;
                const p = laid(c, { [id]: { x, y, scale } });
                const it = own(p, id);
                const f = p.shown.frame;
                const M = TOUCH_PART_MARGIN - 1e-6;
                if (!it) {
                  off.push(`${screen.name} ${id}: not placed`);
                  continue;
                }
                const b = it.box;
                if (b.x < M || b.y < M || b.x + b.w > f.W - M || b.y + b.h > f.H - M) off.push(`${screen.name} ${layout} ${id} at ${x},${y} ×${scale}: ${round(b)} off ${f.W}x${f.H}`);
                if (overlaps(b, TOUCH_CHROME)) off.push(`${screen.name} ${id} at ${x},${y}: over Pause / Camera`);
                if (b.w < 44 - 1e-6) off.push(`${screen.name} ${id} ×${scale}: ${b.w} px`);
                const once = clampTouchPart(p.ctx, id, { x, y, scale });
                if (JSON.stringify(once) !== JSON.stringify(clampTouchPart(p.ctx, id, once))) off.push(`${screen.name} ${id}: clamping twice moved it again`);
                if (!isTouchButtonId(it.id)) off.push(`${it.id}: not a button`);
              }
        }
      }
  check(`a button placed anywhere at any size (${placedN} placements): on screen, off Pause, 44 px or more`, off.length === 0 && placedN > 1000, off.slice(0, 3).join(' | '));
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
