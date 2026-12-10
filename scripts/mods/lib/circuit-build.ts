/**
 * What every mod circuit is built with unless the modder's settings say otherwise: what the game's own circuits have
 * needed since the importers were written (docs/PORTING-TRACKS.md, "Common issues and fixes").
 *
 * - The road's physics in rows 1 m apart (`colliderRowsPerSample` 5 on the builders' 5 m samples), their heights curved
 *   through the samples: built from the 5 m rows, every drivable surface was a run of flat 5 m pieces, and the fold at
 *   each row is the bump a car feels through every corner. The game's circuits had theirs cut to 1 m rows (Okayama
 *   0.19 → 0.10 g rms of vertical bumps on the racing line at 150 km/h, Watkins Glen 0.18 → 0.08). A closed circuit's
 *   only: a point-to-point course keeps its rows.
 * - An oval's banking as steep as it is (`maxCrossfall` 0.7, about 35°, where the road was held to 15°), its flat apron
 *   below the banking (`roadResidualM` 1.5) and its outside wall judged against the banking's plane (`bankedWalls`):
 *   Daytona's 31° banking needed all three.
 *
 * A key in the modder's settings wins over the default (`"colliderRowsPerSample": 1` builds the old 5 m rows).
 */
import { writeFileSync } from "node:fs";

/** The defaults every mod circuit is built with */
export const CIRCUIT_DEFAULTS: Readonly<Record<string, unknown>> = { colliderRowsPerSample: 5 };

/** And an oval's (its type `oval`: AC's tags, Speed Dreams' speedways) */
export const OVAL_DEFAULTS: Readonly<Record<string, unknown>> = { maxCrossfall: 0.7, roadResidualM: 1.5, bankedWalls: true };

/** The settings a circuit builder is given: the defaults, with the source's and the modder's own over them */
export function withCircuitDefaults(own: Readonly<Record<string, unknown>> | undefined, opts: { oval?: boolean } = {}): Record<string, unknown> {
  const oval = opts.oval || own?.type === "oval";
  return { ...CIRCUIT_DEFAULTS, ...(oval ? OVAL_DEFAULTS : {}), ...(own ?? {}) };
}

/** `withCircuitDefaults`, written to `file` for a builder's --settings; returns the file */
export function writeCircuitSettings(file: string, own: Readonly<Record<string, unknown>> | undefined, opts: { oval?: boolean } = {}): string {
  writeFileSync(file, `${JSON.stringify(withCircuitDefaults(own, opts), null, 2)}\n`);
  return file;
}

/** What the defaults did, a line for the import's log */
export function circuitDefaultsNote(settings: Readonly<Record<string, unknown>>): string {
  const rows = Math.max(1, Math.round(Number(settings.colliderRowsPerSample ?? 1)));
  const spacing = Number(settings.sampleSpacingM ?? 5);
  const parts = [`the road's physics in rows ${Number((spacing / rows).toFixed(1))} m apart`];
  if (settings.maxCrossfall !== undefined) parts.push(`banking up to ${Math.round((Math.atan(Number(settings.maxCrossfall)) * 180) / Math.PI)}°`);
  if (settings.bankedWalls) parts.push("walls judged against the banking");
  return `      built with ${parts.join(", ")}`;
}
