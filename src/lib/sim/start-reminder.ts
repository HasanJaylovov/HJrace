/**
 * The start of a multiplayer race the player is waiting for (issue #222): a clock to its lights while they drive around
 * before it, and one reminder 30 s before them with the launch tip. A scheduled race starts by the clock, and a room's
 * race when its qualifying runs out, so a player on a manual start (or under a rolling start's speed limit) needs to
 * know when, or the start costs them 5 or 10 s. The session feeds this the seconds to the lights each frame, the HUD
 * draws what it says. No three.js, no DOM.
 */
import type { RaceStartMode } from './race-start';

/** The reminder comes as the clock passes this many seconds to the lights */
export const START_REMINDER_S = 30;
/** … and stays up while the clock runs this much further, unless the grid forms first (s) */
export const START_REMINDER_SHOWN_S = 8;
/**
 * A frame that first finds the clock this far past 30 s (s) is too late for "30 s": the tab was in the background, or
 * the circuit was loading. It is wide enough for a long frame or the start time moving a little on a reconnect
 */
export const START_REMINDER_LATE_S = 3;

/**
 * What the start asks of the player: a manual launch (clutch and revs through the lights, a jump start costs time), a
 * rolling start (hold the formation speed until green, over it costs time), or an assisted launch (held on the grid
 * until lights out: nothing to get wrong)
 */
export type StartLaunch = 'manual' | 'rolling' | 'assisted';

/**
 * The launch a multiplayer start asks for, as the session decides it at the lights (drive-session's mpManualStart): a
 * rolling start is rolling; otherwise an automatic gearbox is always held, and the room's Launch setting wins over the
 * player's own (a scheduled race has none, so the player's own decides).
 */
export function startLaunch(start: {
  startType?: 'standing' | 'rolling';
  /** The room's Launch setting (none for a scheduled race) */
  manualStart?: boolean;
  /** The player's own Launch setting */
  ownLaunch: RaceStartMode;
  autoGearbox: boolean;
}): StartLaunch {
  if (start.startType === 'rolling') return 'rolling';
  if (start.autoGearbox) return 'assisted';
  return (start.manualStart ?? start.ownLaunch === 'manual') ? 'manual' : 'assisted';
}

/**
 * Whether the reminder is due on this frame, from the seconds to the lights on the last frame (`prevLeftS`, null on
 * the first sight of this start) and now. It is due as the clock passes 30 s: never on the first sight (a player who
 * joins with less than 30 s left gets only the clock), and not on a frame that finds the clock well past 30 s.
 */
export function startReminderDue(prevLeftS: number | null, leftS: number): boolean {
  return prevLeftS !== null && prevLeftS > START_REMINDER_S && leftS <= START_REMINDER_S && leftS > START_REMINDER_S - START_REMINDER_LATE_S;
}

/** What the HUD shows of the start this frame */
export interface StartReminderFrame {
  /** The reminder came on this frame: the session plays its cue */
  remind: boolean;
  /** The reminder is up */
  showing: boolean;
}

const NONE: StartReminderFrame = { remind: false, showing: false };

/**
 * Follows one start after another through the frames: the reminder comes once per start (a scheduled race's slot, a
 * room's qualifying session), and a start time that moves back above 30 s (a reconnect stamps it again) does not bring
 * it back. A new start, or none, arms it again.
 */
export class StartReminderWatch {
  private key: string | null = null;
  private prevLeftS: number | null = null;
  private remindedAtS: number | null = null;

  reset(): void {
    this.key = null;
    this.prevLeftS = null;
    this.remindedAtS = null;
  }

  /**
   * One frame: the start being waited for (`key` names it) and the seconds to its lights, or null for either when
   * there is none to wait for (no race entered, the grid already formed)
   */
  update(key: string | null, leftS: number | null): StartReminderFrame {
    if (key === null || leftS === null || !Number.isFinite(leftS)) {
      this.reset();
      return NONE;
    }
    if (key !== this.key) {
      this.reset();
      this.key = key;
    }
    let remind = false;
    if (this.remindedAtS === null && startReminderDue(this.prevLeftS, leftS)) {
      this.remindedAtS = leftS;
      remind = true;
    }
    this.prevLeftS = leftS;
    const showing = this.remindedAtS !== null && leftS > 0 && leftS > this.remindedAtS - START_REMINDER_SHOWN_S;
    return { remind, showing };
  }
}

/**
 * The key a scheduled race's start goes by: its start time to the minute. Slots start on whole minutes, so the trip
 * time a reconnect adds to the start time never moves it to another key, and the next race always has another
 */
export const scheduledStartKey = (startsMs: number): string => `race:${Math.round(startsMs / 60_000)}`;
