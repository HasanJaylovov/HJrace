/**
 * Players' reports of other drivers (cloudflare/api/reports.ts, src/lib/net/report-clip.ts, #251): the clip the game
 * cuts from its replay, the caps that keep the queue free to run, the 30-day purge, and the owner's decisions.
 *
 *   npx tsx scripts/verify/verify-reports.ts
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { adminListReports, adminReport, adminResolveReport, MAX_CLIP_CHARS, REPORTS_PER_DAY, REPORTS_PER_KEY_PER_DAY, submitReport } from '../../cloudflare/api/reports';
import { sha256Hex } from '../../cloudflare/api/board';
import { buildReportClip, NEAR_M, type ClipSource } from '../../src/lib/net/report-clip';
import { reportRaceId } from '../../src/lib/net/report-client';
import type { ReplayCarState } from '../../src/lib/sim/lap-types';
import { fakeD1, fakeR2 } from '../lib/fake-cloudflare';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};

const car = (id: string, x: number, z: number, speedKmh = 180): ReplayCarState => ({ id, x, y: 0, z, qx: 0, qy: 0, qz: 0, qw: 1, speedKmh, steer: 0, throttle: 1, brake: 0, gear: 5, rpm: 9000 });

// ---- The clip -------------------------------------------------------------------------------------------------------
const src: ClipSource = {
  startS: 0,
  endS: 300,
  // The player and NEA close behind; FAR a kilometre away all the while
  frameAt: (t) => ({ cars: [car('player', 0, t * 50), car('peer_near', 1, t * 50 - 8), car('peer_far', 0, t * 50 + 1000)] }),
};
const clip = buildReportClip(src, {
  markS: 200,
  focusId: 'player',
  labelOf: (id) => (id === 'player' ? 'YOU' : id.slice(5, 8).toUpperCase()),
  centreline: Array.from({ length: 2000 }, (_, i) => ({ x: 0, z: i * 10 - 5000 })),
});
check('clip: the reporting car and the car near it, not the one far away', clip !== null && clip.cars.map((c) => c.id).join() === 'player,peer_near', clip?.cars.map((c) => c.id).join());
const me = clip?.cars[0].samples ?? [];
check('clip: 45 s before the moment and 15 s after, ten a second', me.length >= 600 && me.length <= 602 && me[0][0] === -45000 && me[me.length - 1][0] === 15000, `${me.length} samples`);
check('clip: a sample is [ms, x, z, heading, m/s, brake, throttle]', me[0]?.length === 7 && Math.abs(me[0][4] - 50) < 0.01);
check('clip: the centreline near the cars only, as runs', (clip?.outline?.length ?? 0) >= 1 && clip!.outline!.every((run) => run.every((p) => p[1] > 155 * 50 - 100 && p[1] < 215 * 50 + 100)));
check('clip: well under the size the server takes', JSON.stringify(clip).length < MAX_CLIP_CHARS / 2, `${JSON.stringify(clip).length} chars`);
check('clip: the near distance is a few car lengths of racing', NEAR_M >= 50 && NEAR_M <= 150);
check('race id: an open race is stored as the results keep it', reportRaceId({ id: 'race1495333', lightsStartHostMs: 1794399600000 } as never, true) === 'open-1794399600000-1495333');

// ---- The API --------------------------------------------------------------------------------------------------------
const SCHEMA = ['0001_lap_boards.sql', '0002_race_results.sql', '0011_accounts.sql', '0012_driver_bans.sql', '0013_race_control.sql']
  .map((f) => readFileSync(join(__dirname, '../../cloudflare/migrations', f), 'utf8'))
  .join('\n');

async function main() {
  const db = fakeD1(SCHEMA);
  const clips = fakeR2();
  let now = Date.UTC(2026, 10, 28, 12);
  const deps = { db, clips, now: () => now };
  const KEY = 'r'.repeat(40);
  const body = (over: Record<string, unknown> = {}) => ({
    driverKey: KEY,
    race: { id: 'open-1794399600000-1495333', kind: 'open', trackId: 'spa' },
    reporter: { name: 'Bea', code: 'BEA' },
    accused: { name: 'Al', code: 'AL' },
    reason: 'punt',
    text: 'T1 <b>dive</b>',
    atS: 33.5,
    clip,
    ...over,
  });
  const post = (b: unknown, headers: Record<string, string> = {}) =>
    submitReport(deps, new Request('https://x.test/api/reports', { method: 'POST', body: typeof b === 'string' ? b : JSON.stringify(b), headers }));

  const ok = await post(body());
  const id = (ok.body as { id?: string }).id ?? '';
  check('submit: a report goes in, with an id', ok.status === 200 && /^[0-9a-f]{24}$/.test(id), JSON.stringify(ok.body));
  check('submit: its clip is on R2, the row on D1, the key kept only as a hash', clips.objects.has(`reports/${id}.json`) && !JSON.stringify(await db.prepare('SELECT * FROM reports').all()).includes(KEY));
  const row = await db.prepare('SELECT text, reporter_key FROM reports WHERE id = ?').bind(id).first<{ text: string; reporter_key: string }>();
  check('submit: text is cleaned of markup', row?.text === 'T1  b dive /b' || !(row?.text ?? '').includes('<'), row?.text);
  check('submit: the reporter key hash is the key’s SHA-256', row?.reporter_key === (await sha256Hex(KEY)));
  check('submit: no driver key, no report', (await post(body({ driverKey: undefined }))).status === 400);
  check('submit: an unknown reason is refused', (await post(body({ reason: 'ugly car' }))).status === 400);
  check('submit: a clip with no cars is refused', (await post(body({ clip: { v: 1, hz: 10, cars: [] } }))).status === 400);
  const huge = { v: 1, hz: 10, cars: Array.from({ length: 5 }, (_, k) => ({ id: `c${k}`, label: 'X', samples: Array.from({ length: 1100 }, () => Array(7).fill(123456.789123)) })) };
  check('submit: a clip over the size cap is refused', (await post(body({ clip: huge }))).status === 413);
  check('submit: a body that says it is too long is refused before it is read', (await post(body(), { 'Content-Length': String(10_000_000) })).status === 413);

  for (let i = 1; i < REPORTS_PER_KEY_PER_DAY; i++) await post(body());
  const capped = await post(body());
  check(`submit: one key sends ${REPORTS_PER_KEY_PER_DAY} a day at most`, capped.status === 429, JSON.stringify(capped.body));
  // Everyone together: the day's cap
  const n0 = (await db.prepare('SELECT COUNT(*) AS n FROM reports').first<{ n: number }>())?.n ?? 0;
  for (let i = n0; i < REPORTS_PER_DAY; i++) {
    await db
      .prepare("INSERT INTO reports (id, race_id, race_kind, reporter_name, reporter_key, accused_name, reason, status, created_ms) VALUES (?, 'x', 'room', 'X', ?, 'Y', 'other', 'open', ?)")
      .bind(i.toString(16).padStart(24, '0'), `k${i}`, now)
      .run();
  }
  check('submit: all players together send a capped number a day', (await post(body({ driverKey: 's'.repeat(40) }))).status === 429);

  // A month on: the old reports and their clips go when a new one comes in
  now += 31 * 86_400_000;
  const fresh = await post(body({ driverKey: 't'.repeat(40) }));
  const left = (await db.prepare('SELECT COUNT(*) AS n FROM reports').first<{ n: number }>())?.n ?? 0;
  check('purge: a month on, a new report takes old ones and their clips with it', fresh.status === 200 && left < REPORTS_PER_DAY && !clips.objects.has(`reports/${id}.json`), `${left} left`);

  // ---- The owner's decisions -----------------------------------------------------------------------------------------
  const freshId = (fresh.body as { id: string }).id;
  const list = await adminListReports(db, new URL('https://x.test/api/admin/reports?status=open'));
  check('admin: open reports listed newest first', ((list.body as { reports: { id: string }[] }).reports[0]?.id ?? '') === freshId);
  const one = await adminReport(deps, freshId);
  const rep = (one.body as { report: { clip: { cars: unknown[] } | null; accused: { name: string } } }).report;
  check('admin: a report comes with its clip', rep.clip?.cars.length === 2 && rep.accused.name === 'Al');
  // Al's name is proven in that open race: a rating penalty reaches his key
  const alKey = await sha256Hex('a'.repeat(40));
  await db.prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen) VALUES ('al', ?, 1, 1)").bind(alKey).run();
  await db
    .prepare("INSERT INTO race_cars (race_id, position, name_key, name, code, time_s, penalty_s, laps, best_lap_ms, dnf, grid) VALUES ('open-1794399600000-1495333', 1, 'al', 'Al', 'AL', 300, 0, 5, 60000, 0, 1)")
    .run();
  await db.prepare('INSERT INTO safety_ratings (identity, sr, races, updated_ms) VALUES (?, 64, 5, 1)').bind(`key:${alKey}`).run();
  const acted = await adminResolveReport(deps, freshId, new Request('https://x', { method: 'POST', body: JSON.stringify({ status: 'actioned', srPenalty: 10 }) }));
  const sr = await db.prepare('SELECT sr FROM safety_ratings WHERE identity = ?').bind(`key:${alKey}`).first<{ sr: number }>();
  check('admin: acting with a rating penalty takes it off the proven name’s rating', (acted.body as { applied: boolean }).applied === true && sr?.sr === 54, JSON.stringify(acted.body));
  const twice = await adminResolveReport(deps, freshId, new Request('https://x', { method: 'POST', body: JSON.stringify({ status: 'actioned', srPenalty: 10 }) }));
  const sr2 = await db.prepare('SELECT sr FROM safety_ratings WHERE identity = ?').bind(`key:${alKey}`).first<{ sr: number }>();
  check('admin: acting again doesn’t take it twice', (twice.body as { applied: boolean }).applied === false && sr2?.sr === 54);
  const audit = await db.prepare("SELECT sr_before, sr_after FROM safety_races WHERE race_id = ?").bind(`report-${freshId}`).first<{ sr_before: number; sr_after: number }>();
  check('admin: the change is kept with the rating’s history', audit?.sr_before === 64 && audit.sr_after === 54);
  const room = await post(body({ driverKey: 'u'.repeat(40), race: { id: 'race7', kind: 'room', trackId: 'spa' } }));
  const roomId = (room.body as { id: string }).id;
  const roomAct = await adminResolveReport(deps, roomId, new Request('https://x', { method: 'POST', body: JSON.stringify({ status: 'actioned', srPenalty: 10 }) }));
  check('admin: a room report changes no rating (no proven name there)', (roomAct.body as { applied: boolean }).applied === false);
  check('admin: a bad decision is refused', (await adminResolveReport(deps, roomId, new Request('https://x', { method: 'POST', body: JSON.stringify({ status: 'nuke' }) }))).status === 400);

  if (failures.length) {
    console.log(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll report checks passed');
}

void main();
