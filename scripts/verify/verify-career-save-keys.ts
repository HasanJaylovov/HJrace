/**
 * Careers an older build cannot read, kept under a second storage key (`librecorsa.career2`): what the released build
 * (fixtures/career-released/, a frozen copy of the career and account sync code players run today) does with that key.
 *
 *   Premise: the released account sync never collects, applies, removes or tombstones a key it does not know, and
 *   carries the cloud's copy of it through every merge (combine, cloud, local), `apply` and `dropsOf`; a device on the
 *   released build syncing with a newer or an older copy of the key in its storage regresses neither copy. Checked
 *   with a fresh sync state and with one the released build wrote: it holds. Checked with one the new build would
 *   have written on the same device (its `librecorsa.syncState` is shared by every build and tab of the device): it
 *   does NOT hold. The released collect tombstones a key that state lists, and the cloud's copy goes. Those checks
 *   ("FACT") pin the released behaviour so a design can be judged against it.
 *
 *   npx tsx scripts/verify/verify-career-save-keys.ts
 */
import type { SaveDoc } from "../../src/lib/account/api-types";
import type { CarId } from "../../src/lib/cars/car-registry";
import { CAREER_SERIES, seriesById, startingSeries, type CareerContent } from "../../src/lib/career/ladder";
import { newCareer, type CareerSave } from "../../src/lib/career/career-state";
import * as released from "./fixtures/career-released/save-model";
import * as releasedCareer from "./fixtures/career-released/career-state";
import * as releasedLadder from "./fixtures/career-released/ladder";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok " : "FAIL "} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
};

const K1 = "librecorsa.career";
const K2 = "librecorsa.career2";

/** An in-memory localStorage */
class MemStorage implements released.StorageLike {
  readonly data = new Map<string, string>();
  constructor(init: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(init)) this.data.set(k, v);
  }
  get length() {
    return this.data.size;
  }
  key(i: number) {
    return [...this.data.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

const saveText = (runs: { id: string; updatedAt: number; tag: string }[]) => JSON.stringify({ v: 1, runs, activeId: runs[0]?.id ?? null });
const OLDER2 = saveText([{ id: "f1", updatedAt: 100, tag: "older" }]);
const NEWER2 = saveText([{ id: "f1", updatedAt: 200, tag: "newer" }]);
const ROAD1 = saveText([{ id: "r1", updatedAt: 50, tag: "road" }]);

/** A cloud save holding both career keys (and a race history, so it is not empty) */
function cloudDoc(k2: string, t2: number): SaveDoc {
  const doc = released.emptySave(1000, "other device");
  doc.keys[K1] = { value: ROAD1, t: 10 };
  doc.keys[K2] = { value: k2, t: t2 };
  doc.keys["librecorsa.raceHistory"] = { value: "[]", t: 10 };
  return doc;
}

/**
 * One sync of a device on the released build, as its sync engine runs it (sync-engine.ts): collect, combine with the
 * cloud's save (`choice`, `base`), apply the result with `dropsOf`, read back, the new base
 */
function releasedSync(storage: MemStorage, state: released.SyncState, cloud: SaveDoc, choice: "combine" | "cloud" | "local", base: released.SyncBase | null, now: number) {
  const mine = released.collect(storage, state, { now, savedBy: "released device" });
  const result = released.combineSaves(mine.doc, cloud, choice, { base });
  const done = released.apply(storage, result, mine.state, released.dropsOf(mine.doc, result));
  const after = released.collect(storage, done.state, { now, savedBy: "released device" });
  const nextBase = released.nextBase(result, mine.doc, after.doc, base);
  return { local: mine.doc, result, state: after.state, base: nextBase };
}

// ---------------------------------------------------------------------------------------------------------------
console.log("Premise: the released account sync and a second career key");

check("released classifyKey does not know librecorsa.career2", released.classifyKey(K2) === null && !released.isSyncedKey(K2));

{
  // A device that ran only the released build: a fresh sync state
  const storage = new MemStorage({ [K1]: ROAD1, [K2]: OLDER2 });
  const got = released.collect(storage, released.emptySyncState(), { now: 5000, savedBy: "d" });
  check("released collect leaves career2 out of the save", got.doc.keys[K2] === undefined);
  check("released collect does not tombstone career2 (fresh sync state)", got.doc.removed[K2] === undefined && got.state.removed[K2] === undefined);
  // Collected again later, by a sync state it wrote itself
  const again = released.collect(storage, got.state, { now: 6000, savedBy: "d" });
  check("released collect does not tombstone career2 (a sync state the released build wrote)", again.doc.removed[K2] === undefined);

  const doc = cloudDoc(NEWER2, 300);
  const applied = released.apply(storage, doc, got.state);
  check("released apply does not write career2", storage.getItem(K2) === OLDER2 && applied.state.keys[K2] === undefined);
  const gone = released.emptySave(1, "x");
  gone.removed[K2] = 9999;
  released.apply(storage, gone, got.state, { [K2]: OLDER2 });
  check("released apply does not remove career2 (a cloud tombstone, a drop)", storage.getItem(K2) === OLDER2);

  for (const choice of ["combine", "cloud", "local"] as const) {
    const res = released.combineSaves(got.doc, doc, choice, {});
    check(`released combineSaves (${choice}) keeps the cloud's career2`, res.keys[K2]?.value === NEWER2 && res.removed[K2] === undefined);
    check(`released dropsOf (${choice}) never names career2`, released.dropsOf(got.doc, res)[K2] === undefined);
  }
}

// The worst cases: the cloud's copy newer than the device's, and the device's newer than the cloud's
for (const [label, local2, cloud2] of [
  ["cloud newer, device older", OLDER2, NEWER2],
  ["device newer, cloud older", NEWER2, OLDER2],
] as const) {
  for (const choice of ["combine", "cloud", "local"] as const) {
    const storage = new MemStorage({ [K1]: ROAD1, [K2]: local2 });
    const first = released.collect(storage, released.emptySyncState(), { now: 5000, savedBy: "d" });
    const s = releasedSync(storage, first.state, cloudDoc(cloud2, 300), choice, null, 6000);
    check(
      `released sync (${choice}), ${label}: neither copy regressed`,
      s.result.keys[K2]?.value === cloud2 && s.result.removed[K2] === undefined && storage.getItem(K2) === local2,
      `cloud ${s.result.keys[K2]?.value ?? "removed"}, device ${storage.getItem(K2)}`
    );
  }
}

{
  // The same device ran the new build before (a cached tab of the released build beside it, or a rollback): the
  // new build's sync registers career2 as a synced key, so the shared sync state it leaves holds career2 among the
  // keys it saw and in the account's base, exactly as its collect and nextBase record any synced key
  const storage = new MemStorage({ [K1]: ROAD1, [K2]: NEWER2 });
  const fresh = released.collect(storage, released.emptySyncState(), { now: 5000, savedBy: "d" });
  const h2 = released.hashText(NEWER2);
  const newBuildState: released.SyncState = { ...fresh.state, keys: { ...fresh.state.keys, [K2]: { h: h2, t: 4000 } } };
  const newBuildBase: released.SyncBase = { keys: { [K1]: released.hashText(ROAD1), [K2]: h2 }, settings: {} };
  const got = released.collect(storage, newBuildState, { now: 7000, savedBy: "released tab" });
  // FOUND 9 Dec 2026: this is where the premise fails. The released collect tombstones every key the shared sync state
  // lists in `keys` that it did not collect itself, known or not; `carryUnknown` then lets that tombstone (stamped now)
  // beat the cloud's value. These checks hold the released code's behaviour as a fact: whatever design syncs a second
  // career key must never let the new build list it in `SyncState.keys` (or the cloud loses it)
  check(
    "FACT: released collect tombstones career2 when the new build's sync state lists it in keys",
    got.doc.removed[K2] === 7000 && got.state.keys[K2] === undefined,
    `removed[career2] = ${got.doc.removed[K2]}`
  );
  const cloud = cloudDoc(NEWER2, 4000);
  const res = released.combineSaves(got.doc, cloud, "combine", { base: newBuildBase });
  check(
    "FACT: that released sync drops the cloud's career2 (the tombstone wins: newer than the value)",
    res.keys[K2] === undefined && res.removed[K2] === 7000,
    `cloud keys[career2] ${res.keys[K2] ? "kept" : "gone"}, removed[career2] = ${res.removed[K2]}`
  );
  // The device's own copy stays (the released apply never removes an unknown key), but every other device whose copy
  // is still its base takes the cloud's removal at its next sync (save-model.ts combineValues: a side at the base
  // takes the other side) and its apply deletes the key there
  released.apply(storage, res, got.state, released.dropsOf(got.doc, res));
  check("FACT: the released device itself keeps its storage copy", storage.getItem(K2) === NEWER2);
}

// ---------------------------------------------------------------------------------------------------------------
console.log("\nThe released career code (the review's finding 1, for the record)");
{
  const content: CareerContent = {
    tracks: new Set(CAREER_SERIES.flatMap((s) => s.calendar)),
    cars: new Set(CAREER_SERIES.flatMap((s) => s.cars) as CarId[]),
  };
  const formula = newCareer("formula", startingSeries("formula", content)[0].id, content, 11);
  const road = newCareer("road", startingSeries("road", content)[0].id, content, 12);
  const save: CareerSave = { v: 1, runs: [formula!, road!], activeId: formula!.id };
  const parsed = releasedCareer.parseCareerSave(JSON.parse(JSON.stringify(save)));
  check(
    "the released parse drops a Formula career and keeps a road one",
    parsed.runs.length === 1 && parsed.runs[0].id === road!.id && parsed.activeId === road!.id,
    `${parsed.runs.map((r) => r.discipline).join(",")} active ${parsed.activeId}`
  );
  const missing = releasedLadder.CAREER_SERIES.filter((s) => !seriesById(s.id));
  check("every released series id is still in the ladder", missing.length === 0, missing.map((s) => s.id).join(","));
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll checks passed");
