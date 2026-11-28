import { attribute, materialEmissive } from "three/tsl";
import { registerNodePatch } from "../node-patches";
import type { V3 } from "./world-noise";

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

