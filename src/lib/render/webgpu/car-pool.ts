import { attribute, materialEmissive } from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { isPooled, poolVaryings, unpackPair } from "./car-surface";
import { hookStep } from "./material-hooks";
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


/**
 * A pooled paint's finish per instance (GLSL: opponent-instanced-pool.ts patchPoolFinish), packed in the pool's
 * varyings. Installed before the livery's carbon and the dirt, which then adjust it
 */
registerNodePatch("car-pool-finish", (material) => {
  const coat = Boolean((material as unknown as { clearcoat?: number }).clearcoat);
  hookStep(material, "setupVariants", {
    before: (self, builder) => {
      if (!isPooled(builder)) return;
      const pv = poolVaryings(builder);
      const rm = unpackPair(pv.car.z);
      const cc = unpackPair(pv.car.w);
      const m = self as unknown as Record<string, unknown>;
      m.roughnessNode = rm.x;
      m.metalnessNode = rm.y;
      if (coat) {
        m.clearcoatNode = cc.x;
        m.clearcoatRoughnessNode = cc.y;
      }
      m.specularIntensityNode = unpackPair(pv.lamp.w).x;
    },
  });
  return undefined;
});
