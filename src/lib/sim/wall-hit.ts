/**
 * A hard barrier hit, for the online boards: a lap with one stays the player's own (it still counts as a best lap and a
 * ghost here) and never goes on a board, whatever the Practice damage setting. Judged from the impact itself, not from
 * contact: the car's speed into the wall at the moment it touches it (`VehiclePhysics` `WALL_IMPACT`, the speed the
 * damage model takes), so a brush along a barrier at any speed, or a tyre grazing the wall beside a kerb, never counts.
 *
 * The rigid-body cars count each impact at or over the line in their telemetry (`wallHardHits`, F12026CarSim.ts): a
 * total that only grows until the car is placed again, so the page sees every one however few telemetry frames reach
 * it from the sim worker (the newest impact alone can be a softer bounce off the same wall). The older LC26 engine
 * reports no impacts, so its laps are never judged.
 *
 * Pure: imported by the physics, the lap recorder and the verify suites.
 */

/**
 * Speed into the wall (m/s) from which an impact is a hard hit: about the car's speed times the sine of the angle it
 * meets the wall at (scripts/verify/verify-wall-hit.ts measures it on the flat test pad), so 4° at 300 km/h, 7° at 180
 * km/h, 14° at 90 km/h. Set above every brush that should count, from scripts/ai/wall-hit-scan.ts on every circuit this
 * copy has: the cars' clean laps touch no barrier at all, and run out to the road's edge at every corner exit they brush
 * the walls at up to 4.2 m/s (the F1 at Monaco); a shallow brush down a straight (3° at 306 km/h) is 4.4 m/s. With
 * Practice damage on Full, a hit this hard bends the suspension at the corner it lands on.
 */
export const HARD_WALL_HIT_MS = 6;

/**
 * Why a lap with a hard hit never goes up, as the game and the Worker say it (board-words.ts gives it in the player's
 * language)
 */
export const WALL_HIT_OFF_BOARDS = "This lap hit a wall hard, so it stays off the online boards";

/** Whether an impact at `speedMs` into the wall is a hard hit */
export const isHardWallHit = (speedMs: number): boolean => Number.isFinite(speedMs) && speedMs >= HARD_WALL_HIT_MS;
