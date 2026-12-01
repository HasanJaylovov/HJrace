/**
 * Where a converted circuit's track data reaches past the road it draws: the drawn road's edge on one side of the lap
 * (lateral offset from the centreline, m, + right of travel), every `step` m of a stretch. The AI keeps inside it
 * (`drawnRoadRangeAt`): its drive plans, its own driver and the racing lines the line optimiser writes. Where a
 * circuit's rules in drawn-surfaces.ts say so (`pastDrawnEdge`), the physics calls the ground past it off the track.
 * Made by scripts/tracks/generate-drawn-road-edges.ts; not edited by hand.
 */

export interface DrawnRoadEdge {
  /** Lap stretch (m) */
  from: number;
  to: number;
  /** -1 left, +1 right of travel */
  side: -1 | 1;
  /** The edge eases in from the track data's over this much lap before the stretch and out after it (m) */
  taperM: number;
  /** The edge at `from`, then every `DRAWN_EDGE_STEP_M` (m, + right) */
  edge: readonly number[];
}

export const DRAWN_EDGE_STEP_M = 2;

export const DRAWN_ROAD_EDGES: Readonly<Record<string, readonly DrawnRoadEdge[]>> = {
  dunsfold: [
    // the runway from Bentley to Bacharach: the track data runs up to 4 m off the runway onto the grass beside it, its width 12 m past the runway edge
    { from: 2290, to: 2660, side: 1, taperM: 0, edge: [8.78, 8.73, 8.68, 8.62, 8.57, 8.52, 8.46, 8.41, 8.35, 8.3, 8.25, 8.19, 8.14, 8.09, 7.96, 7.4, 6.93, 6.36, 5.98, 5.49, 5.08, 4.66, 4.22, 3.78, 3.42, 3.06, 2.69, 2.33, 2.07, 1.73, 1.38, 1.15, 0.83, 0.61, 0.3, 0.09, -0.11, -0.32, -0.52, -0.72, -0.91, -1.11, -1.31, -1.51, -1.71, -1.8, -2, -2.1, -2.2, -2.4, -2.49, -2.59, -2.69, -2.79, -2.89, -2.98, -3.08, -3.18, -3.28, -3.38, -3.37, -3.47, -3.47, -3.57, -3.57, -3.56, -3.66, -3.66, -3.66, -3.66, -3.65, -3.65, -3.65, -3.65, -3.64, -3.64, -3.64, -3.64, -3.63, -3.63, -3.63, -3.63, -3.53, -3.52, -3.52, -3.52, -3.52, -3.52, -3.41, -3.41, -3.41, -3.41, -3.41, -3.4, -3.4, -3.3, -3.3, -3.3, -3.29, -3.29, -3.29, -3.29, -3.29, -3.28, -3.28, -3.28, -3.28, -3.28, -3.27, -3.27, -3.27, -3.27, -3.27, -3.26, -3.26, -3.26, -3.16, -3.16, -3.15, -3.05, -3.05, -2.95, -2.95, -2.84, -2.84, -2.74, -2.64, -2.54, -2.43, -2.33, -2.23, -2.02, -1.92, -1.82, -1.62, -1.51, -1.31, -1.11, -0.91, -0.71, -0.5, -0.3, -0.1, 0.1, 0.41, 0.62, 0.93, 1.25, 1.47, 1.8, 2.13, 2.48, 2.82, 3.18, 3.53, 3.89, 4.23, 4.57, 5, 5.41, 5.81, 6.3, 6.77, 7.14, 7.71, 7.93, 7.97, 8, 8.03, 8.06, 8.09, 8.1, 8.12, 8.14, 8.15, 8.17, 8.18, 8.19, 8.2, 8.21, 8.22, 8.23, 8.24, 8.25, 8.26, 8.27] },
  ],
  barbagallo: [
    // Novus Corner's exit: the track data's width takes in the side lane past the raised red and white divider, 4 m of it
    { from: 2216, to: 2278, side: -1, taperM: 20, edge: [-2.5, -2.43, -2.35, -2.37, -2.29, -2.29, -2.3, -2.29, -2.27, -2.36, -2.32, -2.39, -2.45, -2.5, -2.56, -2.62, -2.59, -2.67, -2.75, -2.74, -2.74, -2.84, -2.86, -2.88, -2.9, -2.94, -2.98, -3.02, -3.08, -3.13, -3.21, -3.29] },
  ],
};

/**
 * The road [left, right] (m, + right) the AI may use at lap distance s on a circuit whose track data's width
 * (`halfWidthM` each side) reaches past its drawn road, or null where it doesn't
 */
export function drawnRoadRangeAt(trackId: string | undefined, s: number, lengthM: number, halfWidthM: number): [number, number] | null {
  const stretches = trackId ? DRAWN_ROAD_EDGES[trackId] : undefined;
  if (!stretches) return null;
  let lo = -halfWidthM;
  let hi = halfWidthM;
  let hit = false;
  for (const st of stretches) {
    const band = st.side * halfWidthM;
    // Lap distance from the stretch start (from -taperM on), wrapped round the lap
    const d = ((((s - st.from + st.taperM) % lengthM) + lengthM) % lengthM) - st.taperM;
    const len = st.to - st.from;
    let e: number;
    if (d >= 0 && d <= len) {
      const u = Math.min(st.edge.length - 1, d / DRAWN_EDGE_STEP_M);
      const i = Math.floor(u);
      const j = Math.min(st.edge.length - 1, i + 1);
      e = st.edge[i] + (st.edge[j] - st.edge[i]) * (u - i);
    } else if (st.taperM > 0 && d < 0 && d > -st.taperM) {
      e = band + (st.edge[0] - band) * (1 + d / st.taperM);
    } else if (st.taperM > 0 && d > len && d < len + st.taperM) {
      e = st.edge[st.edge.length - 1] + (band - st.edge[st.edge.length - 1]) * ((d - len) / st.taperM);
    } else continue;
    hit = true;
    if (st.side > 0) hi = Math.min(hi, e);
    else lo = Math.max(lo, e);
  }
  return hit ? [lo, hi] : null;
}
