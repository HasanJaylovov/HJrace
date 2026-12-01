/**
 * What became of a time trial lap's upload, from the board's own answer to it (no read of the board after): on the
 * trial's board at a place, not eligible for it and why, not faster than the driver's best there, not sent because
 * automatic posting is off, or failed (with Retry). The HUD's time trial panel says it in a line.
 *
 * No React: scripts/verify/verify-leaderboard.ts checks every state.
 */
import type { LapRecording } from "@/lib/sim/lap-types";
import { challengeMissOf, challengeProblem, type TimeTrialEvent } from "./weekly-challenge";
import type { SubmitResult } from "./leaderboard";
import type { ChallengeTarget } from "./challenge-target";

export type TrialUploadState =
  | { state: "sending" }
  /** On the trial's board: the driver's place there (never 0), and how many drivers it has; null when not said */
  | { state: "uploaded"; place: number | null; total: number | null }
  /** Not a lap of the trial: why, as the board says it (weekly-challenge.ts `CHALLENGE_MISS_TEXT`) */
  | { state: "notEligible"; reason: string }
  /** The board holds a faster lap of the driver's already */
  | { state: "notFaster" }
  /** Automatic posting is off: the lap waits for the player to post it */
  | { state: "autoOff" }
  /** Not posted: why (a board sentence), and whether the game keeps trying by itself */
  | { state: "failed"; reason: string | null; waiting: boolean };

/** The trial's rules a lap missed, as the board would say it (the Worker's own check); null when it is a lap of the trial */
export function trialLapMiss(rec: Pick<LapRecording, "trackId" | "vehicle" | "conditions">, trial: TimeTrialEvent, nowMs: number): string | null {
  return challengeProblem(rec, trial.id, nowMs);
}

/** What the board's answer to a lap sent for trial `eventId` means for it */
export function trialUploadOf(res: SubmitResult, eventId: string): TrialUploadState {
  if (res.ok) {
    if (res.eventError) return { state: "notEligible", reason: res.eventError };
    if (res.event === eventId && res.eventRank !== undefined && res.eventRank >= 1) {
      return { state: "uploaded", place: res.eventRank, total: res.eventTotal ?? null };
    }
    // A board that took it without saying the place (an older Worker)
    return { state: "uploaded", place: null, total: null };
  }
  if (res.notFaster) return { state: "notFaster" };
  // Neither board took it, the trial's for a rule it missed
  if (res.error && challengeMissOf(res.error) !== null) return { state: "notEligible", reason: res.error };
  return { state: "failed", reason: res.error ?? null, waiting: res.unreachable === true };
}

/**
 * The time trial target after an upload put the lap on the trial's board at `place`: the player's best and place
 * from the answer, the leader's time when the place is first. The gap to the place above stays only when nothing moved
 */
export function targetAfterUpload(prev: ChallengeTarget | null, lapTimeMs: number, place: number, permanent: boolean): ChallengeTarget {
  const bestMs = prev?.bestMs != null ? Math.min(prev.bestMs, lapTimeMs) : lapTimeMs;
  const leaderMs = place === 1 ? Math.min(bestMs, prev?.leaderMs ?? bestMs) : (prev?.leaderMs ?? null);
  const unmoved = prev !== null && prev.rank === place && prev.bestMs === bestMs;
  return {
    bestMs,
    leaderMs,
    rank: place,
    gapAboveMs: place === 1 ? null : unmoved ? prev.gapAboveMs : null,
    ...(permanent ? { permanent: true as const } : {}),
  };
}
