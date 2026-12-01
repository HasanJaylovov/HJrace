/*
 * WebGL shader cost levers (perf/webgl-perf-6): each one leaves out work whose result the frame doesn't use (or, where
 * noted, trades a sub-pixel difference for it). Every lever has an address switch for A/B cost and look checks:
 * `?lever-<name>=off` keeps the shader as it was before it. Read once, at compile time (no recompile when it changes).
 *   shadow     the sun's shadow: lit pixels stop after the blocker search's first four taps; faces turned from the
 *              sun (and an unlit or shadowless key light) skip the lookup
 *   shadowfar  High's soft shadow: a cascade whose penumbra can't pass ~1.5 texels (the far one) skips the blocker
 *              estimate and filters at the narrowest radius (sub-texel difference)
 *   spot       the headlights' spot lights: the low beam's shape only inside the cone, the range and with the lamp on;
 *              the shading skipped for a spot light that lands nowhere on the pixel
 *   wetlamps   the wet road's lamp streaks and beam sheen (picked for the main camera) left out of the mirrors and
 *              the reflection probe
 *   asphalt    the circuit's shaders: the venue map not read by day, Low's tree bump and trackside detail
 *              derivatives skipped (uniform branches)
 *   uniforms   the cars' per-draw dirt / wetness and lamp light (car-surface.ts, car-lamp-light.ts) forced into the
 *              shared materials' programs only where the previous draw had the same material with other values, not
 *              by a program reset round every draw (CPU)
 *   carpbr     the car paint: a pixel too far for rain beads (most of every car beyond a few metres) skips the beads,
 *              rivulets and the air's ripple noise, and one past 45 m (or a paint without flakes) skips the flakes
 *   aniso      the circuit's textures' anisotropic filtering capped by the quality (texture-anisotropy.ts)
 *   floodform  the floodlights on the cars (flood-lights.ts): a block per lamp slot behind the count, not a loop
 *   wetform    the wet road's lamp streaks and beam sheen (asphalt-sheen.ts): a block per slot, not a loop
 */

export type ShaderLever = "shadow" | "shadowfar" | "spot" | "wetlamps" | "asphalt" | "uniforms" | "carpbr" | "aniso" | "floodform" | "wetform";

const cache = new Map<ShaderLever, boolean>();

/** A lever's address switch: on unless `?lever-<name>=off` */
export function leverOn(name: ShaderLever): boolean {
  let on = cache.get(name);
  if (on === undefined) {
    on = typeof window === "undefined" || new URLSearchParams(window.location.search).get(`lever-${name}`) !== "off";
    cache.set(name, on);
  }
  return on;
}
