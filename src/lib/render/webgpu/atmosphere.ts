import * as THREE from "three/webgpu";
import {
  Fn,
  If,
  Loop,
  abs,
  atan,
  clamp,
  convertToTexture,
  dot,
  exp,
  float,
  floor,
  fract,
  getViewPosition,
  int,
  interleavedGradientNoise,
  isBackgroundDepth,
  length,
  max,
  min,
  normalize,
  pow,
  projectionDepth,
  reference,
  screenCoordinate,
  smoothstep,
  sqrt,
  step,
  tan,
  textureSize,
  uniform,
  uniformArray,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { HEADLIGHT_BEAM_DECAY } from "../car-headlights";
import { CONE_OUTER_RAD, CONE_PENUMBRA } from "../opponent-beams";
// Types only: the values come in through the post chain's setters
import type { PostVolumeLights } from "../golden-hour-environment";

/*
 * Ultra's light in the air (adaptive-quality.ts `volumetric`, `sunrays`, `lightning`), three parts of one stage of the
 * post chain (post.ts), after the sky's clouds and the mist, before the TRAA resolve (its jitter and history smooth
 * the noise of the few samples taken here):
 *
 * - volumetric (VOLUMETRIC): the circuit's lamps and the cars' headlights scattering in the air. At half resolution,
 *   for each pixel's ray out to the surface it meets, each of the nearest `maxLights` lights (picked on the CPU each
 *   frame: in view, nearest and brightest first) whose reach the ray crosses adds its in-scattered light, from
 *   `samples` equiangular samples (spread by the angle the light sees the ray under, so the bright part next to the
 *   lamp gets them; the inverse-square fall-off cancels against their density) jittered per pixel and frame by an
 *   interleaved gradient noise. Each sample takes the spot's cone, three's range fall-off and a Henyey-Greenstein
 *   phase (`g`). The air's density comes from the weather (drive-session.ts AIR_SCATTER: thin in clear night air,
 *   thicker in mist, overcast and rain). A depth-aware upsample puts it on the full-resolution image. The lamps cast no
 *   shadows (as on the surfaces), so neither do their beams in the air.
 * - sunrays (SUNRAYS): the low sun's rays through the trees, the grandstands and the gaps in the clouds' silhouette. A
 *   screen-space march at quarter resolution from each pixel toward the sun's place on screen, `samples` taps weighing
 *   the open sky (the background depth) along the way. The sky's aerial haze and the mist (post.ts FOG) are lit by the
 *   sun unshadowed, so the rays take the shut share of the sun's in-scattering along the ray (its phase, `g`) back out
 *   of the image and add only a little (`open`) where the way is open: dark shafts behind the trees and stands, the
 *   light between them a touch brighter, never a second haze. Fades out once the sun is over `fadeDeg`, below the
 *   horizon, or far off the screen behind the camera.
 * - flash (lightning-schedule.ts): a lightning flash lighting the open sky, its glow strongest toward the strike.
 */

/**
 * The lamps' and beams' scattering:
 *   maxLights: lights traced per pixel (the nearest and brightest in view); minShare: a light scoring under this share
 *   of the best one is left out (far, dim lamps cost samples and show nothing)
 *   scale: the pass's resolution (share of the screen per side)
 *   maxRayM: how far a ray into the sky is traced
 *   minDistM: the closest a ray is taken to pass a light (the lamp's size: no singularity)
 *   samples: equiangular samples per light per pixel
 *   g: the phase's forward scattering
 *   lampGain, beamGain: the lamps' and the headlights' light in the air over their light on the surfaces
 */
const VOLUMETRIC = { maxLights: 24, minShare: 1 / 200, scale: 0.5, maxRayM: 400, minDistM: 0.3, samples: 1, g: 0.45, lampGain: 1, beamGain: 1 } as const;

/**
 * The sun's rays:
 *   scale: the pass's resolution; samples: taps toward the sun; reach: the share of the way to the sun they cover
 *   g: the haze's forward scattering; strength: on the in-scattered light; maxRayM: the sky's ray length
 *   open: the share added where the way to the sun is open (the rest is taken away where it is shut: the sky's haze
 *   already holds the unshadowed light, so the rays mostly carve the shadows out of it)
 *   fullDeg..fadeDeg: the sun's elevation they fade out over; offScreen: how far off screen (in screens) the sun may be
 */
const SUNRAYS = { scale: 0.25, samples: 24, reach: 0.9, g: 0.7, strength: 0.6, open: 0.2, maxRayM: 600, fullDeg: 8, fadeDeg: 24, offScreen: 0.6 } as const;

/** The flash on the open sky: its colour (linear, times the flash's level and gain) and how it gathers toward the strike */
const FLASH = { color: [0.75, 0.82, 1] as const, gain: 1.5, toward: 6 } as const;

type N = THREE.Node<"vec4">;
type Tex = THREE.TextureNode;
type Staged = Tex & { dispose?: () => void; setSize?: (w: number, h: number) => void };
// TSL's typed nodes: loops and arrays come back loosely typed
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

const mix01 = (a: THREE.Node<"float">, b: THREE.Node<"float">, t: THREE.Node<"float">) => a.add(b.sub(a).mul(t));

/** Henyey-Greenstein's phase for cosine `mu` and anisotropy `g` */
const phaseHG = (mu: THREE.Node<"float">, g: number) => {
  const g2 = g * g;
  const x = max(float(1 + g2).sub(mu.mul(2 * g)), 1e-4);
  return float((1 - g2) / (4 * Math.PI)).div(x.mul(sqrt(x)));
};

/** The shared air the parts read (the post chain's own uniforms: the sun and the mist) */
export interface AirUniforms {
  sunDir: THREE.UniformNode<"vec3", THREE.Vector3>;
  sunColor: THREE.UniformNode<"color", THREE.Color>;
  fogDensity: THREE.UniformNode<"float", number>;
  fogHeightM: THREE.UniformNode<"float", number>;
  fogGroundY: THREE.UniformNode<"float", number>;
}

export interface AtmosphereParts {
  volumetric: boolean;
  sunrays: boolean;
  flash: boolean;
}

export interface Atmosphere {
  /** The stage on the HDR image (the parts asked for); its own textures go into `staged` (sized and disposed by the chain) */
  stage(color: Tex, depth: Tex, cam: THREE.Camera, parts: AtmosphereParts, staged: Array<{ dispose?: () => void }>, pin: (n: Staged) => void): N;
  /** The lights in the air this frame (the camera's view culls them) */
  setLights(lights: PostVolumeLights, cam: THREE.Camera): void;
  /** How many lights the scattering traces now */
  readonly lightCount: number;
  /** The air's density for the lamps and the sun's rays (per metre) */
  setScatter(perM: number): void;
  /** The sun's elevation and where it is, for the rays (each frame, after the camera moved) */
  update(cam: THREE.Camera, jitter: boolean): void;
  /** A lightning flash on the sky: its level (0: none) and the strike's direction (world, unit) */
  setFlash(level: number, toward: THREE.Vector3 | null): void;
  /** Whether the sun is low and in view enough for the rays to draw anything now */
  readonly raysWanted: boolean;
}

export function createAtmosphere(air: AirUniforms): Atmosphere {
  const K = VOLUMETRIC.maxLights;
  const posArr = Array.from({ length: K }, () => new THREE.Vector4());
  const dirArr = Array.from({ length: K }, () => new THREE.Vector4());
  const colArr = Array.from({ length: K }, () => new THREE.Vector4());
  const lightPos = uniformArray(posArr, "vec4") as Loose;
  const lightDir = uniformArray(dirArr, "vec4") as Loose;
  const lightCol = uniformArray(colArr, "vec4") as Loose;
  // the outer cone's cosine (the direction's w holds the inner one's)
  const outerArr = Array.from({ length: K }, () => new THREE.Vector4());
  const lightOuter = uniformArray(outerArr, "vec4") as Loose;
  const lightCount = uniform(0, "int");
  const scatter = uniform(0);
  const frame = uniform(0);
  const sunUv = uniform(new THREE.Vector2(0.5, 0.5));
  const raysLevel = uniform(0);
  const flashLevel = uniform(0);
  const flashDir = uniform(new THREE.Vector3(0, 1, 0));
  const flashColor = new THREE.Color(...FLASH.color);
  let count = 0;
  let raysWanted = false;
  // `?volgain=<k>` scales the air's scattering for tuning by eye
  const gain = (() => {
    const v = Number(new URLSearchParams(window.location.search).get("volgain"));
    return Number.isFinite(v) && v > 0 ? v : 1;
  })();

  // The CPU's pick of the lights: candidates scored, the best K kept in order
  const frustum = new THREE.Frustum();
  const viewProj = new THREE.Matrix4();
  const sphere = new THREE.Sphere();
  const camPos = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const score = new Float64Array(K);
  type Pick = { x: number; y: number; z: number; range: number; dx: number; dy: number; dz: number; cosOuter: number; r: number; g: number; b: number; cosInner: number; decay: number };
  const picks: Pick[] = Array.from({ length: K }, () => ({ x: 0, y: 0, z: 0, range: 0, dx: 0, dy: 0, dz: 1, cosOuter: 0, r: 0, g: 0, b: 0, cosInner: 1, decay: 2 }));
  const coneOuterCos = Math.cos(CONE_OUTER_RAD);
  const coneInnerCos = Math.cos(CONE_OUTER_RAD * (1 - CONE_PENUMBRA));
  const BEAM_RGB = new THREE.Color(0xf6f9ff);

  const offer = (s: number, fill: (p: Pick) => void) => {
    if (!(s > 0)) return;
    let at = count;
    if (count === K) {
      if (s <= score[K - 1]) return;
      at = K - 1;
    } else count++;
    // insertion into the sorted list (best first)
    while (at > 0 && score[at - 1] < s) {
      score[at] = score[at - 1];
      const t = picks[at];
      picks[at] = picks[at - 1];
      picks[at - 1] = t;
      at--;
    }
    score[at] = s;
    fill(picks[at]);
  };

  /**
   * Whether a light's reach is in view, and its score, 0 when not. A lamp scores about what its beam in the air shows
   * from here (its strength over its distance); a headlight scores over every lamp, the nearest first, up to
   * `BEAM_SLOTS` of them (their strengths are in other units than the lamps')
   */
  const BEAM_SLOTS = 8;
  const BEAM_SCORE = 1e12;
  const scoreOf = (x: number, y: number, z: number, range: number, lum: number, beam: boolean) => {
    sphere.center.set(x, y, z);
    sphere.radius = range;
    if (!frustum.intersectsSphere(sphere)) return 0;
    const d = Math.max(2, sphere.center.distanceTo(camPos) - range * 0.5);
    return beam ? BEAM_SCORE / d : lum / d;
  };

  /** The lamps' and beams' scattering at the pass's resolution: rgb, and the view depth of the pixel it was traced for */
  const volumeNode = (depth: Tex, cam: THREE.Camera): N =>
    Fn(() => {
      const near = reference("near", "float", cam) as unknown as THREE.Node<"float">;
      const far = reference("far", "float", cam) as unknown as THREE.Node<"float">;
      const projInv = uniform(cam.projectionMatrixInverse);
      const camWorld = uniform(cam.matrixWorld);
      const at = uv();
      const pd = projectionDepth(depth.sample(at).level(float(0)).r, near, far).toVar();
      const sky = isBackgroundDepth(pd).toVar();
      const vp = getViewPosition(at, pd, projInv).toVar();
      const cp = camWorld.mul(vec4(0, 0, 0, 1)).xyz.toVar();
      const toPx = camWorld.mul(vec4(vp, 0)).xyz.toVar();
      const rd = normalize(toPx).toVar();
      const len = sky.select(float(VOLUMETRIC.maxRayM), min(length(toPx), float(VOLUMETRIC.maxRayM))).toVar();
      const jitter = (interleavedGradientNoise as Loose)(screenCoordinate.xy.add(frame.mul(5.588238))).toVar();
      const sum = vec3(0).toVar();
      If(scatter.greaterThan(1e-7), () => {
        (Loop as Loose)({ start: int(0), end: lightCount, type: "int", condition: "<" }, ({ i }: { i: Loose }) => {
          const lp = lightPos.element(i).toVar();
          const m = lp.xyz.sub(cp).toVar();
          const tc = dot(m, rd).toVar();
          const d2 = dot(m, m).sub(tc.mul(tc)).toVar();
          const r2 = lp.w.mul(lp.w);
          If(d2.lessThan(r2), () => {
            const h = sqrt(r2.sub(d2));
            const a = max(tc.sub(h), 0.0).toVar();
            const b = min(tc.add(h), len).toVar();
            If(b.greaterThan(a), () => {
              const ld = lightDir.element(i).toVar();
              const lc = lightCol.element(i).toVar();
              const decay = lc.w.toVar();
              const cosInner = ld.w.toVar();
              const cosOuter = lightOuter.element(i).x.toVar();
              const dist = max(sqrt(max(d2, 0.0)), VOLUMETRIC.minDistM).toVar();
              const ta = atan(a.sub(tc).div(dist)).toVar();
              const tb = atan(b.sub(tc).div(dist)).toVar();
              const acc = vec3(0).toVar();
              for (let k = 0; k < VOLUMETRIC.samples; k++) {
                const xi = fract(jitter.add(k / VOLUMETRIC.samples));
                const t = tc.add(dist.mul(tan(ta.add(tb.sub(ta).mul(xi))))).toVar();
                const l = lp.xyz.sub(cp.add(rd.mul(t))).toVar();
                const dl = max(length(l), VOLUMETRIC.minDistM).toVar();
                const toLight = l.div(dl).toVar();
                const cone = smoothstep(cosOuter, cosInner, dot(toLight.negate(), ld.xyz));
                const q = dl.div(lp.w);
                const fall = clamp(float(1).sub(q.mul(q).mul(q).mul(q)), 0.0, 1.0);
                // the inverse square cancels against the samples' density; a softer fall-off (the headlights') keeps
                // d^(2 - decay), for the decays the lights use (2, 0.8) as 1 or d^1.2
                const extra = decay.greaterThan(1.5).select(float(1), dl.mul(pow(dl, 0.2)));
                const trans = exp(scatter.mul(t).negate());
                acc.addAssign(lc.xyz.mul(cone.mul(fall).mul(fall).mul(extra).mul(trans).mul(phaseHG(dot(toLight, rd), VOLUMETRIC.g))));
              }
              sum.addAssign(acc.mul(tb.sub(ta).div(dist.mul(VOLUMETRIC.samples))));
            });
          });
        });
      });
      return vec4(sum.mul(scatter), min(vp.z.negate(), 60000));
    })();

  /** The sun's rays at the pass's resolution */
  const raysNode = (depth: Tex, cam: THREE.Camera): N =>
    Fn(() => {
      const near = reference("near", "float", cam) as unknown as THREE.Node<"float">;
      const far = reference("far", "float", cam) as unknown as THREE.Node<"float">;
      const projInv = uniform(cam.projectionMatrixInverse);
      const camWorld = uniform(cam.matrixWorld);
      const at = uv().toVar();
      const out = vec3(0).toVar();
      If(raysLevel.greaterThan(1e-3), () => {
        const stepUv = sunUv.sub(at).mul(SUNRAYS.reach / SUNRAYS.samples).toVar();
        const jitter = (interleavedGradientNoise as Loose)(screenCoordinate.xy.add(frame.mul(5.588238))).toVar();
        const pd = projectionDepth(depth.sample(at).level(float(0)).r, near, far).toVar();
        const open = float(0).toVar();
        const weights = float(0).toVar();
        Loop(SUNRAYS.samples, ({ i }) => {
          const s = at.add(stepUv.mul(float(i).add(jitter))).toVar();
          const inside = step(0.0, s.x).mul(step(s.x, 1.0)).mul(step(0.0, s.y)).mul(step(s.y, 1.0));
          const sd = projectionDepth(depth.sample(clamp(s, 0.0, 1.0)).level(float(0)).r, near, far);
          // only what stands nearer than this pixel shades the air in front of it toward the sun (the ground beyond a
          // patch of grass does not); the sky's pixels are shaded by anything
          const clear = sd.greaterThanEqual(pd.sub(1e-5)).or(isBackgroundDepth(sd)).select(float(1), float(0));
          // off the screen nothing is known: counted half open
          open.addAssign(mix01(float(0.5), clear, inside));
          weights.addAssign(1);
        });
        const vis = open.div(max(weights, 1)).toVar();
        const vp = getViewPosition(at, pd, projInv).toVar();
        const toPx = camWorld.mul(vec4(vp, 0)).xyz.toVar();
        const rd = normalize(toPx).toVar();
        const len = isBackgroundDepth(pd).select(float(SUNRAYS.maxRayM), min(length(toPx), float(SUNRAYS.maxRayM))).toVar();
        const mu = dot(rd, air.sunDir).toVar();
        const sunIn = (air.sunColor as unknown as THREE.Node<"vec3">).mul(phaseHG(mu, SUNRAYS.g)).toVar();
        // the thin air's share: a little more where the way to the sun is open, the shut share taken out
        const thin = float(1).sub(exp(scatter.mul(len).negate()));
        out.assign(sunIn.mul(thin.mul(vis.sub(1 - SUNRAYS.open)).mul(SUNRAYS.strength)));
        // the mist's (post.ts FOG) unshadowed sun glow, its shadowed share taken back out
        If(air.fogDensity.greaterThan(1e-6), () => {
          const cp = camWorld.mul(vec4(0, 0, 0, 1)).xyz;
          const h = max(air.fogHeightM, 1.0);
          const d0 = air.fogDensity.mul(exp(cp.y.sub(air.fogGroundY).negate().div(h)));
          const ry = rd.y.mul(len).div(h).toVar();
          const along = abs(ry).greaterThan(1e-3).select(float(1).sub(exp(ry.negate())).div(ry), float(1).sub(ry.mul(0.5)));
          const mist = float(1).sub(exp(d0.mul(len).mul(along).negate()));
          // post.ts FOG's own phase and scale (g 0.6, x2.2)
          const fogSun = (air.sunColor as unknown as THREE.Node<"vec3">).mul(phaseHG(mu, 0.6).mul(2.2)).mul(mist);
          out.subAssign(fogSun.mul(float(1).sub(vis)));
        });
        out.assign(out.mul(raysLevel));
      });
      return vec4(out, 1);
    })();

  /** The full-resolution composite: the scattering upsampled by depth, the rays, the flash on the sky */
  const composite = (color: Tex, depth: Tex, cam: THREE.Camera, vol: Tex | null, rays: Tex | null, flash: boolean): N =>
    Fn(() => {
      const out = vec4(color).toVar();
      const near = reference("near", "float", cam) as unknown as THREE.Node<"float">;
      const far = reference("far", "float", cam) as unknown as THREE.Node<"float">;
      const projInv = uniform(cam.projectionMatrixInverse);
      const at = uv().toVar();
      const pd = projectionDepth(depth.sample(at).level(float(0)).r, near, far).toVar();
      const sky = isBackgroundDepth(pd).toVar();
      if (vol) {
        const z = min(getViewPosition(at, pd, projInv).z.negate(), 60000).toVar();
        const size = vec2(textureSize(vol) as unknown as THREE.Node<"ivec2">).toVar();
        const p = at.mul(size).sub(0.5).toVar();
        const base = floor(p).toVar();
        const f = fract(p).toVar();
        const sum = vec3(0).toVar();
        const wsum = float(0).toVar();
        const near4 = vec3(0).toVar();
        const best = float(1e9).toVar();
        for (const [ox, oy] of [
          [0, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ] as const) {
          const t = vol.sample(base.add(vec2(ox + 0.5, oy + 0.5)).div(size)).level(float(0)).toVar();
          const bw = (ox ? f.x : float(1).sub(f.x)).mul(oy ? f.y : float(1).sub(f.y));
          const gap = abs(t.a.sub(z)).toVar();
          const w = bw.div(float(1e-3).add(gap.div(max(z.mul(0.04), 0.05)))).toVar();
          sum.addAssign(t.rgb.mul(w));
          wsum.addAssign(w);
          If(gap.lessThan(best), () => {
            best.assign(gap);
            near4.assign(t.rgb);
          });
        }
        const scattered = wsum.greaterThan(1e-4).select(sum.div(max(wsum, 1e-4)), near4);
        out.assign(vec4(out.rgb.add(max(scattered, vec3(0))), out.a));
      }
      if (rays) {
        out.assign(vec4(max(out.rgb.add(rays.sample(at).level(float(0)).rgb), vec3(0)), out.a));
      }
      if (flash) {
        If(flashLevel.greaterThan(1e-3).and(sky), () => {
          const camWorld = uniform(cam.matrixWorld);
          const rd = normalize(camWorld.mul(vec4(getViewPosition(at, pd, projInv), 0)).xyz);
          const toward = pow(max(dot(rd, flashDir), 0.0), FLASH.toward);
          const lift = smoothstep(-0.05, 0.25, rd.y);
          const glow = float(0.25).add(toward.mul(1.6)).mul(lift).mul(flashLevel).mul(FLASH.gain);
          out.assign(vec4(out.rgb.add(vec3(flashColor.r, flashColor.g, flashColor.b).mul(glow)), out.a));
        });
      }
      return out;
    })();

  return {
    stage(color, depth, cam, parts, staged, pin) {
      let vol: Tex | null = null;
      let rays: Tex | null = null;
      if (parts.volumetric) {
        const t = convertToTexture(volumeNode(depth, cam), null as never, null as never, { resolutionScale: VOLUMETRIC.scale } as never) as unknown as Staged;
        if (t.setSize) pin(t);
        staged.push(t);
        vol = t;
      }
      if (parts.sunrays) {
        const t = convertToTexture(raysNode(depth, cam), null as never, null as never, { resolutionScale: SUNRAYS.scale } as never) as unknown as Staged;
        if (t.setSize) pin(t);
        staged.push(t);
        rays = t;
      }
      return composite(color, depth, cam, vol, rays, parts.flash);
    },

    setLights(lights, cam) {
      cam.updateMatrixWorld();
      viewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      // in the camera's own clip conventions (WebGPU's depth runs 0..1, maybe reversed)
      const c = cam as THREE.Camera & { coordinateSystem: number; reversedDepth?: boolean };
      frustum.setFromProjectionMatrix(viewProj, c.coordinateSystem as never, c.reversedDepth === true);
      cam.getWorldPosition(camPos);
      count = 0;
      const night = Math.max(0, Math.min(1, lights.night));
      if (lights.lamps && night > 0.02) {
        for (const v of lights.lamps) {
          const range = v.distance > 0 ? v.distance : 60;
          const k = v.intensity * night * VOLUMETRIC.lampGain;
          const lum = k * (v.color.r * 0.2126 + v.color.g * 0.7152 + v.color.b * 0.0722);
          const s = scoreOf(v.x, v.y, v.z, range, lum, false);
          offer(s, (p) => {
            tmp.set(v.targetX - v.x, v.targetY - v.y, v.targetZ - v.z).normalize();
            Object.assign(p, {
              x: v.x,
              y: v.y,
              z: v.z,
              range,
              dx: tmp.x,
              dy: tmp.y,
              dz: tmp.z,
              cosOuter: Math.cos(v.angle),
              cosInner: Math.cos(v.angle * (1 - v.penumbra)),
              r: v.color.r * k,
              g: v.color.g * k,
              b: v.color.b * k,
              decay: 2,
            });
          });
        }
      }
      let beams = 0;
      for (let i = 0; i < lights.beamCount && beams < BEAM_SLOTS; i++) {
        const b = lights.beams[i];
        if (!(b.intensity > 0)) continue;
        const range = Math.max(1, b.range);
        const k = b.intensity * VOLUMETRIC.beamGain;
        const s = scoreOf(b.pos.x, b.pos.y, b.pos.z, range, k, true);
        if (s > 0) beams++;
        offer(s, (p) =>
          Object.assign(p, {
            x: b.pos.x,
            y: b.pos.y,
            z: b.pos.z,
            range,
            dx: b.dir.x,
            dy: b.dir.y,
            dz: b.dir.z,
            cosOuter: coneOuterCos,
            cosInner: coneInnerCos,
            r: BEAM_RGB.r * k,
            g: BEAM_RGB.g * k,
            b: BEAM_RGB.b * k,
            decay: HEADLIGHT_BEAM_DECAY,
          })
        );
      }
      // the lamps' dim tail left out (the beams rank first)
      let best = 0;
      for (let i = 0; i < count; i++) if (score[i] < BEAM_SCORE / 1e6) best = Math.max(best, score[i]);
      while (count > 0 && score[count - 1] < best * VOLUMETRIC.minShare) count--;
      for (let i = 0; i < count; i++) {
        const p = picks[i];
        posArr[i].set(p.x, p.y, p.z, p.range);
        dirArr[i].set(p.dx, p.dy, p.dz, p.cosInner);
        colArr[i].set(p.r, p.g, p.b, p.decay);
        outerArr[i].set(p.cosOuter, 0, 0, 0);
      }
      lightCount.value = count;
    },

    get lightCount() {
      return count;
    },

    setScatter(perM) {
      scatter.value = Number.isFinite(perM) ? Math.max(0, perM) * gain : 0;
    },

    update(cam, jitter) {
      if (jitter) frame.value = (frame.value + 1) % 64;
      // the sun's elevation and its place on screen
      const dir = air.sunDir.value;
      const el = (Math.asin(Math.max(-1, Math.min(1, dir.y))) * 180) / Math.PI;
      let level = (1 - THREE.MathUtils.smoothstep(el, SUNRAYS.fullDeg, SUNRAYS.fadeDeg)) * THREE.MathUtils.smoothstep(el, -1.5, 1.5);
      if (level > 0) {
        cam.getWorldPosition(camPos);
        tmp.copy(dir).multiplyScalar(1e4).add(camPos).project(cam);
        // behind the camera the projection flips: nothing then
        const fwd = new THREE.Vector3(0, 0, -1).transformDirection(cam.matrixWorld);
        const facing = THREE.MathUtils.smoothstep(fwd.dot(dir), 0.05, 0.35);
        const u = tmp.x * 0.5 + 0.5;
        const v = 0.5 - tmp.y * 0.5;
        const off = Math.max(Math.max(-u, u - 1), Math.max(-v, v - 1), 0);
        level *= facing * (1 - THREE.MathUtils.smoothstep(off, 0, SUNRAYS.offScreen));
        sunUv.value.set(u, v);
      }
      raysLevel.value = level;
      raysWanted = level > 1e-3;
    },

    setFlash(level, toward) {
      flashLevel.value = Number.isFinite(level) ? Math.max(0, level) : 0;
      if (toward) flashDir.value.copy(toward);
    },

    get raysWanted() {
      return raysWanted;
    },
  };
}
