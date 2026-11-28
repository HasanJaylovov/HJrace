import { attribute, materialEmissive } from "three/tsl";
import { registerNodePatch } from "../node-patches";
import type { F, V3 } from "./world-noise";

/*
 * The AI field's instanced pool (opponent-instanced-pool.ts) on WebGPU: a shared copy of the cars' glowing discs and
 * lit lamp lenses takes each instance's emissive (its car's own copy's colour x intensity) from `aLcEmissive`, the
 * material's own emissive set to white x 1 (GLSL: totalEmissiveRadiance *= vLcEmissive after emissivemap_fragment).
 */
registerNodePatch("car-pool-emissive", (material) => {
  (material as unknown as { emissiveNode: unknown }).emissiveNode = (materialEmissive as unknown as V3).mul(
    attribute("aLcEmissive", "vec3") as unknown as V3
  );
  return undefined;
});


/** A pooled paint's finish per instance (GLSL: opponent-instanced-pool.ts patchPoolFinish) */
registerNodePatch("car-pool-finish", (material) => {
  const fin = attribute("aLcFinish", "vec4") as unknown as { x: F; y: F; z: F; w: F };
  const liv = attribute("aLcLiv", "vec4") as unknown as { z: F };
  const m = material as unknown as Record<string, unknown>;
  m.roughnessNode = fin.x;
  m.metalnessNode = fin.y;
  if ((material as unknown as { clearcoat?: number }).clearcoat) {
    m.clearcoatNode = fin.z;
    m.clearcoatRoughnessNode = fin.w;
  }
  m.specularIntensityNode = liv.z;
  return undefined;
});
