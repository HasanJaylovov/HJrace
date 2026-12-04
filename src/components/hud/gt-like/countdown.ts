/**
 * The GT-Like start countdown: a ring of ticks that empties second by second, the number in the middle, and the beeps
 * that go with it. Pure, so scripts/verify/verify-gt-like-hud.ts checks the timeline headlessly.
 *
 * - The grid's wait (`startNotice.grid`), its last `WAIT_TICKS` seconds: ten ticks, the seconds to the first light.
 * - The lights: five ticks, one emptied as each light comes on, the lights still to come in the middle; with all five
 *   lit nothing is counted (nobody knows when they go out).
 * - A rolling start's 3-2-1: three ticks.
 * - The start itself: "go" for `GO_SHOW_MS`.
 *
 * Beeps: a pip at each of the wait's last five seconds and as each light comes on, a higher tone as the lights go out.
 * A rolling start's 3-2-1 and green already sound in every layout (CarAudio's rolling cues): none are added here.
 */
import type { RollingFormationStage } from "@/types/f1";

/** Seconds of the wait the ring counts down */
export const WAIT_TICKS = 10;
/** The wait's seconds that pip */
export const WAIT_PIPS_FROM = 5;
export const LIGHT_TICKS = 5;
export const ROLLING_TICKS = 3;
/** How long "go" stays up after the start (ms) */
export const GO_SHOW_MS = 1200;

export type CountdownKind = "wait" | "lights" | "rolling" | "go";

export interface CountdownView {
  kind: CountdownKind;
  /** Ticks round the ring, and how many are still full */
  ticks: number;
  left: number;
  /** The number in the middle; null shows none (all lights lit, or "go") */
  number: number | null;
}

export interface CountdownInput {
  phase: "lights" | "racing" | "finished" | undefined;
  lightsOn: number;
  /** Seconds to the first light while the grid stands; null: not known */
  toLightsS: number | null;
  rollingStage: RollingFormationStage | null;
  rollingCountdown: 3 | 2 | 1 | null;
  /** Ms since the race got under way (lights out or green flag); null: not just started */
  sinceGoMs: number | null;
}

/** What the ring shows now; null: nothing */
export function countdownView(c: CountdownInput): CountdownView | null {
  if (c.phase === "lights") {
    if (c.lightsOn > 0) {
      const left = Math.max(0, LIGHT_TICKS - Math.min(LIGHT_TICKS, c.lightsOn));
      return { kind: "lights", ticks: LIGHT_TICKS, left, number: left > 0 ? left : null };
    }
    if (c.toLightsS !== null && c.toLightsS > 0 && c.toLightsS <= WAIT_TICKS) {
      const n = Math.ceil(c.toLightsS);
      return { kind: "wait", ticks: WAIT_TICKS, left: n, number: n };
    }
    return null;
  }
  if (c.phase === "racing" && c.rollingStage === "countdown" && c.rollingCountdown !== null) {
    return { kind: "rolling", ticks: ROLLING_TICKS, left: c.rollingCountdown, number: c.rollingCountdown };
  }
  if (c.phase === "racing" && c.rollingStage === null && c.sinceGoMs !== null && c.sinceGoMs >= 0 && c.sinceGoMs < GO_SHOW_MS) {
    return { kind: "go", ticks: 0, left: 0, number: null };
  }
  return null;
}

export type CountdownCue = "pip" | "go" | null;

/** The beep, if any, between the last frame's view and this one's */
export function countdownCue(prev: CountdownView | null, next: CountdownView | null): CountdownCue {
  if (!next) return null;
  if (next.kind === "go") return prev && prev.kind === "lights" ? "go" : null;
  if (next.kind === "wait") {
    const was = prev && prev.kind === "wait" ? prev.left : Infinity;
    return next.left < was && next.left <= WAIT_PIPS_FROM ? "pip" : null;
  }
  if (next.kind === "lights") {
    // A light on: from the wait (the first), or one more than before
    const was = prev && prev.kind === "lights" ? prev.left : LIGHT_TICKS;
    return next.left < was ? "pip" : null;
  }
  return null;
}
