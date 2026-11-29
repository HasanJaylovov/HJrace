import * as THREE from "three/webgpu";
import { If, attribute, clamp, dot, float, length, max, normalWorld, positionWorld, pow, reference, smoothstep, uniform, uniformArray, vec3 } from "three/tsl";
import { isPooled, poolVaryings } from "./car-surface";
import { registerNodePatch } from "../node-patches";
import { hookStep, wrapModel, type LightingModelLike } from "./material-hooks";
import type { F, V3, V4 } from "./world-noise";

/*
 * Light the lighting model takes as ambient (GLSL: `irradiance +=` before lights_fragment_end), on WebGPU:
 *  - car-lamp-light.ts: the circuit lamps' light at each car. On WebGL a shared material's uniform is set around each
 *    car mesh's draw (with a forced uniform upload); here it is a per-draw uniform read from the drawn object, so the
 *    cars of one model share their material, their build and each its own light.
 *  - opponent-beams.ts: the other cars' merged headlight beams on the circuit's materials.
 */

const addIrradiance = (material: THREE.Material, light: (builder: THREE.NodeBuilder) => V3): void => {
  hookStep(material, "setupLightingModel", {
    after: (_self, model) => {
      const lm = model as LightingModelLike | null;
      if (!lm) return model;
      wrapModel(lm, "indirectDiffuse", (base, builder) => {
        const irradiance = (builder.context as unknown as { irradiance: V3 }).irradiance;
        irradiance.addAssign(light(builder));
        base(builder);
      });
      return lm;
    },
  });
};

// --- car-lamp-light.ts ----------------------------------------------------------------------------------------

const BLACK = new THREE.Color(0, 0, 0);

/** Lit once: a livery copy carries the patch (carryNodePatches) and the next walk of its car offers it again */
const lampLit = new WeakSet<THREE.Material>();

registerNodePatch("car-lamp-light", (material, ...args) => {
  const lightOf = args[0] as (object: THREE.Object3D) => THREE.Color | null;
  if (lampLit.has(material)) return;
  lampLit.add(material);
  addIrradiance(material, (builder) =>
    // The AI field's instanced pool brings each instance's car's light
    isPooled(builder) ? (poolVaryings(builder).lamp.xyz as unknown as V3) : (uniform as unknown as (v: THREE.Color, t: string) => THREE.UniformNode<"color", THREE.Color>)(new THREE.Color(), "color").onObjectUpdate(
      ({ object }) => lightOf(object as THREE.Object3D) ?? BLACK
    ) as unknown as V3
  );
});

// --- opponent-beams.ts ----------------------------------------------------------------------------------------

interface BeamUniforms {
  uLcBeamPos: { value: THREE.Vector4[] };
  uLcBeamDir: { value: THREE.Vector4[] };
  uLcBeamColor: { value: THREE.Color };
  uLcBeamCone: { value: THREE.Vector2 };
  /** Slots with a beam this frame (0: the loop is skipped) */
  uLcBeamCount: { value: number };
}

const holderIds = new WeakMap<object, number>();
let nextHolder = 0;

registerNodePatch("opponent-beams", (material, ...args) => {
  const u = args[0] as BeamUniforms;
  const count = u.uLcBeamPos.value.length;
  addIrradiance(material, () => {
    const pos = uniformArray(u.uLcBeamPos.value, "vec4") as unknown as { element(i: number): V4 };
    const dir = uniformArray(u.uLcBeamDir.value, "vec4") as unknown as { element(i: number): V4 };
    const color = reference("value", "color", u.uLcBeamColor) as unknown as V3;
    const cone = reference("value", "vec2", u.uLcBeamCone) as unknown as THREE.Node<"vec2"> & { x: F; y: F };
    const n = normalWorld as unknown as V3;
    const world = positionWorld as unknown as V3;
    // (unrolled: a slot with no beam, intensity 0, adds nothing)
    // Skipped while no car shines (all day: Ultra sets the beams up on every session, so the first dusk or rain
    // builds nothing)
    const lit = vec3(0.0).toVar();
    If((reference("value", "float", u.uLcBeamCount) as unknown as F).greaterThan(0.0), () => {
      let sum: F | null = null;
      for (let i = 0; i < count; i++) {
        const p = pos.element(i);
        const d = dir.element(i);
        const l = p.xyz.sub(world);
        const dist = length(l);
        const ldir = l.div(max(dist, 1e-3));
        const spot = smoothstep(cone.x, cone.y, dot(ldir.negate(), d.xyz));
        const ndl = max(dot(n, ldir), 0.0);
        const r = dist.div(d.w);
        const win = clamp(float(1.0).sub(r.mul(r).mul(r).mul(r)), 0.0, 1.0);
        const term = max(p.w, 0.0).mul(spot).mul(ndl).mul(win).mul(win).div(pow(max(dist, 0.1), 0.8)) as unknown as F;
        sum = sum ? (sum.add(term) as unknown as F) : term;
      }
      lit.assign(color.mul(sum ?? 0.0));
    });
    return lit as unknown as V3;
  });
  let id = holderIds.get(u);
  if (id === undefined) holderIds.set(u, (id = nextHolder++));
  // One build per set of beams (a session's): another session's materials must not read this one's arrays
  return `${count}-${id}`;
});
