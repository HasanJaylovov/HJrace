import * as THREE from "three";
import type { PadLike } from "@/lib/input/device-input";
import { OVERLAY_LAYER } from "./layers";

/**
 * What the showroom's camera does: a slow turntable round the car, a cut sequence of filmed shots, or the viewer, which
 * the player turns, tilts and zooms (the turntable takes input too, then carries on by itself)
 */
export type ShowroomShot = "turntable" | "cinematic" | "viewer";
/** Where the car sits on screen, clear of the showroom's text: the camera's view is offset, the car is never moved */
export type ShowroomFrame = "left" | "center" | "right";

export interface ShowroomState {
  shot: ShowroomShot;
  frame: ShowroomFrame;
}

/** The car as drawn: its root sits at road level, facing +Z */
export interface ShowroomCar {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  wheelbaseM: number;
  /** A front wheel's centre, world space (either side), when the model has one */
  frontWheel: THREE.Vector3 | null;
}

export interface ShowroomView {
  width: number;
  height: number;
  dt: number;
  /** Reduced motion: no spin, no cuts, one held frame */
  still: boolean;
  fogDensity: number;
}


/** How long each filmed shot runs before the cut (s) */
const SHOT_S = 6.5;
const SHOT_COUNT = 6;
/** The turntable's spin, and the viewer's once left alone (rad/s) */
const TURNTABLE_SPIN = 0.13;
const VIEWER_IDLE_RATE = 0.06;
/** Left alone this long the turntable starts turning again (s), and the viewer this long */
const TURNTABLE_RESUME_S = 2.5;
const VIEWER_RESUME_S = 10;
const STICK_DEAD = 0.15;
/** How high above the floor the camera may go in the garage (m): under its roof bars at 6.9 m */
const ROOF_CLEAR_M = 5.9;

const clamp = THREE.MathUtils.clamp;
const ease = (x: number) => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * The showroom's camera, in the garage (showroom-garage.ts): it takes the view from the menus' orbit while the showroom
 * is open, as the pre-race show and the podium do. Framed from the car's own size (its wheelbase), so a road hatchback
 * and an F1 car fill the shot alike, and kept inside the hall, in the hall's own plane.
 */
export class ShowroomDirector {
  private state: ShowroomState | null = null;
  private placing = false;
  /** Orbit about the car: yaw from its nose towards its left, pitch above level, zoom on the fitted distance */
  private yaw = 0.8;
  private pitch = 0.14;
  private zoom = 1;
  private yawVel = 0;
  private pitchVel = 0;
  private pendingYaw = 0;
  private pendingPitch = 0;
  private pendingZoom = 0;
  /** Since the player last turned the camera (s) */
  private idleS = 99;
  /** Into the current filmed shot (s), and which */
  private shotS = 0;
  private shot = 0;
  private readonly fwd = new THREE.Vector3();
  /** The car's up: the hall stands on the road's slope as the car does (showroom-garage.ts place) */
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly left = new THREE.Vector3();
  private readonly pos = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private fov = 30;

  get active(): boolean {
    return this.state !== null;
  }

  setState(next: ShowroomState | null): void {
    const was = this.state;
    if (next && (!was || was.shot !== next.shot)) {
      this.shotS = 0;
      this.shot = 0;
      if (next.shot === "viewer") this.idleS = 0;
      else this.idleS = 99;
      this.yawVel = 0;
      this.pitchVel = 0;
    }
    if (next && !was) {
      // Opened: the front quarter, a little above the car
      this.yaw = 0.8;
      this.pitch = 0.14;
      this.zoom = 1;
    }
    this.state = next;
  }

  /** The player turned (rad), tilted (rad) or zoomed (log scale: +0.1 is 10 % further) the camera */
  nudge(yaw: number, pitch: number, zoom: number): void {
    this.pendingYaw += yaw;
    this.pendingPitch += pitch;
    this.pendingZoom += zoom;
    this.idleS = 0;
  }

  /** The right stick turns and tilts, the triggers zoom (read once a frame, while the showroom is up) */
  padInput(pads: readonly PadLike[], dt: number): void {
    if (!this.state || this.state.shot === "cinematic") return;
    for (const p of pads) {
      const x = p.axes[2] ?? 0;
      const y = p.axes[3] ?? 0;
      const lt = p.buttons[6]?.value ?? 0;
      const rt = p.buttons[7]?.value ?? 0;
      const sx = Math.abs(x) > STICK_DEAD ? x : 0;
      const sy = Math.abs(y) > STICK_DEAD ? y : 0;
      const z = (lt > 0.1 ? lt : 0) - (rt > 0.1 ? rt : 0);
      if (sx || sy || z) this.nudge(-sx * 2.2 * dt, sy * 1.3 * dt, z * 1.2 * dt);
    }
  }

  /** Places the camera for this frame; false when the showroom is not up (the menus' orbit films the car) */
  placeCamera(camera: THREE.PerspectiveCamera, car: ShowroomCar | null, view: ShowroomView): boolean {
    const state = this.state;
    if (!state || !car) {
      if (this.placing) {
        this.placing = false;
        camera.layers.enable(OVERLAY_LAYER);
        camera.clearViewOffset();
        camera.updateProjectionMatrix();
      }
      return false;
    }
    this.placing = true;
    const dt = Math.min(0.1, Math.max(0, view.dt));
    this.idleS += dt;
    this.carAxes(car.quaternion);
    // Length from the wheelbase (bodies run about 1.6 wheelbases nose to tail)
    const length = clamp(car.wheelbaseM * 1.62, 3.2, 6.2);
    const aspect = view.width / Math.max(1, view.height);
    // Beside the text: on wide screens either side; below that only on the left, beside a column that keeps its place
    const framed = state.frame === "left" || (state.frame === "right" && view.width >= 1024);

    if (state.shot === "cinematic") this.filmed(car, length, dt, view.still);
    else this.orbit(car, length, aspect, framed, dt, state.shot === "viewer", view.still);

    camera.position.copy(this.pos);
    camera.up.copy(this.up);
    camera.lookAt(this.look);
    camera.fov = this.fov;
    camera.layers.disable(OVERLAY_LAYER);
    if (framed) {
      const w = view.width;
      const shift = w >= 1024 ? 0.17 : 0.24;
      camera.setViewOffset(w, view.height, (state.frame === "right" ? -1 : 1) * w * shift, 0, w, view.height);
    } else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    return true;
  }

  private orbit(car: ShowroomCar, length: number, aspect: number, framed: boolean, dt: number, viewer: boolean, still: boolean): void {
    // Input: what the player moved this frame lands at once (a drag follows the finger), and flings on after
    if (dt > 0 && (this.pendingYaw !== 0 || this.pendingPitch !== 0)) {
      this.yawVel = THREE.MathUtils.lerp(this.yawVel, this.pendingYaw / dt, 0.5);
      this.pitchVel = THREE.MathUtils.lerp(this.pitchVel, this.pendingPitch / dt, 0.5);
      this.yaw += this.pendingYaw;
      this.pitch += this.pendingPitch;
    } else {
      const decay = Math.exp(-5 * dt);
      this.yawVel *= decay;
      this.pitchVel *= decay;
      this.yaw += this.yawVel * dt;
      this.pitch += this.pitchVel * dt;
    }
    this.zoom = clamp(this.zoom * Math.exp(this.pendingZoom), viewer ? 0.42 : 0.7, viewer ? 1.8 : 1.4);
    this.pendingYaw = 0;
    this.pendingPitch = 0;
    this.pendingZoom = 0;
    // Left alone, it turns by itself again, eased in
    if (!still) {
      const auto = ease((this.idleS - (viewer ? VIEWER_RESUME_S : TURNTABLE_RESUME_S)) / 3);
      this.yaw += (viewer ? VIEWER_IDLE_RATE : TURNTABLE_SPIN) * auto * dt;
    }
    this.yaw = Math.atan2(Math.sin(this.yaw), Math.cos(this.yaw));

    this.fov = viewer ? 34 : 32;
    const tanHalfV = Math.tan(THREE.MathUtils.degToRad(this.fov / 2));
    // Fit the car's length across a share of the screen's width (less where the text takes a side), and its height
    const fill = framed ? 0.5 : aspect < 1 ? 0.86 : 0.62;
    const fitW = (length * 0.5 + 0.5) / (tanHalfV * aspect * fill);
    const fitH = 1.4 / tanHalfV;
    const fit = Math.max(fitW, fitH, length * 0.9 + 1.6);
    // The camera stays inside the hall (showroom-garage.ts: 36 × 40 m)
    const r = Math.min(Math.max(fit * this.zoom, length * 0.5 + 1.1), 15.5);
    // Never under the road, never straight down
    const targetH = 0.5;
    const minPitch = Math.asin(clamp((0.22 - targetH) / r, -0.9, 0.9));
    // ... and under the roof's light bars
    const roofPitch = Math.asin(clamp((ROOF_CLEAR_M - targetH) / r, -0.9, 0.99));
    const maxPitch = Math.min(viewer ? 1.25 : 0.6, roofPitch);
    this.pitch = clamp(this.pitch, minPitch, maxPitch);
    if (this.pitch === minPitch || this.pitch === maxPitch) this.pitchVel = 0;

    const cp = Math.cos(this.pitch);
    this.look.copy(car.position).addScaledVector(this.up, targetH);
    this.pos
      .copy(this.look)
      .addScaledVector(this.fwd, Math.cos(this.yaw) * r * cp)
      .addScaledVector(this.left, Math.sin(this.yaw) * r * cp)
      .addScaledVector(this.up, Math.sin(this.pitch) * r);
  }

  /** The filmed shots, cut one to the next */
  private filmed(car: ShowroomCar, length: number, dt: number, still: boolean): void {
    if (!still) {
      this.shotS += dt;
      if (this.shotS >= SHOT_S) {
        this.shotS -= SHOT_S;
        this.shot = (this.shot + 1) % SHOT_COUNT;
      }
    }
    const u = still ? 0 : this.shotS / SHOT_S;
    const c = car.position;
    const L = length;
    // The shots stand on alternate sides of the car
    const side = this.a.copy(this.left).multiplyScalar(this.shot % 2 === 0 ? 1 : -1);
    switch (this.shot) {
      case 0: {
        // Low on the front quarter, pushing in
        this.pos.copy(c).addScaledVector(this.fwd, L * 0.9 + 2.4 - 1.1 * u).addScaledVector(side, L * 0.55).addScaledVector(this.up, 0.42);
        this.look.copy(c).addScaledVector(this.fwd, L * 0.12).addScaledVector(this.up, 0.35);
        this.fov = 30;
        break;
      }
      case 1: {
        // Down the side in profile, tracking nose to tail
        this.pos.copy(c).addScaledVector(side, L * 1.6 + 2).addScaledVector(this.fwd, L * (0.4 - 0.8 * u)).addScaledVector(this.up, 0.62);
        this.look.copy(c).addScaledVector(this.fwd, L * (0.22 - 0.44 * u)).addScaledVector(this.up, 0.42);
        this.fov = 26;
        break;
      }
      case 2: {
        // The front wheel close, the camera sliding round to it
        const w = car.frontWheel;
        if (w) {
          const lat = this.b.copy(w).sub(c).dot(this.left);
          const wheel = this.b.copy(w);
          if (Math.sign(lat) !== (this.shot % 2 === 0 ? 1 : -1)) wheel.addScaledVector(this.left, -2 * lat);
          this.pos.copy(wheel).addScaledVector(side, 1.55 - 0.4 * u).addScaledVector(this.fwd, 1.7 - 1.3 * u).addScaledVector(this.up, 0.3);
          this.look.copy(wheel).addScaledVector(this.up, 0.04);
          this.fov = 32;
        } else {
          this.pos.copy(c).addScaledVector(this.fwd, L * 0.6 + 1.4).addScaledVector(side, 1.6).addScaledVector(this.up, 0.3);
          this.look.copy(c).addScaledVector(this.fwd, L * 0.3).addScaledVector(this.up, 0.25);
          this.fov = 30;
        }
        break;
      }
      case 3: {
        // The rear quarter, turning slowly round the tail
        const ang = Math.PI - 0.7 + 0.35 * u;
        const r = L * 1.0 + 2.6;
        this.pos.copy(c).addScaledVector(this.fwd, Math.cos(ang) * r).addScaledVector(side, Math.sin(ang) * r).addScaledVector(this.up, 0.95);
        this.look.copy(c).addScaledVector(this.fwd, -L * 0.1).addScaledVector(this.up, 0.4);
        this.fov = 30;
        break;
      }
      case 4: {
        // High above, the plan of the car turning under the camera
        const ang = 0.5 + 0.55 * u;
        const r = L * 0.55;
        this.pos.copy(c).addScaledVector(this.fwd, -Math.cos(ang) * r).addScaledVector(side, Math.sin(ang) * r).addScaledVector(this.up, ROOF_CLEAR_M);
        this.look.copy(c);
        // Under the roof the camera is low for a plan view: a wide lens keeps the whole car in it
        this.fov = 54;
        break;
      }
      default: {
        // Head on down a long lens, closing in
        this.pos.copy(c).addScaledVector(this.fwd, L * 2 + 4.5 - 2 * u).addScaledVector(side, 0.35).addScaledVector(this.up, 0.55);
        this.look.copy(c).addScaledVector(this.up, 0.38);
        this.fov = 18;
        break;
      }
    }
    // The road is never cut through, and the garage's roof never
    const h = this.b.copy(this.pos).sub(c).dot(this.up);
    if (h < 0.18) this.pos.addScaledVector(this.up, 0.18 - h);
    else if (h > ROOF_CLEAR_M) this.pos.addScaledVector(this.up, ROOF_CLEAR_M - h);
  }

  /** The car's axes: the hall is stood on the car's own plane (showroom-garage.ts place), the camera works in it */
  private carAxes(q: THREE.Quaternion): void {
    this.fwd.set(0, 0, 1).applyQuaternion(q).normalize();
    this.up.set(0, 1, 0).applyQuaternion(q).normalize();
    this.left.crossVectors(this.up, this.fwd).normalize();
  }
}
