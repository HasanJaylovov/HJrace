/**
 * One traction-control scale for every car: a TC level asks for the same wheelspin on each car, as a share of its own
 * tyre's peak drive slip, so TC 3 on a GT3 and TC 3 on a road car or an F1 car intervene alike. As on a GT3's switch:
 *
 * - TC 1 (2 × the peak): barely there, it catches big wheelspin only
 * - TC 2–4 (1.3–0.81 ×): dry race settings, TC 3 (0.88 ×) the AMG GT3's 10 % that holds the rears at the reference
 *   telemetry's slip (`AMG_GT3_ELECTRONICS`)
 * - TC 5–7 (0.75–0.63 ×): a damp or a greasy track
 * - TC 8–12 (0.58–0.42 ×): rain, working on every exit and through slow corners
 *
 * Pure, no DOM and no three.js.
 */

/** Each level's slip target as a share of the tyre's peak drive slip, levels 1 to 12 */
export const TC_LEVEL_PEAK_SHARE: readonly number[] = [2.0, 1.3, 0.88, 0.81, 0.75, 0.69, 0.63, 0.58, 0.53, 0.49, 0.45, 0.42];

/**
 * A car's twelve TC1 slip targets from its dry tyre's peak drive slip (`WheelState.nominalPeakDriveSlip` on the tyre
 * the car starts on), in `CarElectronicsProfile.tcLevels` order: the most intrusive first (level 12), to 0.001
 */
export function tcLevelsForPeak(peakDriveSlip: number): readonly number[] {
  return TC_LEVEL_PEAK_SHARE.map((share) => Math.round(share * peakDriveSlip * 1000) / 1000).reverse();
}
