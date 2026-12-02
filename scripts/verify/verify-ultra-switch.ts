/**
 * A switch to Ultra (WebGPU) from a WebGL preset, which builds the session again in place:
 *  - node-patches.ts whenNodePatchesStart: run once, when the first WebGPU patch registers, never after; the car model
 *    templates (lc26-car-model.ts, ported-car-model.ts) drop what they loaded before it, so the session after the
 *    switch makes its cars' materials again with the patches (the LC26 carbon's sheen, unpatched, has no tangent frame
 *    and filled the scene with blown-out white for seconds after the switch).
 *
 *   node scripts/verify/run-verify.mjs ultra-switch
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyNodePatch, nodePatchesActive, registerNodePatch, whenNodePatchesStart } from "../../src/lib/render/node-patches";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failures.push(name);
};
const root = join(__dirname, "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

// ---- whenNodePatchesStart ---------------------------------------------------------------------------------------

let runs = 0;
whenNodePatchesStart(() => runs++);
check("nothing runs while no WebGPU patch is registered (a WebGL session)", runs === 0 && !nodePatchesActive());
const material = { customProgramCacheKey: () => "m", needsUpdate: false } as unknown as Parameters<typeof applyNodePatch>[1];
applyNodePatch("verify-a", material);
check("...nor when a patch is applied before any is registered", runs === 0);
registerNodePatch("verify-a", () => undefined);
check("the first registered patch runs it, once", runs === 1 && nodePatchesActive());
registerNodePatch("verify-b", () => undefined);
check("...and a later one does not run it again", runs === 1);
let late = 0;
whenNodePatchesStart(() => late++);
registerNodePatch("verify-c", () => undefined);
check("one asked for once patches are registered never runs (nothing was made before)", late === 0);

// ---- the template caches ----------------------------------------------------------------------------------------

for (const [file, cache] of [
  ["src/lib/lc26-car-model.ts", "templatePromises"],
  ["src/lib/ported-car-model.ts", "templates"],
] as const) {
  const src = read(file);
  const drop = new RegExp(`whenNodePatchesStart\\(\\(\\) => \\{\\s*for \\(const url of settledTemplates\\) ${cache}\\.delete\\(url\\);`);
  check(`${file}: the templates loaded before a WebGPU session are dropped when it starts`, drop.test(src));
  check(`${file}: ...counting only those that settled (one in flight is kept: no second download)`, /\.then\(\(\) => settledTemplates\.add\((modelUrl|url)\)\)/.test(src));
}

if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nall passed");
