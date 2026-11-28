import * as THREE from "three/webgpu";
import type { HeadlightSpotParams } from "../car-headlights";

/*
 * Ultra's shaped headlight (the plan's `beams`): the player's low beam as three's IESSpotLight, its light shaped by a
 * photometric profile (made here, a typical low beam's: a sharp cut-off a little above the axis that steps up on the
 * right by 15 degrees, a wide spread with a hot spot just under the cut, the foreground fading), and casting a shadow,
 * so the cars ahead and the cones and barriers throw their own shadows down the road at night. One merged lamp at the
 * nose's middle (the two lamps' light, as Low and Medium have it), so one shadow map draws per frame.
 *
 * The profile is an IES map as three reads one: the angle off the beam's axis (0..180 degrees) across, the turn
 * round the axis (0..360 degrees, from the light's right towards its up) down. The rung switches the shadow off
 * (its intensity to 0, its map no longer drawn) and keeps the light.
 */

const TILT = 512;
const TWIST = 128;

/** A typical low beam's relative intensity at `h` degrees right and `v` degrees up of its axis */
export function lowBeam(h: number, v: number): number {
  // the cut-off: 0.6 degrees above the axis, stepping up to 2.1 degrees from 2 degrees right (the kerb side)
  const cut = 0.6 + Math.min(Math.max(h - 2, 0) * 0.27, 1.5);
  const t = Math.min(1, Math.max(0, (cut + 1.2 - v) / 1.2));
  const under = t * t * (3 - 2 * t);
  // a wide spread with a hot spot just under the cut
  const spread = 0.62 * Math.exp(-((h / 24) ** 2)) + 0.38 * Math.exp(-((h / 8) ** 2) - (((v + 1.2) / 2.5) ** 2));
  // the foreground fades (no hot patch on the road at the nose)
  const near = v < -1.5 ? Math.exp(-(((v + 1.5) / 10) ** 2)) : 1;
  // a little stray light round the beam, gone well before the side (no edge where the profile ends)
  const off = Math.hypot(h, v);
  const s = Math.min(1, Math.max(0, (55 - off) / 35));
  return Math.max(0.015 * s * s * (3 - 2 * s), spread * near * under);
}

let shapedMap: THREE.DataTexture | null = null;

function profileTexture(fn: (h: number, v: number) => number): THREE.DataTexture {
  const data = new Uint8Array(TILT * TWIST * 4);
  let peak = 0;
  const values = new Float32Array(TILT * TWIST);
  for (let j = 0; j < TWIST; j++) {
    const twist = ((j + 0.5) / TWIST) * Math.PI * 2 - Math.PI;
    for (let i = 0; i < TILT; i++) {
      const tilt = ((i + 0.5) / TILT) * 180;
      const value = tilt > 89 ? 0 : fn(tilt * Math.cos(twist), tilt * Math.sin(twist));
      values[j * TILT + i] = value;
      peak = Math.max(peak, value);
    }
  }
  for (let k = 0; k < values.length; k++) {
    const b = Math.round((values[k] / Math.max(peak, 1e-6)) * 255);
    data[k * 4] = data[k * 4 + 1] = data[k * 4 + 2] = b;
    data[k * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, TILT, TWIST, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

const SHADOW_SIZE = 1024;

/** The player's merged headlight: an IES spot light with the low beam's profile, casting a shadow */
export function makeShapedHeadlight(p: HeadlightSpotParams): THREE.SpotLight {
  const light = new THREE.IESSpotLight(p.color, p.intensity, p.distance, p.angle, p.penumbra, p.decay) as THREE.SpotLight & {
    iesMap: THREE.Texture | null;
  };
  light.iesMap = shapedMap ??= profileTexture(lowBeam);
  light.castShadow = true;
  light.shadow.mapSize.set(SHADOW_SIZE, SHADOW_SIZE);
  light.shadow.camera.near = 0.4;
  light.shadow.camera.far = p.distance;
  light.shadow.bias = -0.0006;
  light.shadow.normalBias = 0.03;
  light.shadow.radius = 2;
  return light;
}
