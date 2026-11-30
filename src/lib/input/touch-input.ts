/**
 * Shared touch-control state. TouchControls writes it on pointer events and the
 * game loop reads it every frame, so nothing here goes through React.
 */

export interface TouchInputState {
  /** True while the TouchControls overlay is mounted */
  active: boolean;
  /** 0..1 (slider pedal) */
  throttle: number;
  /** 0..1 (slider pedal) */
  brake: number;
  /** -1 (full left) .. 1 (full right) (slider or tilt) */
  steer: number;
  /** True while an analogue steering control (slider or ready device tilt) is driving `steer` */
  analogSteerActive: boolean;
  /** Digital touch buttons (Buttons layout; routed through the same smooth ramps / steering assist as keys) */
  steerLeft: boolean;
  steerRight: boolean;
  throttleBtn: boolean;
  brakeBtn: boolean;
  /** set true for one frame by a button tap; the consumer clears them */
  shiftUp: boolean;
  /** set true for one frame by a button tap; the consumer clears them */
  shiftDown: boolean;
  /** One-shot: the Reverse button, straight into reverse past neutral */
  reverse: boolean;
  /** One-shot: the Drive button, straight into first out of reverse */
  drive: boolean;
  /** set true for one frame by a button tap; the consumer clears them */
  boost: boolean;
  /** One-shot: use the Overtake earned in a race, or stop using it */
  overtake: boolean;
  /** set true for one frame by a button tap; the consumer clears them */
  aero: boolean;
}

/** Module singleton read by the game loop */
export const touchInput: TouchInputState = {
  active: false,
  throttle: 0,
  brake: 0,
  steer: 0,
  analogSteerActive: false,
  steerLeft: false,
  steerRight: false,
  throttleBtn: false,
  brakeBtn: false,
  shiftUp: false,
  shiftDown: false,
  reverse: false,
  drive: false,
  boost: false,
  overtake: false,
  aero: false,
};

/** Zero every value and clear the active flag */
export function resetTouchInput(): void {
  touchInput.active = false;
  touchInput.throttle = 0;
  touchInput.brake = 0;
  touchInput.steer = 0;
  touchInput.analogSteerActive = false;
  touchInput.steerLeft = false;
  touchInput.steerRight = false;
  touchInput.throttleBtn = false;
  touchInput.brakeBtn = false;
  touchInput.shiftUp = false;
  touchInput.shiftDown = false;
  touchInput.reverse = false;
  touchInput.drive = false;
  touchInput.boost = false;
  touchInput.overtake = false;
  touchInput.aero = false;
}

/**
 * Whether a finger still on the screen started on a control. A touch keeps the element it started on as its target
 * until it lifts, so a control still held by a touch when no remaining finger started on it has missed that finger's
 * lift (#287).
 */
export function fingerStillOn(touches: ArrayLike<{ target: EventTarget | null }>, isOn: (target: EventTarget) => boolean): boolean {
  for (let i = 0; i < touches.length; i++) {
    const target = touches[i].target;
    if (target && isOn(target)) return true;
  }
  return false;
}

/** True on devices whose primary pointer is coarse (phones / tablets) */
export function isTouchDevice(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(pointer: coarse)").matches;
}

/**
 * Tilt either way of level that steers nothing, in degrees (Settings > Controls > Touch > Tilt dead zone). 2° is how
 * tilt always steered; 0 steers from the first fraction of a degree, sensor noise and all.
 */
export const TILT_DEAD_ZONE_DEFAULT_DEG = 2;
export const TILT_DEAD_ZONE_MAX_DEG = 5;

/**
 * How far the screen is turned from the frame the motion sensors report in, in degrees, for tiltToSteer. The legacy
 * window.orientation comes first: wherever it exists it is measured from the same frame as beta and gamma, while
 * iPadOS Safari reports screen.orientation.angle 0 in landscape with its sensors still in the portrait frame, so
 * tilting forward and back steered there (#241). Without it, screen.orientation.angle; without either, 0.
 */
export function sensorFrameAngle(screenAngle: number | undefined, legacyAngle: number | undefined): number {
  if (typeof legacyAngle === "number" && Number.isFinite(legacyAngle)) return legacyAngle;
  if (typeof screenAngle === "number" && Number.isFinite(screenAngle)) return screenAngle;
  return 0;
}

/**
 * Steering −1..1 from device tilt. Landscape uses beta (sign from the orientation angle), portrait uses gamma. Nothing
 * inside the dead zone; past it, steering grows evenly to full lock at ±rangeDeg. Returns 0 when the axis is
 * unavailable.
 */
export function tiltToSteer(
  e: { alpha: number | null; beta: number | null; gamma: number | null },
  orientationAngleDeg: number,
  rangeDeg: number,
  deadZoneDeg: number = TILT_DEAD_ZONE_DEFAULT_DEG,
): number {
  const angle = ((orientationAngleDeg % 360) + 360) % 360;
  const landscape = angle === 90 || angle === 270;
  const raw = landscape ? e.beta : e.gamma;
  const sign = landscape ? (angle === 90 ? 1 : -1) : angle === 180 ? -1 : 1;
  const dead = Number.isFinite(deadZoneDeg) ? Math.min(TILT_DEAD_ZONE_MAX_DEG, Math.max(0, deadZoneDeg)) : TILT_DEAD_ZONE_DEFAULT_DEG;

  if (raw === null || !Number.isFinite(raw) || rangeDeg <= dead) return 0;

  const magnitude = Math.abs(raw) - dead;
  if (magnitude <= 0) return 0;

  const steer = sign * Math.sign(raw) * Math.min(1, magnitude / (rangeDeg - dead));
  return steer;
}

interface DeviceOrientationEventWithPermission {
  requestPermission?: () => Promise<"granted" | "denied">;
}

/**
 * iOS requires DeviceOrientationEvent.requestPermission() from a user gesture. Resolves true
 * when tilt is usable (granted, or no permission step needed), false otherwise.
 */
export async function requestTiltPermission(): Promise<boolean> {
  if (typeof window === "undefined" || typeof DeviceOrientationEvent === "undefined") return false;
  const DOE = DeviceOrientationEvent as unknown as DeviceOrientationEventWithPermission;
  if (typeof DOE.requestPermission !== "function") return true;
  try {
    return (await DOE.requestPermission()) === "granted";
  } catch {
    return false;
  }
}
