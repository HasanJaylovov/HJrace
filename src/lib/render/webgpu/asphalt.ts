import * as THREE from "three/webgpu";
import {
  If,
  Loop,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cross,
  dFdx,
  dFdy,
  diffuseColor,
  dot,
  faceDirection,
  float,
  fwidth,
  length,
  luminance,
  materialReference,
  max,
  min,
  mix,
  normalViewGeometry,
  normalWorld,
  normalize,
  positionView,
  positionWorld,
  pow,
  reference,
  roughness,
  smoothstep,
  sqrt,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { clearSteps, hookStep, perBuild, wrapModel, type LightingModelLike, type ReflectedLight } from "./material-hooks";
import { ownTexture } from "./world-patches";
import { perturbNormal, ripples, valueNoise, type F, type V2, type V3 } from "./world-noise";

/*
 * The asphalt sheen (asphalt-sheen.ts, "asphalt-sheen-v6") on WebGPU: the rubbered line's darker, smoother band, the
 * aggregate bump, and rain in three stages (pores, film, standing water) with raindrop rings and the lamps' streaks in
 * the wet road. The constants and the shared `{ value }` objects come from the GLSL module through applyNodePatch, so
 * the two paths read the same numbers. Adapted from adamikoo's PR #212 (its noise helpers and node layout).
 *
 * Not ported: the reflection probe's view in the wet road (the probe does not run on WebGPU yet); the sky's
 * environment map is reflected instead, as on WebGL without a probe.
 */

type Value<T> = { value: T };

export interface AsphaltNodeArgs {
  mask: { texture: THREE.Texture; worldMin: THREE.Vector2; worldSize: THREE.Vector2 };
  quality: { uAsphaltDetail: Value<number> };
  wet: { uWetness: Value<number>; uLineWetness: Value<number>; uRainIntensity: Value<number>; uWetTime: Value<number> };
  water: { uWaterLevel: Value<number>; uLineWaterLevel: Value<number> };
  lamps: { uWetLampPos: Value<THREE.Vector4[]>; uWetLampColor: Value<THREE.Vector3[]>; uWetLampDir: Value<THREE.Vector4[]>; uWetLampCount: Value<number> };
  look: {
    dryRoughness: number;
    rubberRoughness: number;
    rubberAlbedo: number;
    wetAlbedo: number;
    dampRoughness: number;
    filmRoughness: number;
    puddleRoughness: number;
    aggregateNormalScale: number;
    streakStretch: number;
    lampSlots: number;
  };
}

interface AsphaltState {
  rubber: F;
  wetRaw: F;
  wet: F;
  film: F;
  puddle: F;
  mirror: F;
  rough: F;
  /** The aggregate's height gradient per pixel, and the raindrop rings' world slope (0 where none) */
  aggGrad: V2;
  ripple: V2;
}

const state = perBuild<AsphaltState>();

registerNodePatch("asphalt-sheen", (material, ...args) => {
  const a = args[0] as AsphaltNodeArgs;
  const { look } = a;
  const m = material as THREE.Material & Record<string, unknown>;
  // applyAsphaltSheen replaces the material's shader hook: so does this
  clearSteps(material);
  m.lcRubberMask = a.mask.texture;
  m.lcMaskMin = a.mask.worldMin;
  m.lcMaskSize = a.mask.worldSize;
  const f = (v: Value<number>) => reference("value", "float", v) as unknown as F;

  hookStep(material, "setupDiffuseColor", {
    after: (self) => {
      const P = positionWorld;
      const maskMin = materialReference("lcMaskMin", "vec2") as unknown as V2;
      const maskSize = materialReference("lcMaskSize", "vec2") as unknown as V2;
      const mask = ownTexture(m, "lcRubberMask", P.xz.sub(maskMin).div(maskSize)).toVar();
      const rubber = mask.r.toVar();
      const detail = f(a.quality.uAsphaltDetail);
      // Roughness from the material's own (at least the dry floor), smoother on the rubbered line
      const baseRough = materialReference("roughness", "float") as unknown as F;
      let rough0 = mix(max(baseRough, look.dryRoughness), look.rubberRoughness, rubber) as unknown as F;
      if ((self as unknown as THREE.MeshStandardMaterial).roughnessMap) {
        const map = materialReference("roughnessMap", "texture") as unknown as THREE.Node<"vec4">;
        rough0 = rough0.mul(mix(1.0, map.g, 0.35));
      }
      const rough = rough0.toVar();
      const col = diffuseColor.rgb.mul(mix(1.0, look.rubberAlbedo, rubber)).toVar();
      // Rain, in three stages of water: in the pores (darker, still rough), a film over the stones (smoother), and
      // standing water where the level tops the road's hollows (a near mirror). The line has its own water.
      const wetRaw = mix(f(a.wet.uWetness), f(a.wet.uLineWetness), rubber).toVar();
      const wet = float(0.0).toVar();
      const film = float(0.0).toVar();
      const puddle = float(0.0).toVar();
      const mirror = float(0.0).toVar();
      If(wetRaw.greaterThan(0.0), () => {
        const broad = valueNoise(P.xz.div(9.0)).toVar();
        const fine = detail.greaterThan(0.5).select(valueNoise(P.xz.div(2.3)), float(0.0)).toVar();
        // A damp road dries unevenly; a soaked one is evenly wet
        wet.assign(clamp(wetRaw.mul(broad.mul(0.22).add(fine.mul(0.08)).mul(float(1.0).sub(wetRaw)).add(1.0)), 0.0, 1.0));
        const level = mix(f(a.water.uWaterLevel), f(a.water.uLineWaterLevel), rubber).toVar();
        film.assign(smoothstep(0.0, 0.55, level));
        const relief = mask.g.add(broad.mul(0.16)).add(fine.mul(0.07));
        const shore = float(1.05).sub(level.mul(0.45));
        puddle.assign(level.greaterThan(0.0).select(smoothstep(shore, shore.add(0.035), relief), float(0.0)));
        const soak = smoothstep(0.0, 0.6, wet).toVar();
        // Water in the pores: much darker, and a little more saturated
        col.assign(max(mix(vec3(luminance(col)), col, soak.mul(0.3).add(1.0)), 0.0));
        col.mulAssign(mix(1.0, look.wetAlbedo, soak).mul(mix(1.0, 0.8, puddle)));
        // Rough when damp, smoother under a film, a mirror where water stands; rain too small to draw roughens it
        const rain = f(a.wet.uRainIntensity);
        const wetRough = mix(rough, look.dampRoughness, soak).toVar();
        wetRough.assign(mix(wetRough, rain.mul(0.05).add(look.filmRoughness), film.mul(soak)));
        rough.assign(mix(wetRough, rain.mul(0.035).add(look.puddleRoughness), puddle));
        mirror.assign(smoothstep(0.05, 0.6, wet));
      });
      diffuseColor.assign(vec4(col, diffuseColor.a));
      // The normal's inputs, worked out here: the normal itself is built when first read, inside its own build, where
      // it can hold no vars or branches. World metres per pixel first (derivatives outside any branch)
      const foot2 = fwidth(P.xz);
      const foot = max(foot2.x, foot2.y).toVar();
      // The aggregate (outside any branch: its screen derivatives need every pixel of the quad)
      const dist = length(positionView);
      const aggH = float(0.008)
        .mul(valueNoise(P.xz.div(0.03)).mul(0.6).add(valueNoise(P.xz.div(0.12)).mul(0.4)))
        .mul(mix(1.0, 0.12, puddle))
        .mul(mix(1.0, 0.4, film.mul(wet)))
        .toVar();
      const aggAa = float(1.0).sub(smoothstep(0.25, 0.5, foot.div(0.03)));
      const aggFade = aggAa.mul(float(1.0).sub(smoothstep(30.0, 90.0, dist))).mul(detail.greaterThan(0.5).select(1.0, 0.0));
      const aggGrad = vec2(dFdx(aggH), dFdy(aggH)).mul(aggFade.mul(look.aggregateNormalScale)).toVar();
      // Raindrop rings: on standing water above all, faintly on the film
      const rain = f(a.wet.uRainIntensity);
      const rippleW = rain.mul(puddle.add(film.mul(wet).mul(0.4).mul(float(1.0).sub(puddle))));
      const rippleFade = float(1.0).sub(smoothstep(0.012, 0.03, foot));
      const ripple = vec2(0.0).toVar();
      If(detail.greaterThan(0.5).and(rippleW.mul(rippleFade).greaterThan(0.01)), () => {
        ripple.assign(ripples(P.xz, f(a.wet.uWetTime), rain).mul(rippleW.mul(rippleFade)));
      });
      state.set(self, { rubber, wetRaw, wet, film, puddle, mirror, rough, aggGrad, ripple } as unknown as AsphaltState);
    },
  });

  hookStep(material, "setupVariants", {
    before: (self) => {
      const s = state.get(self);
      if (s) self.roughnessNode = s.rough;
    },
  });

  hookStep(material, "setupNormal", {
    after: (self, normalIn) => {
      const s = state.get(self);
      if (!s) return normalIn;
      // Water fills the texture: the normal map's detail drowns under a film and goes under standing water
      const drowned = normalize(mix(normalIn as V3, normalViewGeometry, clamp(s.puddle.mul(0.9).add(s.film.mul(s.wet).mul(0.45)), 0.0, 1.0)));
      const n1 = s.wetRaw.greaterThan(0.0).select(drowned, normalIn as V3) as unknown as V3;
      const n2 = perturbNormal(positionView as unknown as V3, n1, s.aggGrad, faceDirection as unknown as F);
      const rippled = normalize(n2.sub(cameraViewMatrix.mul(vec4(s.ripple.x, 0.0, s.ripple.y, 0.0)).xyz));
      return dot(s.ripple, s.ripple).greaterThan(0.0).select(rippled, n2);
    },
  });

  // Lamps in the wet road: a glossy highlight per lamp, stretched along the view, with water's Fresnel
  hookStep(material, "setupLightingModel", {
    after: (self, model) => {
      const lm = model as LightingModelLike | null;
      if (!lm) return model;
      wrapModel(lm, "indirect", (base, builder) => {
        base(builder);
        const s = state.get(self);
        if (!s) return;
        const count = f(a.lamps.uWetLampCount);
        const posArr = reference("value", "vec4", a.lamps.uWetLampPos) as unknown as { element(i: unknown): THREE.Node<"vec4"> };
        const colArr = reference("value", "vec3", a.lamps.uWetLampColor) as unknown as { element(i: unknown): V3 };
        const dirArr = reference("value", "vec4", a.lamps.uWetLampDir) as unknown as { element(i: unknown): THREE.Node<"vec4"> };
        const reflected = (builder.context as unknown as { reflectedLight: ReflectedLight }).reflectedLight;
        If(s.mirror.greaterThan(0.0).and(count.greaterThan(0.5)), () => {
          const P = positionWorld;
          const LV = normalize(cameraPosition.sub(P)).toVar();
          const LN = normalWorld.toVar();
          const NV = max(dot(LN, LV), 0.08).toVar();
          const T0 = LV.sub(LN.mul(dot(LV, LN))).toVar();
          const T = dot(T0, T0).greaterThan(1e-8).select(normalize(T0), vec3(1.0, 0.0, 0.0)).toVar();
          const Bt = cross(LN, T).toVar();
          const A = max(roughness.mul(roughness), 0.002).toVar();
          const glint = vec3(0.0).toVar();
          Loop(look.lampSlots, ({ i }: { i: THREE.Node<"int"> }) => {
            If(float(i).lessThan(count), () => {
              const lampPos = posArr.element(i);
              const L0 = lampPos.xyz.sub(P);
              const D2 = max(dot(L0, L0), 0.04).toVar();
              const D = sqrt(D2);
              const L = L0.div(D).toVar();
              const beam = dirArr.element(i);
              const cone = beam.w
                .lessThan(-1.5)
                .select(float(1.0), smoothstep(beam.w, mix(beam.w, 1.0, 0.5), dot(L.negate(), beam.xyz)))
                .mul(dot(LN, L).greaterThan(0.0).select(1.0, 0.0));
              const Ax = min(1.0, A.add(lampPos.w.mul(0.5).div(D))).toVar();
              const Ay = min(1.0, Ax.mul(look.streakStretch));
              const H = normalize(L.add(LV)).toVar();
              const Ht = dot(H, T).div(Ay);
              const Hb = dot(H, Bt).div(Ax);
              const Hn = dot(H, LN);
              const den = Ht.mul(Ht).add(Hb.mul(Hb)).add(Hn.mul(Hn));
              const Dg = float(1.0).div(Ax.mul(Ay).mul(den).mul(den).mul(Math.PI));
              const Fr = pow(float(1.0).sub(clamp(dot(LV, H), 0.0, 1.0)), 5.0).mul(0.98).add(0.02);
              glint.addAssign(colArr.element(i).mul(cone.mul(Dg).mul(Fr).div(NV.mul(4.0).mul(D2))));
            });
          });
          (reflected.directSpecular as V3).addAssign(glint.mul(s.mirror));
        });
      });
      return lm;
    },
  });
});
