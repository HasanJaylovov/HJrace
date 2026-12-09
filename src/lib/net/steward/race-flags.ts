/**
 * Race control's flags over a private room's whole race, shown by its race director: a full-course yellow (every car
 * at a speed limit), a virtual safety car (every car slower than a reference pace, on a time delta), a red flag (the
 * race stopped: slow, back to the pit lane) and an early chequered flag (the race ends at the end of the leader's lap).
 *
 * The host keeps the flag in its lobby (wire.ts `raceFlag`), so every car and spectator has it. Each car judges its own
 * speed under it, as it judges its own jump start: a car too fast for long enough takes a time penalty, which goes
 * with its finish. Nothing of this runs on a server.
 *
 * A director who waves green ends a yellow, a safety car or a red flag GREEN_DELAY_S later ("ending"): the rules hold
 * until then, so nobody is caught out by a green they had no time to see.
 *
 * No three.js and no DOM.
 */
import type { RaceFlagKind, RaceFlagRequest, RaceFlagState } from '../wire';
import { FCY_LIMITS_KMH } from '../wire';
import { VSC_INITIAL_DELTA_S, VSC_PENALTY_SECONDS, VSC_VIOLATION_HOLD_S, VSC_VIOLATION_MARGIN_S, vscReferenceSpeedMs } from '../../sim/vsc';

/** A director's green comes this long after it is called (s) */
export const GREEN_DELAY_S = 10;
/** Time to slow down after a full-course yellow or a red flag is shown (s): network delay and braking from top speed */
export const FLAG_GRACE_S = 10;
/** … and after a virtual safety car (its delta starts with a buffer, VSC_INITIAL_DELTA_S) */
export const VSC_FLAG_GRACE_S = 6;
/** Over a full-course yellow's limit by more than this (km/h) for FCY_HOLD_S counts as speeding */
export const FCY_TOLERANCE_KMH = 5;
export const FCY_HOLD_S = 2;
/** The speed limit under a red flag, on the way back to the pit lane (km/h) */
export const RED_LIMIT_KMH = 80;
/** A car speeding under a flag is penalised at most once in this long (s) */
export const FLAG_PENALTY_COOLDOWN_S = 10;
/**
 * Time a car can bank under a virtual safety car by going slower than its pace (s). An AI race's lasts half a minute
 * and banks up to 15 s; a director's can run for laps, and a big bank would buy a lap at racing speed.
 */
export const VSC_MAX_BANK_S = 4;
/** A penalty for speeding under a flag (s) */
export const FLAG_PENALTY_S = VSC_PENALTY_SECONDS;

/** The flag as it stands at a race time: a yellow, a safety car or a red flag past its green is green */
export interface FlagNow {
  kind: RaceFlagKind;
  /** Green is called and comes in `greenInS` (s): the rules hold until then */
  ending: boolean;
  greenInS?: number;
  /** Full-course yellow or red flag: the speed limit (km/h) */
  limitKmh?: number;
  /** Seconds since the flag was shown */
  sinceS: number;
}

export function flagNow(flag: RaceFlagState | null | undefined, raceTimeS: number): FlagNow {
  if (!flag) return { kind: 'green', ending: false, sinceS: raceTimeS };
  const sinceS = Math.max(0, raceTimeS - flag.atS);
  if (flag.greenAtS !== undefined && raceTimeS >= flag.greenAtS) return { kind: 'green', ending: false, sinceS: raceTimeS - flag.greenAtS };
  const limitKmh = flag.kind === 'fcy' ? (flag.limitKmh ?? FCY_LIMITS_KMH[1]) : flag.kind === 'red' ? RED_LIMIT_KMH : undefined;
  return {
    kind: flag.kind,
    ending: flag.greenAtS !== undefined,
    ...(flag.greenAtS !== undefined ? { greenInS: Math.max(0, flag.greenAtS - raceTimeS) } : {}),
    ...(limitKmh !== undefined ? { limitKmh } : {}),
    sinceS,
  };
}

/**
 * The race director's full-course yellow or red flag is up: its own banner says so (RaceFlagBanner), so a layout's
 * plain yellow-flag chip stands down. The status's `yellow` stays on for the timing towers' flag
 */
export const directorFlagBanner = (raceFlag: { kind: RaceFlagKind } | undefined): boolean => raceFlag?.kind === 'fcy' || raceFlag?.kind === 'red';

/** The race is neutralised: no racing, no overtaking aids */
export const neutralised = (f: FlagNow): boolean => f.kind === 'fcy' || f.kind === 'vsc' || f.kind === 'red';

/**
 * The host's next flag for a director's request at race time `raceTimeS`; null when it changes nothing (green while
 * green, a second chequered flag, anything after the chequered flag). `leaderLaps`: laps the leader has completed
 */
export function nextFlag(
  current: RaceFlagState | null | undefined,
  request: RaceFlagRequest,
  raceId: string,
  raceTimeS: number,
  leaderLaps: number,
): RaceFlagState | null {
  if (current && current.id !== raceId) current = null;
  const now = flagNow(current, raceTimeS);
  if (now.kind === 'chequered') return null;
  const n = (current?.n ?? 0) + 1;
  switch (request.kind) {
    case 'green':
      if (!current || now.kind === 'green' || now.ending) return null;
      return { ...current, n, greenAtS: raceTimeS + GREEN_DELAY_S };
    case 'fcy':
      if (now.kind === 'fcy' && !now.ending && now.limitKmh === request.limitKmh) return null;
      return { id: raceId, kind: 'fcy', n, atS: raceTimeS, limitKmh: request.limitKmh };
    case 'vsc':
    case 'red':
      if (now.kind === request.kind && !now.ending) return null;
      return { id: raceId, kind: request.kind, n, atS: raceTimeS };
    case 'chequered':
      return { id: raceId, kind: 'chequered', n, atS: raceTimeS, laps: Math.max(1, Math.floor(leaderLaps) + 1) };
  }
}

/** What the player's car is under, for the HUD */
export interface FlagJudgeView {
  now: FlagNow;
  /** Virtual safety car: the live delta (s; negative: too fast) */
  deltaS?: number;
  /** The reference speed here (km/h): a virtual safety car's pace, a yellow's or red flag's limit */
  targetKmh?: number;
  /** Time left before speeding counts (s) */
  graceS: number;
  /** The car is too fast now */
  speeding: boolean;
}

export interface FlagJudgeInput {
  dtS: number;
  raceTimeS: number;
  speedMs: number;
  /** The car's own racing speed here (km/h): a virtual safety car's pace is a share of it */
  ownKmh: number;
  /** In the pit lane: its own limiter rules */
  inPit: boolean;
  /** Judged: racing, not finished, not out, the room's penalties on */
  judged: boolean;
}

/** One car's own judging under the race's flag; a penalty (s) when it speeds too long */
export class FlagJudge {
  private flag: RaceFlagState | null = null;
  private deltaS = VSC_INITIAL_DELTA_S;
  private overS = 0;
  private cooldownS = 0;
  private lastView: FlagJudgeView = { now: flagNow(null, 0), graceS: 0, speeding: false };

  /** The race's flag (from the host's lobby); a new one starts its own grace and delta */
  set(flag: RaceFlagState | null | undefined): void {
    const next = flag ?? null;
    if (next?.n === this.flag?.n && next?.id === this.flag?.id) return;
    const kindChanged = next?.kind !== this.flag?.kind || next?.atS !== this.flag?.atS;
    this.flag = next;
    if (kindChanged) {
      this.deltaS = VSC_INITIAL_DELTA_S;
      this.overS = 0;
    }
  }

  get current(): RaceFlagState | null {
    return this.flag;
  }

  /** One frame; returns a penalty (s) on the frame the car earns one, else 0 */
  tick(inp: FlagJudgeInput): number {
    const now = flagNow(this.flag, inp.raceTimeS);
    if (this.cooldownS > 0) this.cooldownS = Math.max(0, this.cooldownS - inp.dtS);
    if (!neutralised(now)) {
      this.overS = 0;
      this.lastView = { now, graceS: 0, speeding: false };
      return 0;
    }
    const grace = now.kind === 'vsc' ? VSC_FLAG_GRACE_S : FLAG_GRACE_S;
    const graceS = Math.max(0, grace - now.sinceS);
    let speeding = false;
    let deltaS: number | undefined;
    let targetKmh: number | undefined;
    if (now.kind === 'vsc') {
      const refMs = vscReferenceSpeedMs(inp.ownKmh);
      targetKmh = refMs * 3.6;
      // Driving at the reference holds the delta; slower gains time, faster loses it (as an AI race's, vsc.ts)
      if (!inp.inPit) this.deltaS = Math.max(-10, Math.min(VSC_MAX_BANK_S, this.deltaS + (1 - Math.max(0, inp.speedMs) / refMs) * inp.dtS));
      deltaS = this.deltaS;
      speeding = this.deltaS < -VSC_VIOLATION_MARGIN_S;
    } else {
      targetKmh = now.limitKmh;
      speeding = !inp.inPit && inp.speedMs * 3.6 > (now.limitKmh ?? RED_LIMIT_KMH) + FCY_TOLERANCE_KMH;
    }
    this.lastView = { now, ...(deltaS !== undefined ? { deltaS } : {}), ...(targetKmh !== undefined ? { targetKmh } : {}), graceS, speeding };
    if (!inp.judged || graceS > 0 || inp.inPit) {
      this.overS = 0;
      return 0;
    }
    if (speeding) this.overS += inp.dtS;
    else this.overS = Math.max(0, this.overS - inp.dtS * 1.5);
    const hold = now.kind === 'vsc' ? VSC_VIOLATION_HOLD_S : FCY_HOLD_S;
    if (this.overS >= hold && this.cooldownS <= 0) {
      this.overS = 0;
      this.cooldownS = FLAG_PENALTY_COOLDOWN_S;
      return FLAG_PENALTY_S;
    }
    return 0;
  }

  view(): FlagJudgeView {
    return this.lastView;
  }
}
