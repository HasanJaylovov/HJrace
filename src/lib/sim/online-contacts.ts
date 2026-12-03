/**
 * The player's car against the other players' cars online, once a frame after the car's step: whether each pair
 * touches by the room's rules (`mp-contact.ts`), and the car's own half of each contact (`resolvePlayerVsRemoteCar`).
 *
 * The session runs it once a frame, after the car's step (`drive-session.ts`).
 */
import type { CollisionMode } from "@/lib/net/wire";
import { resolvePlayerVsRemoteCar } from "./ai-opponents";
import type { ContactGuard, GuardBody } from "./contact-guard";
import { evaluatePeerContact } from "./mp-contact";
import type { InterpolatedPeerState } from "./multiplayer-sync";
import type { MultiplayerRace, MultiplayerRaceFrame } from "./race-session";
import type { SimulatorCar } from "./simulator-car";

/** What a frame's contacts are judged with, besides the cars */
export interface OnlineContactFrame {
  /** The frame's step (s): paces each contact's push apart */
  dtS: number;
  /** The car is driven this frame: contact moves it only then (a parked car is passed through, `localSafetyGhost`) */
  driving: boolean;
  /** The room's rule, or its race's */
  collisionMode: CollisionMode;
  /** The car passes through the others now (`LocalContactSafety`: paused, spawning, in the pit lane, idle) */
  localSafetyGhost: boolean;
  /** The online race on (null: a room's practice or qualifying) and its frame */
  race: MultiplayerRace | null;
  frame: MultiplayerRaceFrame | null;
  /** An open race's fair-play rule, while it races (null: none) */
  guard: ContactGuard | null;
  /** The car as the fair-play rule sees it (where it is, how it moves, its brake) */
  guardSelf: GuardBody;
  /** Is a world point in the pit lane (the page's test for every car) */
  inPitlane: (x: number, z: number, y: number) => boolean;
}

const guardOther: GuardBody = { x: 0, z: 0, vx: 0, vz: 0 };

/**
 * Judges the car against each other player's car in `peers` (a room's AI cars are the host's field's: passed over),
 * marks each one the car passes through (`passThrough`, drawn see-through), and resolves the car's half of each
 * contact by the rules, in order. `onHit`: each contact, with the closing speed against the car's velocity before any of
 * this frame's contacts (`carVelocity`). Returns the number of contacts
 */
export function touchOtherPlayers(
  car: SimulatorCar,
  peers: readonly InterpolatedPeerState[],
  f: OnlineContactFrame,
  carVelocity: { readonly x: number; readonly z: number },
  onHit?: (peer: InterpolatedPeerState, closingMs: number) => void
): number {
  const { race, frame, guard } = f;
  let hits = 0;
  for (const p of peers) {
    if (p.isAiPeer) continue;
    const peerInPitlane = f.inPitlane(p.position.x, p.position.z, p.position.y);
    let raceSnap: Parameters<typeof evaluatePeerContact>[0]["race"] = null;
    if (race && frame) {
      const sameRace = p.race?.id === race.start.id;
      const finished = frame.phase === "racing" && sameRace && (race.lapClock.finishTimeS !== null || p.race?.fin !== null);
      const collisionsActiveWithPeer = sameRace && race.collisionsActiveWith(frame, p.peerId);
      let guardBlocked = false;
      let guardRammed = false;
      if (guard && collisionsActiveWithPeer && !finished) {
        guardOther.x = p.position.x;
        guardOther.z = p.position.z;
        guardOther.vx = p.linearVelocity.x;
        guardOther.vz = p.linearVelocity.z;
        guardOther.brake = p.brake;
        guardBlocked = guard.blocks(p.peerId, f.guardSelf, guardOther, p.hazard === true);
        guardRammed = guard.rammed(p.peerId);
      }
      raceSnap = { sameRace, phase: frame.phase, collisionsActiveWithPeer, finished, guardBlocked, guardRammed };
    }
    const verdict = evaluatePeerContact({
      collisionMode: f.collisionMode,
      localSafetyGhost: f.localSafetyGhost,
      peer: {
        isAiPeer: p.isAiPeer,
        contactReady: p.contactReady,
        stale: p.stale,
        desync: p.desync,
        hazard: p.hazard,
        ghost: p.ghost,
        inPitlane: peerInPitlane,
      },
      race: raceSnap,
    });
    p.passThrough = verdict.passThrough;
    if (!f.driving || !verdict.solid) continue;
    if (!resolvePlayerVsRemoteCar(car, p, f.dtS)) continue;
    hits++;
    onHit?.(p, Math.hypot(carVelocity.x - p.linearVelocity.x, carVelocity.z - p.linearVelocity.z));
  }
  return hits;
}

