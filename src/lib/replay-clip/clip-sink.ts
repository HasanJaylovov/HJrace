/**
 * What the drive (drive-session.ts recordClip) hands a replay clip's encoder (clip-export.ts): the replay is played
 * from `startS` to `endS` at a fixed step of 1 / `fps` s a drawn frame, whatever the screen's rate or the time each
 * frame takes, and each drawn frame is given to `frame` while the canvas still holds it (the same task). While `busy`
 * says the encoder is behind, no frame is drawn and the replay waits.
 */
export interface ClipSink {
  startS: number;
  endS: number;
  fps: number;
  /** Frame `index` of the clip (0 at `startS`), on `canvas` until the task ends */
  frame(canvas: HTMLCanvasElement, index: number): void;
  /** The encoder is behind: the clip waits a frame */
  busy(): boolean;
  /** Every frame has been given */
  done(): void;
  /** Stopped before the end: the replay closed, the game paused or went to the menus, the GPU was lost */
  aborted(): void;
}

/** Frames in a clip of `startS`..`endS` at `fps` */
export const clipFrameCount = (startS: number, endS: number, fps: number): number => Math.max(1, Math.round((endS - startS) * fps));
