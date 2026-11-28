import * as THREE from "three/webgpu";
import {
  abs,
  attribute,
  anisotropyB,
  anisotropyT,
  cross,
  dFdx,
  dFdy,
  diffuseColor,
  dot,
  exp2,
  ceil,
  log2,
  faceDirection,
  float,
  floor,
  fract,
  fwidth,
  length,
  materialClearcoat,
  materialMetalness,
  materialRoughness,
  max,
  mix,
  normalize,
  normalView,
  positionGeometry,
  positionLocal,
  positionView,
  positionViewDirection,
  positionWorld,
  pow,
  saturate,
  select,
  sign,
  smoothstep,
  step,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
  mod,
} from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { hookStep, perBuild, wrapModel, type LightingModelLike } from "./material-hooks";
import type { F, V3, V4 } from "./world-noise";

/*
 * car-surface.ts on WebGPU: the same dirt, paint flake, orange peel and glass Fresnel, from the same values. The car's
 * dirt and ground plane are read per draw from the drawn object (`valuesOf`), so the cars of one model share their
 * material and their build.
 */

interface SurfaceArgs {
  kind: "body" | "paint" | "glass";
  valuesOf: (object: THREE.Object3D) => { grime: THREE.Vector4; plane: THREE.Vector4 } | null;
  detailOn: () => boolean;
  /** The drawn material's flake and peel strengths (same-key materials share one build) */
  paint: (material: THREE.Material) => THREE.Vector2;
}

const ZERO4 = new THREE.Vector4(0, 0, 0, 0);
const UP4 = new THREE.Vector4(0, 1, 0, 0);
const _col = new THREE.Vector3();

type UniformFn = (v: unknown, t: string) => THREE.UniformNode<string, unknown>;

function hash13(p0: V3): F {
  const p = fract(p0.mul(0.1031)).toVar();
  p.addAssign(dot(p, p.zyx.add(31.32)));
  return fract(p.x.add(p.y).mul(p.z)) as unknown as F;
}

function hash33(p0: V3): V3 {
  const p = fract(p0.mul(vec3(0.1031, 0.103, 0.0973))).toVar();
  p.addAssign(dot(p, p.yxz.add(33.33)));
  return fract(p.xxy.add(p.yxx).mul(p.zyx)) as unknown as V3;
}

function valueNoise3(p: V3): F {
  const i = floor(p).toVar() as unknown as V3;
  const f0 = fract(p);
  const f = f0.mul(f0).mul(f0.mul(-2.0).add(3.0)).toVar() as unknown as V3;
  const h = (x: number, y: number, z: number) => hash13(i.add(vec3(x, y, z)) as unknown as V3);
  const x00 = mix(h(0, 0, 0), h(1, 0, 0), f.x);
  const x10 = mix(h(0, 1, 0), h(1, 1, 0), f.x);
  const x01 = mix(h(0, 0, 1), h(1, 0, 1), f.x);
  const x11 = mix(h(0, 1, 1), h(1, 1, 1), f.x);
  return mix(mix(x00, x10, f.y), mix(x01, x11, f.y), f.z) as unknown as F;
}

/** car-surface.ts' lcSurfPerturb */
function perturbNormal(n: V3, height: F): V3 {
  const eye = positionView as unknown as V3;
  const dPdx = dFdx(eye);
  const dPdy = dFdy(eye);
  const r1 = cross(dPdy, n);
  const r2 = cross(n, dPdx);
  const det = dot(dPdx, r1).mul(faceDirection);
  const grad = sign(det).mul(r1.mul(dFdx(height)).add(r2.mul(dFdy(height))));
  const bumped = n.mul(abs(det)).sub(grad);
  return select(dot(bumped, bumped).greaterThan(1e-30), normalize(bumped), n) as unknown as V3;
}

interface BuildState {
  objM: V3;
  dirt: F;
  flakeN?: V3;
  flakeAmt?: F;
  flakeTint?: V3;
}

const builds = perBuild<BuildState>();

/** A draw of the AI field's instanced pool: an InstancedMesh carrying the pool's per-instance attributes */
export function isPooled(builder: THREE.NodeBuilder): boolean {
  const b = builder as unknown as { object?: { isInstancedMesh?: boolean }; geometry?: THREE.BufferGeometry };
  return Boolean(b.object?.isInstancedMesh && b.geometry?.getAttribute("aLcGrime"));
}

/**
 * The pool's per-instance values as they reach the fragment stage, packed into few varyings (WebGPU allows 16 in all,
 * and a painted part under Ultra's lights needs most of them; opponent-instanced-pool.ts has the layout):
 * - car: dirt, height above the car's ground plane (from the vertex), packed roughness / metalness and coat / coat
 *   roughness of a painted part
 * - lamp: the lamps' light, and a painted part's packed specular / carbon
 * - tile: a painted part's livery tile (zero: no livery on)
 * One set per build, shared by the patches that read them (dirt, lamp light, livery, finish).
 */
export interface PoolVaryings {
  car: V4;
  lamp: V4;
  tile: V4 | null;
  /** The part's scale (vertex stage) */
  scale: F;
}

const poolVars = new WeakMap<object, PoolVaryings>();

export function poolVaryings(builder: THREE.NodeBuilder): PoolVaryings {
  let v = poolVars.get(builder);
  if (v) return v;
  const g = (builder as unknown as { geometry: THREE.BufferGeometry }).geometry;
  const grime = attribute("aLcGrime", "vec4") as unknown as { x: F; y: F };
  const plane = attribute("aLcGrimePlane", "vec4") as unknown as { xyz: V3; w: F };
  const fin = (g.getAttribute("aLcFinish") ? attribute("aLcFinish", "vec2") : vec2(0.0, 0.0)) as unknown as { x: F; y: F };
  const sc = (g.getAttribute("aLcPoolSc") ? attribute("aLcPoolSc", "float") : float(0.0)) as unknown as F;
  const h = dot(plane.xyz, positionWorld as unknown as V3).add(plane.w);
  v = {
    car: varying(vec4(grime.x, h, fin.x, fin.y), "vLcPoolCar") as unknown as V4,
    lamp: varying(vec4(attribute("aLcLamp", "vec3") as unknown as V3, sc), "vLcPoolLamp") as unknown as V4,
    tile: g.getAttribute("aLcLivTile") ? (varying(attribute("aLcLivTile", "vec4"), "vLcPoolTile") as unknown as V4) : null,
    scale: grime.y,
  };
  poolVars.set(builder, v);
  return v;
}

/** A packed pair's halves (opponent-instanced-pool.ts packPair): x the high, y the low, each 0-1 */
export function unpackPair(p: F): { x: F; y: F } {
  return { x: floor(p.div(1024.0)).div(1023.0) as unknown as F, y: mod(p, 1024.0).div(1023.0) as unknown as F };
}
const done = new WeakSet<THREE.Material>();

registerNodePatch("car-surface", (material, ...args) => {
  const a = args[0] as SurfaceArgs;
  // A copy carries the patch (carryNodePatches) and the next scan of its car offers it again
  if (done.has(material)) return a.kind;
  done.add(material);
  const on = () => a.detailOn();

  if (a.kind === "glass") {
    hookStep(material, "setupDiffuseColor", {
      after: () => {
        if (!on()) return;
        const cosT = saturate(dot(positionViewDirection, normalView));
        const fres = pow(float(1.0).sub(cosT), 5.0).mul(0.96).add(0.04);
        diffuseColor.a.assign(mix(diffuseColor.a, 1.0, fres.mul(0.8)));
      },
    });
    return a.kind;
  }

  const grimeU = (uniform as unknown as UniformFn)(new THREE.Vector4(), "vec4").onObjectUpdate(({ object }) => ((object && a.valuesOf(object)?.grime) ?? ZERO4) as never);
  const planeU = (uniform as unknown as UniformFn)(new THREE.Vector4(0, 1, 0, 0), "vec4").onObjectUpdate(({ object }) => ((object && a.valuesOf(object)?.plane) ?? UP4) as never);
  const scaleU = (uniform as unknown as UniformFn)(1, "float").onObjectUpdate(({ object }) => (object ? _col.setFromMatrixColumn(object.matrixWorld, 0).length() : 1) as never);
  const paintU = (uniform as unknown as UniformFn)(new THREE.Vector2(), "vec2").onObjectUpdate(({ material }) => a.paint(material as THREE.Material) as never);

  const stateFor = (self: object, builder: THREE.NodeBuilder): BuildState => {
    let s = builds.get(self);
    if (!s) {
      // The AI field's instanced pool (opponent-instanced-pool.ts): each instance brings its car's dirt and ground plane
      // and the part's scale (aLcGrime.y), and positionLocal is already in the pool's frame there
      const pv = isPooled(builder) ? poolVaryings(builder) : null;
      const grime = grimeU as unknown as THREE.Node<"vec4"> & { x: F; y: F; xyz: V3; w: F };
      const plane = planeU as unknown as { xyz: V3; w: F };
      const objM = (pv
        ? varying((positionGeometry as unknown as V3).mul(pv.scale), "vLcSurfObj")
        : varying(positionLocal.mul(scaleU as unknown as F), "vLcSurfObj")) as unknown as V3;
      const amount = pv ? pv.car.x : grime.x;
      const h = pv ? pv.car.y : dot(plane.xyz, positionWorld as unknown as V3).add(plane.w);
      const cover = amount.mul(float(1.0).sub(smoothstep(0.06, 0.62, h)));
      const n = valueNoise3(objM.mul(7.0) as unknown as V3).mul(0.65).add(valueNoise3(objM.mul(23.0) as unknown as V3).mul(0.35));
      const dirt = select(amount.greaterThan(0.0), smoothstep(0.0, 0.35, cover.mul(1.3).sub(n.mul(0.6))).mul(0.9), float(0.0)).toVar() as unknown as F;
      s = { objM, dirt };
      builds.set(self, s);
    }
    return s;
  };

  hookStep(material, "setupDiffuseColor", {
    after: (self, _result, builder) => {
      if (!on()) return;
      const s = stateFor(self, builder);
      diffuseColor.assign(vec4(mix(diffuseColor.rgb, vec3(0.16, 0.13, 0.095), s.dirt.mul(0.85)), diffuseColor.a));
      if (a.kind === "paint") {
        // Flakes in cells about a pixel across (never under 0.25 mm), fixed to the body
        const foot = max(max(fwidth(s.objM.x), fwidth(s.objM.y)), fwidth(s.objM.z));
        const cell = exp2(ceil(log2(max(foot.mul(1.5), 0.00025).div(0.00025)))).mul(0.00025);
        const r = hash33(floor(s.objM.div(cell)).add(0.5) as unknown as V3).toVar() as unknown as V3;
        const tilt = hash33(r.mul(91.7) as unknown as V3).sub(0.5).mul(0.5);
        const paint = paintU as unknown as { x: F; y: F };
        s.flakeN = normalize(normalView.add(tilt)).toVar() as unknown as V3;
        s.flakeAmt = paint.x
          .mul((materialMetalness as unknown as F).mul(0.75).add(0.25))
          .mul(step(0.6, r.x))
          .mul(float(1.0).sub(smoothstep(12.0, 45.0, length(positionView))))
          .mul(float(1.0).sub(s.dirt))
          .toVar() as unknown as F;
        const c = diffuseColor.rgb;
        s.flakeTint = mix(vec3(1.0), c.div(max(max(c.r, max(c.g, c.b)), 1e-3)), 0.5).toVar() as unknown as V3;
      }
    },
  });
  hookStep(material, "setupVariants", {
    before: (self, builder) => {
      if (!on()) return;
      const s = stateFor(self, builder);
      const rough = (self.roughnessNode ? float(self.roughnessNode as F) : materialRoughness) as F;
      const metal = (self.metalnessNode ? float(self.metalnessNode as F) : materialMetalness) as F;
      self.roughnessNode = mix(rough, 0.92, s.dirt);
      self.metalnessNode = metal.mul(float(1.0).sub(s.dirt));
      const phys = self as unknown as { isMeshPhysicalNodeMaterial?: boolean; clearcoat: number; clearcoatNode: unknown; clearcoatNormalNode: unknown };
      if (phys.isMeshPhysicalNodeMaterial && phys.clearcoat > 0) {
        const coat = (phys.clearcoatNode ? float(phys.clearcoatNode as F) : materialClearcoat) as F;
        phys.clearcoatNode = coat.mul(float(1.0).sub(s.dirt));
        if (a.kind === "paint") {
          // Orange peel: ~3.5 mm cells, ~12 um relief, gone where a pixel covers more than a cell
          const foot = max(max(fwidth(s.objM.x), fwidth(s.objM.y)), fwidth(s.objM.z));
          const fade = float(1.0).sub(smoothstep(0.25, 0.6, foot.div(0.0035)));
          const paint = paintU as unknown as { y: F };
          const peel = valueNoise3(s.objM.div(0.0035) as unknown as V3).mul(1.2e-5).mul(paint.y).mul(fade) as unknown as F;
          phys.clearcoatNormalNode = perturbNormal(normalView as unknown as V3, peel);
        }
      }
    },
  });
  hookStep(material, "setupVariants", {
    after: (self) => {
      if (!on() || !((self as unknown as { anisotropy?: number }).anisotropy! > 0)) return;
      // A mesh without UVs has no tangent frame: the anisotropic light would normalise a zero vector (NaN)
      const n = normalView as unknown as V3;
      const t = normalize(cross(n, select(abs(n.y).lessThan(0.9), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0)))).toVar() as unknown as V3;
      const bad = dot(anisotropyB, anisotropyB).lessThan(1e-6);
      anisotropyT.assign(select(bad, t, anisotropyT));
      anisotropyB.assign(select(bad, cross(n, t), anisotropyB));
    },
  });
  if (a.kind === "paint") {
    hookStep(material, "setupLightingModel", {
      after: (self, model) => {
        const lm = model as LightingModelLike | null;
        if (!lm || !on()) return model;
        wrapModel(lm, "direct", (base, input, builder) => {
          base(input, builder);
          const s = builds.get(self);
          if (!s?.flakeN || !s.flakeAmt || !s.flakeTint) return;
          const l = input.lightDirection as V3;
          const hv = normalize(l.add(positionViewDirection));
          const glint = pow(saturate(dot(s.flakeN, hv)), 900.0).mul(5.0).mul(s.flakeAmt);
          const noL = saturate(dot(normalView, l));
          (input.reflectedLight.directSpecular as unknown as V3).addAssign((input.lightColor as V3).mul(noL).mul(glint).mul(s.flakeTint));
        });
        return lm;
      },
    });
  }
  return a.kind;
});
