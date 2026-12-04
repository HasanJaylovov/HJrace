/**
 * The GT-Like start camera's timing (render/start-orbit.ts films it): while the grid waits for the start, a camera
 * moves round the player's car and hands back to the player's own view before the start begins, so the launch is
 * never filmed from outside. A visual only: the inputs, the physics and the lights carry on as without it. Pure, so
 * scripts/verify/verify-gt-like-hud.ts checks that it always ends before the lights.
 *
 * - Standing start: only where the wait is known (`startNotice.grid`: an online race's grid, an AI race's grid after
 *   qualifying), at least `START_CAMERA_MIN_S` long once the margin is taken off. It ends `START_CAMERA_END_MARGIN_S`
 *   before the first light at the latest, and at once if the clock to the lights jumps under that margin or a light
 *   comes on. An AI race without qualifying starts its lights at once: there is no wait, so no camera.
 * - Rolling start: during the formation only, for `START_CAMERA_ROLLING_S` at most, and never into the "get ready"
 *   stage before the countdown.
 * - Once per start: a camera that ended (or was cut) never comes back before the next start. The career's pre-race show
 *   at the same start takes its place: once the show has played at a start, this camera never runs at it.
 */
import type { RollingFormationStage } from "@/types/f1";

/** The camera hands back at least this long before the first light (s) */
export const START_CAMERA_END_MARGIN_S = 1.5;
/** A wait shorter than this (after the margin) gets no camera: a cut out and straight back reads as a glitch (s) */
export const START_CAMERA_MIN_S = 2.5;
/** The longest a standing start's camera runs (s) */
export const START_CAMERA_MAX_S = 9;
/** The longest a rolling start's camera runs: the player is driving the formation (s) */
export const START_CAMERA_ROLLING_S = 6;

export interface StartCameraFrame {
  /** The setting on, the GT-Like layout drawn, driving (not the menus, a replay or a headset) */
  enabled: boolean;
  /** The career's pre-race show is playing */
  showPlaying: boolean;
  /** The race's phase (`RaceStatus.phase`); undefined outside a race */
  phase: "lights" | "racing" | "finished" | undefined;
  /** Start lights lit */
  lightsOn: number;
  /** Seconds to the first light while the grid stands (`startNotice.grid`'s `leftS`); null: not known */
  toLightsS: number | null;
  /** A rolling start's formation stage, while there is one */
  rollingStage: RollingFormationStage | null;
  /** Seconds since the last frame (0 while paused) */
  dtS: number;
}

export interface StartCameraShot {
  active: boolean;
  /** How far through the shot (0..1) */
  progress: number;
  /** Seconds since the shot began */
  elapsedS: number;
  kind: "standing" | "rolling" | null;
}

const IDLE_SHOT: StartCameraShot = Object.freeze({ active: false, progress: 0, elapsedS: 0, kind: null }) as StartCameraShot;

export class StartCameraPlan {
  /** "idle": waiting for a start; "running"; "done": this start had its camera (or may not have one) */
  private state: "idle" | "running" | "done" = "idle";
  private kind: "standing" | "rolling" | null = null;
  private elapsedS = 0;
  private lengthS = 0;
  private readonly shot: StartCameraShot = { active: false, progress: 0, elapsedS: 0, kind: null };

  /** Whether the camera is filming now */
  get active(): boolean {
    return this.state === "running";
  }

  update(f: StartCameraFrame): StartCameraShot {
    const standingWait = f.phase === "lights";
    const rolling = f.phase === "racing" && f.rollingStage !== null;
    // Past the start (or no race): the next start may have its camera
    if (!standingWait && !rolling) {
      this.state = "idle";
      this.kind = null;
      return IDLE_SHOT;
    }
    // The show at this start takes the camera's place, now and for the rest of this start
    if (f.showPlaying || (!f.enabled && this.state === "running")) {
      this.state = "done";
      return IDLE_SHOT;
    }
    if (this.state === "idle") {
      if (!f.enabled) return IDLE_SHOT;
      if (standingWait) {
        // A light already on, or no known wait long enough: this start has no camera
        const room = f.toLightsS !== null && f.lightsOn === 0 ? f.toLightsS - START_CAMERA_END_MARGIN_S : -1;
        if (f.lightsOn > 0) this.state = "done";
        if (room < START_CAMERA_MIN_S) return IDLE_SHOT;
        this.begin("standing", Math.min(START_CAMERA_MAX_S, room));
      } else {
        // Only from the formation: once the "get ready" stage is up, too late
        if (f.rollingStage !== "formation") {
          this.state = "done";
          return IDLE_SHOT;
        }
        this.begin("rolling", START_CAMERA_ROLLING_S);
      }
    }
    if (this.state !== "running") return IDLE_SHOT;
    this.elapsedS += Math.max(0, Number.isFinite(f.dtS) ? f.dtS : 0);
    // Hard stops, every frame: a light on, the clock to the lights under the margin, the formation's next stage
    const stop =
      this.elapsedS >= this.lengthS ||
      !f.enabled ||
      (this.kind === "standing" && (!standingWait || f.lightsOn > 0 || f.toLightsS === null || f.toLightsS <= START_CAMERA_END_MARGIN_S)) ||
      (this.kind === "rolling" && (!rolling || f.rollingStage !== "formation"));
    if (stop) {
      this.state = "done";
      return IDLE_SHOT;
    }
    this.shot.active = true;
    this.shot.kind = this.kind;
    this.shot.elapsedS = this.elapsedS;
    this.shot.progress = Math.min(1, this.elapsedS / Math.max(1e-6, this.lengthS));
    return this.shot;
  }

  /** A restart, a new session: forget the start under way */
  reset(): void {
    this.state = "idle";
    this.kind = null;
    this.elapsedS = 0;
  }

  private begin(kind: "standing" | "rolling", lengthS: number): void {
    this.state = "running";
    this.kind = kind;
    this.elapsedS = 0;
    this.lengthS = lengthS;
  }
}
