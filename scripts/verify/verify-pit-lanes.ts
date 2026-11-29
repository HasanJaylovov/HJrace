/**
 * Every circuit's pit lane (src/lib/sim/pit/pit-lane.ts), against its own lap:
 *   - the layouts with no pit lane have none (hill climbs, Dunsfold's teardrop, Spielberg's inner loop);
 *   - a car driven down the lane joins it at the entry, is in the speed-limit zone for most of it, reaches every pit box,
 *     and its lap position only goes forward, crossing the line at most once;
 *   - a car running wide on either side of the lap, 1 to 6 m past the road edge, is never in the lane except where the
 *     lane leaves that side of the road (the entry);
 *   - the speed-limit zone is the circuit's own (its pit lines, `PIT_LIMIT_LINES`), and every real pit box is in it;
 *   - a car down the lane 1.5 m either side of its centreline stays in it from where it joins to the pit exit line;
 *   - with the circuit's model on disk: no wall crosses the lane, the boxes and the ground beside the lane end in a wall,
 *     down the speed-limit zone the ground is pit lane, at the drawn road's height (no car riding over it or sunk in),
 *     the entry and exit roads have no hole where the pit road is missing under the drawn road, and the player's pit
 *     box lies clear of the drawn road;
 *   - on the circuits driven for it (Barbagallo, Chang, Qiddiya, the Red Bull Ring): a car turning in from the pit side of the road is never
 *     off the track before it is in the lane, one coming out of the lane is not off the track on the exit road, and a
 *     car on the exit road that never went in is;
 *   - the pit limiter comes on at the pit entry line and off at the pit exit line (a manual one too), and arriving
 *     over the limit is a speeding call once it lasts.
 * Circuits are read from public/tracks/<id>/track_data.json; a clone has only the RISE layouts, the rest SKIP.
 *
 *   npx tsx scripts/verify/verify-pit-lanes.ts [id ...] [--verbose] [--dir <folder of <id>/track_data.json>]
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as THREE from "three";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../../src/lib/track-data";
import { PIT_LIMIT_LINES, PitLaneTracker, type PitLaneModel } from "../../src/lib/sim/pit/pit-lane";
import { PitStopManager } from "../../src/lib/sim/pit/pit-stop";
import { pitBoxIndex } from "../../src/lib/sim/pit/ai-pit";
import { createPitBoxVisual } from "../../src/lib/render/pit-box-visual";
import { pitLaneWallExcluder, TrackWallQuery, WALL_SEGMENT_STRIDE, createGroundHit } from "../../src/lib/sim/f12026-car/TrackColliderQuery";
import { trackColliders } from "../../src/lib/sim/track-colliders";
import { createAmgGt3Sim } from "../../src/lib/sim/gt3/AmgGt3Sim";
import { loadTrackGeometry, trackModelFiles } from "../lib/glb-geometry";

const NO_PIT_LANE = new Set(["borgloh", "goodwood", "dunsfold", "spielberg_inner"]);
const args = process.argv.slice(2);
const verbose = args.includes("--verbose");
const dirAt = args.indexOf("--dir");
const dir = dirAt >= 0 ? args[dirAt + 1] : "public/tracks";
const only = args.filter((a, i) => !a.startsWith("--") && !(dirAt >= 0 && i === dirAt + 1));
const dataOf = (id: string) => `${dir}/${id}/track_data.json`;
const ids = (only.length ? only : existsSync(dir) ? readdirSync(dir) : [])
  .filter((id) => existsSync(dataOf(id)))
  .sort();

/** Holes where the pit road is missing on the entry and exit roads: 1 m cells, at most this many per layout */
const MAX_ROAD_HOLES = 3;
/** Circuits whose pit entry and exit the track-limits drives check, with the lane metre a lap car runs onto the exit road */
const LIMITS_DRIVES: Record<string, { exitRoadM?: number }> = { barbagallo: {}, chang: {}, qiddiya: {}, spielberg: { exitRoadM: 880 } };

let failures = 0;
const fail = (id: string, msg: string) => {
  failures++;
  console.log(`FAIL  ${id}: ${msg}`);
};
const wrap = (s: number, L: number) => ((s % L) + L) % L;
const wrapHalf = (d: number, L: number) => {
  const w = wrap(d, L);
  return w > L / 2 ? w - L : w;
};

for (const id of ids) {
  setActiveTrack(id, JSON.parse(readFileSync(dataOf(id), "utf8")) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const L = track.totalLengthM;
  const lane = track.pitLane;
  if (NO_PIT_LANE.has(id)) {
    if (lane) fail(id, `expected no pit lane, got one of ${lane.rejoinM - lane.leaveM} m`);
    else console.log(`ok    ${id}: no pit lane`);
    continue;
  }
  if (!lane) {
    fail(id, "no pit lane");
    continue;
  }
  // 0. The circuit's own speed-limit zone, with every real box in it
  const lines = PIT_LIMIT_LINES[id];
  const rawBoxes = ((JSON.parse(readFileSync(dataOf(id), "utf8")) as { pitLane?: { boxes?: unknown[] } }).pitLane?.boxes ?? []).length;
  let zoneOff = false;
  if (lines?.start && lines.end) {
    const a = lane.nearestLaneM(lines.start[0], lines.start[1]).laneM;
    const b = lane.nearestLaneM(lines.end[0], lines.end[1]).laneM;
    const want = [Math.max(lane.leaveM, a), Math.min(lane.rejoinM, b)];
    if (Math.abs(lane.limitStartM - want[0]) > 1 || Math.abs(lane.limitEndM - want[1]) > 1) {
      zoneOff = true;
      fail(id, `limit zone ${lane.limitStartM.toFixed(1)}-${lane.limitEndM.toFixed(1)} m, its pit lines are at ${want[0].toFixed(1)}-${want[1].toFixed(1)} m`);
    }
  }
  if (lines && lane.limitKmh !== lines.kmh) {
    zoneOff = true;
    fail(id, `limit ${lane.limitKmh} km/h, the circuit's is ${lines.kmh}`);
  }
  if (lane.realBoxes && lane.boxes.length !== rawBoxes) {
    zoneOff = true;
    fail(id, `${rawBoxes - lane.boxes.length} of its ${rawBoxes} pit boxes lie outside the speed-limit zone`);
  }

  const offRoadAt = (x: number, z: number, hintS?: number) => {
    const p = track.projectWorldToTrack(x, z, hintS);
    return { off: Math.abs(p.lateralOffset) - p.sample.width / 2, s: p.s };
  };

  // 1. Down the lane
  const tracker = new PitLaneTracker(lane);
  let joinedAt: number | null = null;
  let leftAt: number | null = null;
  let inZoneM = 0;
  let prevS: number | null = null;
  let back = 0;
  let crossings = 0;
  let hint: number | undefined;
  let maxProjGap = 0;
  for (let m = 0; m <= lane.lengthM; m += 1) {
    const pt = lane.pointAt(m);
    const o = offRoadAt(pt.x, pt.z, hint);
    hint = o.s;
    const spot = tracker.update(pt.x, pt.z, o.off, o.s);
    const s = spot ? spot.trackS : o.s;
    if (spot) {
      if (joinedAt === null) joinedAt = m;
      if (spot.inLimitZone) inZoneM += 1;
      maxProjGap = Math.max(maxProjGap, Math.abs(wrapHalf(spot.trackS - o.s, L)));
    } else if (joinedAt !== null && leftAt === null) leftAt = m;
    if (prevS !== null) {
      const ds = wrapHalf(s - prevS, L);
      if (ds < -0.5) back++;
      if (prevS > L * 0.85 && s < L * 0.15) crossings++;
    }
    prevS = s;
  }
  if (joinedAt === null) fail(id, "a car driven down the lane never joins it");
  else if (joinedAt > lane.leaveM + 60) fail(id, `joins the lane ${Math.round(joinedAt - lane.leaveM)} m after it leaves the road`);
  const zoneLen = lane.limitEndM - lane.limitStartM;
  if (inZoneM < zoneLen * 0.9) fail(id, `in the limit zone for ${inZoneM} of its ${Math.round(zoneLen)} m`);
  if (back > 0) fail(id, `lap position went back ${back} times down the lane`);
  if (crossings > 1) fail(id, `crossed the line ${crossings} times down the lane`);
  // 1 m either side of the centreline (a car not glued to it) the car stays in the lane from where it joins to the exit
  // line, even where the lane runs along the road's edge
  let dropped = "";
  for (const across of [-1.5, 1.5]) {
    const t = new PitLaneTracker(lane);
    let hintA: number | undefined;
    let joined = false;
    for (let m = 0; m <= lane.limitEndM; m += 1) {
      const pt = lane.pointAt(m);
      const x = pt.x - pt.tz * across, z = pt.z + pt.tx * across;
      const o = offRoadAt(x, z, hintA);
      hintA = o.s;
      const spot = t.update(x, z, o.off, o.s);
      if (spot) joined = true;
      else if (joined && !dropped) dropped = `${across > 0 ? "+" : ""}${across} m at ${m} m`;
    }
    if (!joined && !dropped) dropped = `${across} m never joins`;
  }
  if (dropped) {
    zoneOff = true;
    fail(id, `a car down the lane off its centreline falls out of it before the pit exit line (${dropped})`);
  }
  // Every box reachable: a car parked in it is in the lane
  let unreachable = 0;
  for (const b of lane.boxes) {
    const t = new PitLaneTracker(lane);
    // come down the lane to it, then step across to the box
    for (let m = lane.leaveM; m <= b.laneM; m += 2) {
      const pt = lane.pointAt(m);
      const o = offRoadAt(pt.x, pt.z);
      t.update(pt.x, pt.z, o.off, o.s);
    }
    const ob = offRoadAt(b.x, b.z);
    const spot = t.update(b.x, b.z, ob.off, ob.s);
    if (!spot) unreachable++;
  }
  if (unreachable) fail(id, `${unreachable} of ${lane.boxes.length} pit boxes are outside the lane`);

  // 2. Running wide, either side
  let strays = 0;
  let strayWhere = "";
  for (const side of [-1, 1]) {
    for (let k = 1; k <= 6; k++) {
      const t = new PitLaneTracker(lane);
      for (let s = 0; s < L * 2; s += 2) {
        const smp = track.getSampleAtDistance(wrap(s, L));
        const lat = side * (smp.width / 2 + k);
        const x = smp.position.x + smp.binormal.x * lat;
        const z = smp.position.z + smp.binormal.z * lat;
        const spot = t.update(x, z, k, wrap(s, L));
        if (spot && !lane.besideLap(wrap(s, L), 80)) {
          strays++;
          if (!strayWhere) strayWhere = `s=${Math.round(wrap(s, L))} side ${side > 0 ? "right" : "left"} +${k} m`;
        }
      }
    }
  }
  if (strays) fail(id, `a car running wide is in the lane away from the pits (${strays} steps, first at ${strayWhere})`);

  // 3. Ground & wall colliders (with the circuit's model on disk): no wall collider crosses the lane's centreline, every
  // pit box is ground, and out from the lane on either side the ground reaches a wall (or the lap's road) before any
  // drop-off: a car stopped in its box, or pulled in past it, can't fall through the world
  let blockedWalls = 0;
  let boxHoles = 0;
  let openEdges = 0;
  let surfaceOff = false;
  const openAt: string[] = [];
  const meshUrl = (JSON.parse(readFileSync(dataOf(id), "utf8")) as { metadata?: { mesh?: { url?: string } } }).metadata?.mesh?.url;
  let modelFiles: { path: string; shared?: string } | null = null;
  try {
    modelFiles = dir === "public/tracks" ? trackModelFiles({ id, meshUrl }) : null;
  } catch {
    modelFiles = null;
  }
  if (modelFiles && existsSync(modelFiles.path) && (!modelFiles.shared || existsSync(modelFiles.shared))) {
    const root = loadTrackGeometry({ id, meshUrl });
    const { ground, walls } = trackColliders(root);
    const nearBuf = new Int32Array(512);
    const segs = walls.segments;
    const cross2 = (ux: number, uz: number, vx: number, vz: number) => ux * vz - uz * vx;
    const crosses = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number) => {
      const rx = bx - ax, rz = bz - az;
      const sx = dx - cx, sz = dz - cz;
      const den = cross2(rx, rz, sx, sz);
      if (Math.abs(den) <= 1e-9) return false;
      const qx = cx - ax, qz = cz - az;
      const tt = cross2(qx, qz, sx, sz) / den;
      const uu = cross2(qx, qz, rx, rz) / den;
      return tt >= 0 && tt <= 1 && uu >= 0 && uu <= 1;
    };
    for (let m = Math.max(0, lane.leaveM - 25); m <= Math.min(lane.lengthM, lane.rejoinM + 25); m += 1) {
      const p0 = lane.pointAt(m);
      const p1 = lane.pointAt(Math.min(lane.lengthM, m + 1));
      const n = walls.near(p0.x, p0.z, 2.5, nearBuf);
      for (let k = 0; k < n; k++) {
        const o = nearBuf[k] * WALL_SEGMENT_STRIDE;
        if (crosses(p0.x, p0.z, p1.x, p1.z, segs[o], segs[o + 1], segs[o + 2], segs[o + 3])) blockedWalls++;
      }
    }
    if (blockedWalls > 0) fail(id, `${blockedWalls} wall collider segment(s) cross the pit lane centerline`);
    if (ground) {
      const hit = createGroundHit();
      for (const b of lane.boxes) {
        const pt = lane.pointAt(b.laneM);
        for (const along of [-2.5, 0, 2.5]) {
          for (const across of [-1.2, 0, 1.2]) {
            const x = b.x + pt.tx * along - pt.tz * across;
            const z = b.z + pt.tz * along + pt.tx * across;
            if (!ground.query(x, z, b.y + 4, hit) || hit.height < b.y - 4) boxHoles++;
          }
        }
      }
      if (boxHoles > 0) fail(id, `${boxHoles} point(s) of the pit boxes have no ground`);
      const firstBox = Math.min(...lane.boxes.map((b) => b.laneM));
      const lastBox = Math.max(...lane.boxes.map((b) => b.laneM));
      const maxBox = Math.max(...lane.boxes.map((b) => Math.abs(b.offsetM)));
      let hintS: number | undefined;
      for (let m = Math.max(0, lane.leaveM - 20); m <= Math.min(lane.lengthM, lane.rejoinM + 20); m += 2) {
        const pt = lane.pointAt(m);
        if (!ground.query(pt.x, pt.z, pt.y + 4, hit)) {
          openEdges++;
          if (openAt.length < 4) openAt.push(`${m.toFixed(0)} m, centre`);
          continue;
        }
        const cy = hit.height;
        const rx = -pt.tz, rz = pt.tx;
        for (const sign of [1, -1] as const) {
          const boxSide = lane.boxes.some((b) => Math.sign(b.offsetM) === sign);
          const reach = boxSide && m >= firstBox - 12 && m <= lastBox + 12 ? maxBox + 12 : 9;
          let px = pt.x, pz = pt.z;
          let lastX = px, lastZ = pz;
          let voidFrom = NaN;
          for (let o = 0.25; o <= reach + 1e-6; o += 0.25) {
            const x = pt.x + rx * o * sign, z = pt.z + rz * o * sign;
            let walled = false;
            const n = walls.near(x, z, 1, nearBuf);
            for (let k = 0; k < n && !walled; k++) {
              const q = nearBuf[k] * WALL_SEGMENT_STRIDE;
              if (crosses(px, pz, x, z, segs[q], segs[q + 1], segs[q + 2], segs[q + 3])) walled = true;
            }
            if (walled) break;
            px = x;
            pz = z;
            if (ground.query(x, z, cy + 6, hit) && hit.height >= cy - 4) {
              voidFrom = NaN;
              lastX = x;
              lastZ = z;
              continue;
            }
            if (Number.isNaN(voidFrom)) voidFrom = o;
            if (o - voidFrom < 1 - 1e-6) continue;
            // A drop-off beside the lap's road is the circuit's edge, not the pit's
            const pr = track.projectWorldToTrack(lastX, lastZ, hintS);
            hintS = pr.s;
            if (Math.abs(pr.lateralOffset) - pr.sample.width / 2 >= 2) {
              openEdges++;
              if (openAt.length < 4) openAt.push(`${m.toFixed(0)} m, ${(voidFrom * sign).toFixed(1)} m across`);
            }
            break;
          }
        }
      }
      if (openEdges > 0) fail(id, `${openEdges} place(s) where the pit ground ends in a drop with no wall (${openAt.join("; ")})`);

      // 4. Down the speed-limit zone, the fast lane (its centre and 0.8 m either side: a car's wheels) is pit lane, at the drawn road's
      // height: the highest up-facing face of the circuit's drawn model within 0.8 m under to 0.6 m over the ground
      const drawnAt = drawnFaces(root, lane);
      const offPitAt: string[] = [];
      const offDrawnAt: string[] = [];
      let samples = 0;
      let offPit = 0;
      let offDrawn = 0;
      for (let m = lane.limitStartM; m <= lane.limitEndM; m += 1) {
        const pt = lane.pointAt(m);
        for (const across of [-0.8, 0, 0.8]) {
          const x = pt.x - pt.tz * across, z = pt.z + pt.tx * across;
          // Within reach of the lap's road (where the lane merges with it) the ground is the lap's
          const lap = track.projectWorldToTrack(x, z);
          if (Math.abs(lap.lateralOffset) - lap.sample.width / 2 < 3) continue;
          if (!ground.query(x, z, pt.y + 3, hit)) continue;
          samples++;
          // The lap's own road beside a lane with no wall between (Le Mans) is driven on as it is
          if (hit.surface !== "pitlane" && hit.surface !== "road") {
            offPit++;
            if (offPitAt.length < 4) offPitAt.push(`${m.toFixed(0)} m ${hit.surface}`);
          }
          const d = drawnAt(x, z, hit.height - 0.8, hit.height + 0.6);
          if (d === d && Math.abs(d - hit.height) > 0.05) {
            offDrawn++;
            if (offDrawnAt.length < 4) offDrawnAt.push(`${m.toFixed(0)} m ${(hit.height - d).toFixed(2)} m`);
          }
        }
      }
      // A kerb or a seam here and there; not a stretch of run-off or grass, or of a car riding over the road or sunk in it
      if (offPit > samples * 0.02) {
        surfaceOff = true;
        fail(id, `${offPit} of ${samples} points down the speed-limit zone are not pit lane (${offPitAt.join("; ")})`);
      }
      if (offDrawn > samples * 0.02) {
        surfaceOff = true;
        fail(id, `${offDrawn} of ${samples} points down the speed-limit zone are off the drawn road's height (${offDrawnAt.join("; ")})`);
      }
    }

    if (ground) {
      const hit = createGroundHit();
      // 5. On the entry and exit roads, within 2.5 m of the centreline: no hole where the pit road is missing and the
      // ground under the drawn road lies more than 12 cm under it (a 1 m cell mostly so)
      const drawnAt = drawnFaces(root, lane);
      const cells = new Map<string, [number, number]>();
      let hintH: number | undefined;
      for (let m = Math.max(0, lane.leaveM - 25); m <= Math.min(lane.lengthM, lane.rejoinM + 25); m += 0.5) {
        if (m >= lane.limitStartM && m <= lane.limitEndM) continue;
        const pt = lane.pointAt(m);
        for (let across = -2.5; across <= 2.5 + 1e-6; across += 0.25) {
          const x = pt.x - pt.tz * across, z = pt.z + pt.tx * across;
          const lap = track.projectWorldToTrack(x, z, hintH);
          hintH = lap.s;
          if (Math.abs(lap.lateralOffset) - lap.sample.width / 2 < 3) continue;
          if (!ground.query(x, z, pt.y + 3, hit)) continue;
          const d = drawnAt(x, z, hit.height - 0.6, hit.height + 0.6);
          if (!(d === d)) continue;
          const key = `${Math.floor(m)}:${Math.floor(across)}`;
          const c = cells.get(key) ?? [0, 0];
          c[0]++;
          if (hit.height < d - 0.12 && !hit.source.startsWith("Track_Surface_Pitlane")) c[1]++;
          cells.set(key, c);
        }
      }
      const holes = [...cells].filter(([, c]) => c[0] >= 4 && c[1] >= c[0] * 0.75).map(([k]) => k.replace(":", " m, ") + " m across");
      if (holes.length > MAX_ROAD_HOLES) {
        surfaceOff = true;
        fail(id, `${holes.length} holes in the entry and exit roads where the pit road is missing (${holes.slice(0, 4).join("; ")})`);
      }
      // 6. The player's pit box, laid on the ground, is not under the drawn road (it showed nowhere where it was)
      const box = lane.boxes[pitBoxIndex(lane as PitLaneModel, 0, 1)];
      if (box) {
        const vis = createPitBoxVisual(box);
        vis.seatOnGround((x, z) => (ground.query(x, z, box.y + 4, hit) ? hit.height : null));
        vis.group.updateMatrixWorld(true);
        const v = new THREE.Vector3();
        let covered = 0;
        let total = 0;
        for (let along = -3; along <= 3; along += 0.5) {
          for (let acrossB = -1.5; acrossB <= 1.5; acrossB += 0.5) {
            v.set(acrossB, 0.01, along).applyMatrix4(vis.group.matrixWorld);
            total++;
            const d = drawnAt(v.x, v.z, v.y - 1, v.y + 0.3);
            if (d === d && d > v.y) covered++;
          }
        }
        vis.dispose();
        if (covered > total * 0.25) {
          surfaceOff = true;
          fail(id, `the player's pit box (${box.index}) lies under the drawn road over ${covered} of ${total} points`);
        }
      }
    }

    // 7. Track limits at the pit entry and exit, with a car (the circuits driven for it)
    const drives = LIMITS_DRIVES[id];
    if (drives && ground) {
      const failsBefore = failures;
      const drive = (fromM: number, toM: number, across: (m: number) => number, inLane: boolean) => {
        const car = createAmgGt3Sim(track, root);
        car.autoGearbox = true;
        const at = (m: number) => {
          const p = lane.pointAt(m);
          const o = across(m) * lane.side;
          return { x: p.x - p.tz * o, z: p.z + p.tx * o, tx: p.tx, tz: p.tz };
        };
        const p0 = at(fromM);
        const want = Math.min(lane.limitKmh, 60) / 3.6 - 1;
        car.restorePose!({ x: p0.x, z: p0.z, yawRad: Math.atan2(p0.tx, p0.tz), speedMs: want, s: track.projectWorldToTrack(p0.x, p0.z).s, pitLane: inLane });
        const log: { m: number; off: boolean; lane: boolean }[] = [];
        let m = fromM;
        for (let step = 0; step < 120 * 120 && m < toM; step++) {
          const pos = car.worldPosition;
          m = lane.nearestLaneM(pos.x, pos.z).laneM;
          const tgt = at(Math.min(lane.lengthM, m + 8));
          const q = car.worldQuaternion;
          const yaw = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
          let err = Math.atan2(tgt.x - pos.x, tgt.z - pos.z) - yaw;
          while (err > Math.PI) err -= 2 * Math.PI;
          while (err < -Math.PI) err += 2 * Math.PI;
          const v = car.vxMs;
          car.step(1 / 120, { throttle: v < want - 0.5 ? 0.4 : 0, brake: v > want + 1 ? 0.5 : 0, analogSteer: Math.max(-1, Math.min(1, -err * 2.2)) });
          log.push({ m, off: car.telemetry.offTrack, lane: Boolean(car.telemetry.pitLane) });
        }
        return log;
      };
      // Turning in from the pit side of the road (3 m to that side by where the lane leaves it): never off the track
      // before it is in the lane, and in it by the entry line
      const rampTo = Math.max(10, lane.leaveM - 20);
      const inLog = drive(0, lane.limitStartM + 10, (m) => 3 * Math.min(1, m / rampTo), false);
      const firstLane = inLog.findIndex((f) => f.lane);
      const offBefore = inLog.slice(0, firstLane < 0 ? inLog.length : firstLane).find((f) => f.off);
      if (firstLane < 0 || inLog[firstLane].m > lane.limitStartM) fail(id, "a car turning in from the pit side of the road is not in the lane by the entry line");
      else if (offBefore) fail(id, `a car turning in from the pit side of the road is off the track on the pit entry road at ${offBefore.m.toFixed(0)} m`);
      // Out of the lane along the exit road to the track: never off the track
      const outLog = drive(lane.limitEndM - 20, Math.min(lane.lengthM - 1, lane.rejoinM + 30), () => 0, true);
      const offOut = outLog.find((f) => f.off);
      if (offOut) fail(id, `a car coming out of the pit lane is off the track on the exit road at ${offOut.m.toFixed(0)} m`);
      // On to the exit road from the lap (never in the lane): off the track there
      if (drives.exitRoadM !== undefined) {
        const cutLog = drive(drives.exitRoadM, Math.min(lane.lengthM - 1, lane.rejoinM), () => 0, false);
        if (!cutLog.some((f) => f.off)) fail(id, `a lap car on the pit exit road (from ${drives.exitRoadM} m) is not off the track`);
      }
      if (failures > failsBefore) surfaceOff = true;
      else
        console.log(
          `ok    ${id}: into the lane from the pit side and out down the exit road, never off the track${drives.exitRoadM !== undefined ? "; a lap car on the exit road is" : ""}`
        );
    }

    // Drive an actual car into Watkins Glen pit entry, all the way down the pit lane, and out the pit exit
    if (id === "watkins_glen" || id === "watkins_glen_short") {
      const car = createAmgGt3Sim(track, root);
      car.autoGearbox = true;
      const startM = Math.max(0, lane.leaveM - 25);
      const targetM = Math.min(lane.lengthM - 5, lane.rejoinM + 35);
      const startPt = lane.pointAt(startM);
      const startProj = track.projectWorldToTrack(startPt.x, startPt.z);
      const startYaw = Math.atan2(startPt.tx, startPt.tz);
      car.restorePose!({ x: startPt.x, z: startPt.z, yawRad: startYaw, speedMs: 14, s: startProj.s });
      let wallHits = 0;
      let lastWallAtMs = car.telemetry.f12026?.wallImpact?.atMs ?? -1;
      let reachedM = startM;
      const dt = 1 / 60;
      for (let step = 0; step < 60 * 65; step++) {
        // Pure pursuit toward a point 12 m ahead along the pit centerline
        const pos = car.worldPosition;
        let bestM = reachedM;
        let bestD2 = Infinity;
        for (let m = Math.max(0, reachedM - 10); m <= Math.min(lane.lengthM, reachedM + 40); m += 2) {
          const q = lane.pointAt(m);
          const d2 = (q.x - pos.x) ** 2 + (q.z - pos.z) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestM = m;
          }
        }
        reachedM = Math.max(reachedM, bestM);
        const aim = lane.pointAt(Math.min(lane.lengthM, bestM + 12));
        const q = car.worldQuaternion;
        const yaw = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
        const desiredYaw = Math.atan2(aim.x - pos.x, aim.z - pos.z);
        let err = desiredYaw - yaw;
        while (err > Math.PI) err -= 2 * Math.PI;
        while (err < -Math.PI) err += 2 * Math.PI;
        const steer = Math.max(-1, Math.min(1, -err * 2.2));
        const throttle = car.vxMs < 15 ? 0.35 : 0;
        const brake = car.vxMs > 18 ? 0.25 : 0;
        car.step(dt, { throttle, brake, analogSteer: steer });
        const wi = car.telemetry.f12026?.wallImpact;
        if (wi && wi.atMs !== lastWallAtMs) {
          lastWallAtMs = wi.atMs;
          if (wi.speedMs > 1.5) wallHits++;
        }
        if (reachedM >= targetM) break;
      }
      if (wallHits > 0 || reachedM < targetM) {
        fail(id, `car pit-lane drive hit wall (${wallHits} hits, reached lane ${reachedM.toFixed(0)} m vs target ${targetM.toFixed(0)} m)`);
      } else {
        console.log(`ok    ${id}: car drove pit entry -> pit lane -> pit exit unobstructed to lane ${reachedM.toFixed(0)} m (0 wall hits)`);
      }
      // Pit boxes sit right of the fast lane inside the painted box strip (not at +3.2 m in the fast lane)
      // (laid-out boxes only: the hosted data has the real ones, AC_PIT_n, from lane 217 m)
      const badBox = lane.realBoxes ? undefined : lane.boxes.find((b) => b.offsetM < 7.5 || b.offsetM > 10.5 || b.laneM < 300 || b.laneM > 700);
      if (badBox) {
        fail(id, `pit box #${badBox.index} outside box strip (laneM=${badBox.laneM.toFixed(1)}, offsetM=${badBox.offsetM.toFixed(2)})`);
      } else {
        const minOff = Math.min(...lane.boxes.map((b) => b.offsetM));
        const maxOff = Math.max(...lane.boxes.map((b) => b.offsetM));
        console.log(`ok    ${id}: all ${lane.boxes.length} pit boxes sit in box area (offsetM ${minOff.toFixed(2)}..${maxOff.toFixed(2)} m)`);
      }
    }
  }

  const ok =
    joinedAt !== null &&
    !back &&
    crossings <= 1 &&
    !unreachable &&
    !strays &&
    !zoneOff &&
    blockedWalls === 0 &&
    boxHoles === 0 &&
    openEdges === 0 &&
    !surfaceOff;
  if (ok || verbose) {
    console.log(
      `${ok ? "ok   " : "     "} ${id}: lane ${Math.round(lane.rejoinM - lane.leaveM)} m off the road (s ${Math.round(
        lane.leaveTrackS
      )} -> ${Math.round(lane.rejoinTrackS)}), ${lane.boxes.length} ${lane.realBoxes ? "real" : "laid-out"} boxes, ${
        lane.side > 0 ? "right" : "left"
      } side, limit ${lane.limitKmh} km/h, lane vs projection ${maxProjGap.toFixed(1)} m${
        leftAt !== null ? `, rejoins at lane ${leftAt} m` : ""
      }`
    );
  }
}
/**
 * The circuit's drawn model (`Track_Model`, less decals and see-through layers) near the lane, as the height of its
 * highest up-facing face at a point within a window (NaN where none is)
 */
function drawnFaces(
  root: THREE.Object3D,
  lane: { lengthM: number; pointAt(m: number): { x: number; z: number } }
): (x: number, z: number, lo: number, hi: number) => number {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let m = 0; m <= lane.lengthM; m += 5) {
    const p = lane.pointAt(m);
    x0 = Math.min(x0, p.x - 25); x1 = Math.max(x1, p.x + 25); z0 = Math.min(z0, p.z - 25); z1 = Math.max(z1, p.z + 25);
  }
  const C = 2;
  const nx = Math.ceil((x1 - x0) / C);
  const cells = new Map<number, number[]>();
  const tris: number[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.getObjectByName("Track_Model")?.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    for (let n: THREE.Object3D | null = mesh; n && n !== root; n = n.parent) if (n.userData?.decal || n.userData?.groove || n.userData?.hidden) return;
    if (mesh.userData?.alphaMode === "BLEND") return;
    const pos = mesh.geometry.getAttribute("position");
    const idx = mesh.geometry.getIndex();
    const count = idx ? idx.count : pos.count;
    for (let i = 0; i + 2 < count; i += 3) {
      a.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2).applyMatrix4(mesh.matrixWorld);
      const lx = Math.min(a.x, b.x, c.x), hx = Math.max(a.x, b.x, c.x), lz = Math.min(a.z, b.z, c.z), hz = Math.max(a.z, b.z, c.z);
      if (hx < x0 || lx > x1 || hz < z0 || lz > z1) continue;
      const ny = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
      const len = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).length();
      if (!(len > 1e-8) || Math.abs(ny) < 0.8 * len) continue;
      const t = tris.length / 9;
      tris.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      for (let zz = Math.floor((lz - z0) / C); zz <= Math.floor((hz - z0) / C); zz++) {
        for (let xx = Math.floor((lx - x0) / C); xx <= Math.floor((hx - x0) / C); xx++) {
          const k = zz * nx + xx;
          const list = cells.get(k);
          if (list) list.push(t);
          else cells.set(k, [t]);
        }
      }
    }
  });
  return (x, z, lo, hi) => {
    let best = NaN;
    for (const t of cells.get(Math.floor((z - z0) / C) * nx + Math.floor((x - x0) / C)) ?? []) {
      const o = t * 9;
      const d = (tris[o + 5] - tris[o + 8]) * (tris[o] - tris[o + 6]) + (tris[o + 6] - tris[o + 3]) * (tris[o + 2] - tris[o + 8]);
      if (Math.abs(d) < 1e-12) continue;
      const l1 = ((tris[o + 5] - tris[o + 8]) * (x - tris[o + 6]) + (tris[o + 6] - tris[o + 3]) * (z - tris[o + 8])) / d;
      const l2 = ((tris[o + 8] - tris[o + 2]) * (x - tris[o + 6]) + (tris[o] - tris[o + 6]) * (z - tris[o + 8])) / d;
      const l3 = 1 - l1 - l2;
      if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
      const y = l1 * tris[o + 1] + l2 * tris[o + 4] + l3 * tris[o + 7];
      if (y >= lo && y <= hi && !(y <= best)) best = y;
    }
    return best;
  };
}

// The pit limiter against the speed-limit zone (pit-stop.ts, always runs): on at the entry line by itself, off at the
// exit line (one switched on by hand before the entry line too), and arriving over the limit is a call once it lasts
{
  const lane = { limitKmh: 60, boxes: [{ index: 0, laneM: 300, offsetM: 4 }], besideLap: () => false } as unknown as PitLaneModel;
  const frame = (laneM: number, kmh: number, dtS = 0.05) => ({
    dtS,
    lane: { laneM, offsetM: 0, inLimitZone: laneM >= 100 && laneM <= 500 },
    trackS: 0,
    speedMs: kmh / 3.6,
    damage: 0,
    punctures: 0,
    canService: true,
  });
  const errors: string[] = [];
  const auto = new PitStopManager(lane, "soft");
  auto.update(frame(90, 60));
  if (auto.limiterOn) errors.push("on before the entry line");
  auto.update(frame(101, 60));
  if (!auto.limiterOn) errors.push("not on past the entry line");
  auto.update(frame(499, 60));
  auto.update(frame(501, 60));
  if (auto.limiterOn) errors.push("still on past the exit line");
  const manual = new PitStopManager(lane, "soft");
  manual.update(frame(50, 60));
  manual.toggleLimiter();
  if (!manual.limiterOn) errors.push("the key does not switch it on before the line");
  manual.update(frame(101, 60));
  manual.update(frame(501, 60));
  if (manual.limiterOn) errors.push("one switched on before the entry line is still on past the exit line");
  manual.toggleLimiter();
  if (!manual.limiterOn) errors.push("the key does not switch it on again past the exit line");
  const fast = new PitStopManager(lane, "soft");
  let calledAt = -1;
  for (let i = 0; i < 20; i++) if (fast.update(frame(101 + i, 64)).speeding && calledAt < 0) calledAt = i;
  if (calledAt < 0 || calledAt < 7) errors.push(`4 km/h over the limit is called after ${calledAt < 0 ? "never" : `${(calledAt + 1) * 0.05} s`}, not 0.4 s`);
  const slight = new PitStopManager(lane, "soft");
  for (let i = 0; i < 40; i++) if (slight.update(frame(101 + i, 62)).speeding) errors.push("2 km/h over the limit is called");
  if (errors.length) fail("pit limiter", errors.join("; "));
  else console.log("ok    pit limiter: on at the entry line, off at the exit line (a manual one too), a speeding call after 0.4 s over");
}

// Synthetic unit check for pitLaneWallExcluder (always runs even without hosted GLBs)
{
  const px: number[] = [];
  const pz: number[] = [];
  const cum: number[] = [];
  for (let m = 0; m <= 200; m += 2) {
    px.push(0);
    pz.push(m);
    cum.push(m);
  }
  const excluder = pitLaneWallExcluder({
    px,
    pz,
    cum,
    leaveM: 40,
    rejoinM: 160,
    boxes: [{ x: 3.2, z: 100, laneM: 100 }],
  });
  const makeWall = (ax: number, az: number, bx: number, bz: number) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([ax, 0, az, bx, 0, bz, bx, 3, bz, ax, 0, az, bx, 3, bz, ax, 3, az], 3));
    const mesh = new THREE.Mesh(g);
    mesh.name = "Track_Collider_Wall_Right";
    return mesh;
  };
  const root = new THREE.Group();
  // Return panel crossing straight across pit entry at z = 50
  root.add(makeWall(-4, 50, 4, 50));
  // Exit blocking panel 16 m past rejoinM (as seen on Okayama Drift / Piper)
  root.add(makeWall(-4, 176, 4, 176));
  // Wall segment cutting through a pit box at (3.2, 100)
  root.add(makeWall(3.2, 95, 3.2, 105));
  // Legitimate parallel pit wall on the track side (-4 m)
  root.add(makeWall(-4, 40, -4, 160));
  const unfiltered = TrackWallQuery.fromTrackRoot(root);
  const filtered = TrackWallQuery.fromTrackRoot(root, [], undefined, excluder);
  if (unfiltered.segmentCount !== 4 || filtered.segmentCount !== 1) {
    fail("pitLaneWallExcluder", `expected entry/exit/box panels stripped (4 -> 1), got ${unfiltered.segmentCount} -> ${filtered.segmentCount}`);
  } else {
    console.log("ok    pitLaneWallExcluder: strips entry, exit (+16 m) and pit-box walls while keeping parallel pit wall");
  }
}

if (!ids.length) console.log("SKIP  pit lanes (no circuits under public/tracks)");
if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log(`\npit lanes: ${ids.length} circuits checked`);
