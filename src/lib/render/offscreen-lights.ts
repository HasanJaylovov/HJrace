import type * as THREE from "three";

/**
 * Lights the off-screen views that leave the player's car out (the reflection probe, the wing mirrors, the HUD mirror)
 * keep in their light list but draw dark: WebGL's headlight spots, which live outside the car (car-headlights.ts
 * `hostAllSpots`). three's WebGL programs are keyed on the light counts, so a view without the car's two spots needed
 * its own program for every lit material (140 more programs at a night start, each ~280 ms of a Windows Firefox
 * load). Counted but dark, those views draw with the main view's programs and look as they did.
 */
const dark = new Set<THREE.Light>();

/** Counted, and dark in the off-screen views, until `forget` */
export function darkOffscreen(light: THREE.Light): void {
  dark.add(light);
}

export function forgetOffscreen(light: THREE.Light): void {
  dark.delete(light);
}

/**
 * Counts held at 0 in the off-screen views (the wet road's lamp and beam picks, wet-road-lamps.ts): picked for the
 * main camera, what they add there is that camera's highlights, which a mirror looking back or the probe's faces
 * barely see, at a loop per wet road pixel
 */
const zeroed = new Set<{ value: number }>();

export function zeroOffscreen(count: { value: number }): void {
  zeroed.add(count);
}

/** Darkens the registered lights for an off-screen render; returns their intensities back */
export function darkenForOffscreen(): () => void {
  if (dark.size === 0 && zeroed.size === 0) return () => {};
  const saved: [THREE.Light, number][] = [];
  for (const l of dark) {
    saved.push([l, l.intensity]);
    l.intensity = 0;
  }
  const counts: [{ value: number }, number][] = [];
  for (const u of zeroed) {
    counts.push([u, u.value]);
    u.value = 0;
  }
  return () => {
    for (const [l, i] of saved) l.intensity = i;
    for (const [u, v] of counts) u.value = v;
  };
}
