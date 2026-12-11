/**
 * Remakes the home page's car liveries (src/lib/home/car-liveries.json) from the car and track registries:
 * `npm run home-liveries`. Run it after adding a car, livery or skin.
 *
 * Kept as a static JSON chunk alongside circuit-outlines.json so HomeHub can lazy-load it on demand without importing
 * car-registry.ts or track-data.ts into the homepage bundle.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HomeLivery } from "../../src/components/home/home-data";

// List every built-in non-preview car regardless of the caller's environment
process.env.NEXT_PUBLIC_HOSTED_CONTENT = "1";

const OUT = join(process.cwd(), "src/lib/home/car-liveries.json");

async function main() {
  const { CARS } = await import("../../src/lib/cars/car-registry");
  const { homeLiveriesOf } = await import("../../src/lib/home/car-liveries-builder");

  const result: Record<string, HomeLivery[]> = {};
  let totalLiveries = 0;
  for (const car of CARS) {
    const { liveries } = homeLiveriesOf(car);
    if (liveries.length > 0) {
      result[car.id] = liveries;
      totalLiveries += liveries.length;
    }
  }

  writeFileSync(OUT, `${JSON.stringify(result)}\n`);
  console.log(`${Object.keys(result).length} cars, ${totalLiveries} liveries, ${(readFileSync(OUT).length / 1024).toFixed(1)} KB`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
