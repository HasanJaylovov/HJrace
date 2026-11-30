/**
 * A private room's AI drivers (src/lib/sim/room-ai.ts, Discussion #275): what goes over the wire, the lobby's roster,
 * who may send an AI car, and how guests see them.
 *
 *   REALISM_REF=… NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-room-ai.ts
 *
 * The WebRTC channels are stood in for by plain objects joined back to back (a host and a guest in one process).
 */
import { MultiplayerSyncManager, type InterpolatedPeerState, type NetworkVehiclePacket } from '../../src/lib/sim/multiplayer-sync';
import {
  decodeState,
  encodeState,
  MAX_ROOM_AI,
  PROTOCOL_VERSION,
  sanitizeControl,
  sanitizeLobby,
  sanitizeLobbySettings,
  sanitizeStart,
  StateInfoMemory,
  stateInfoJson,
} from '../../src/lib/net/wire';
import { newResultBook, resultDue, resultRows, retireCar, addFinish, type FinishMessage } from '../../src/lib/net/official-result';
import type { StatePacketFields } from '../../src/lib/net/state-codec';
import { carPhysicsVersion } from '../../src/lib/sim/lap-types';
import { ROOM_AI_SKILL_DEFAULT, roomAiRoster } from '../../src/lib/sim/room-ai-roster';
import { AI_SKILL_LEVELS } from '../../src/lib/sim/ai-tuning';

const VERSIONS = { proto: PROTOCOL_VERSION, sim: carPhysicsVersion('lc26') };

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};
const section = (title: string) => console.log(`\n-- ${title}`);

// ---- Fake channels -------------------------------------------------------------------------------------------------
interface FakeChannel {
  label: string;
  readyState: 'open';
  sent: (string | ArrayBuffer)[];
  send(s: string | ArrayBuffer): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  /** The other end: what is sent here arrives there */
  peer?: FakeChannel;
}
const channel = (label: string): FakeChannel => ({
  label,
  readyState: 'open',
  sent: [],
  send(s) {
    this.sent.push(s);
    this.peer?.onmessage?.({ data: s });
  },
  close() {},
  onopen: null,
  onclose: null,
  onmessage: null,
});
interface Entry {
  remoteId: string;
  pc: { close(): void; onconnectionstatechange: null };
  dc: FakeChannel;
  ctl: FakeChannel;
  gamePeerId?: string;
}
interface Internals {
  rtcPeers: Map<string, Entry>;
  peers: Map<string, { renderedState: InterpolatedPeerState }>;
  members: Map<string, { name: string }>;
  qualifyingLaps: Map<string, number>;
  bindControlChannel(entry: Entry, ctl: FakeChannel): void;
  bindDataChannel(remoteId: string, dc: FakeChannel): void;
  becomeGuest(): void;
  fastestRttMs(peerId: string, now: number): number | null;
}
const internals = (m: MultiplayerSyncManager) => m as unknown as Internals;

/** A guest's end of a connection on `m` (its host's view of it, or a guest's one connection), not yet joined to anything */
function attach(m: MultiplayerSyncManager, remoteId: string): Entry {
  const entry: Entry = { remoteId, pc: { close() {}, onconnectionstatechange: null }, dc: channel('f1-telemetry'), ctl: channel('f1-control') };
  const i = internals(m);
  i.rtcPeers.set(remoteId, entry);
  i.bindDataChannel(remoteId, entry.dc);
  i.bindControlChannel(entry, entry.ctl);
  return entry;
}
/** A host and a guest joined back to back: each side's sends arrive at the other's handlers */
function join(host: MultiplayerSyncManager, guest: MultiplayerSyncManager, guestRemoteId = 'room_guest_a'): { atHost: Entry; atGuest: Entry } {
  internals(guest).becomeGuest();
  const atHost = attach(host, guestRemoteId);
  const atGuest = attach(guest, 'room_host');
  atHost.dc.peer = atGuest.dc;
  atGuest.dc.peer = atHost.dc;
  atHost.ctl.peer = atGuest.ctl;
  atGuest.ctl.peer = atHost.ctl;
  // The guest's control channel opens: its hello goes to the host, which answers with the lobby
  atGuest.ctl.onopen?.();
  return { atHost, atGuest };
}
const sendCtl = (entry: Entry, from: string, ctl: unknown, to?: string) =>
  entry.ctl.onmessage?.({ data: JSON.stringify(to ? { ctl, from, to } : { ctl, from }) });
const sendState = (entry: Entry, pkt: Record<string, unknown>) =>
  entry.dc.onmessage?.({ data: encodeState(pkt as unknown as StatePacketFields, stateInfoJson(pkt as unknown as StatePacketFields)) });
/** The car states sent on a channel, decoded in order as a receiver would (the slow fields remembered) */
const sentStates = (ch: FakeChannel) => {
  const memory = new StateInfoMemory();
  return ch.sent.flatMap((d) => {
    if (!(d instanceof ArrayBuffer)) return [];
    const r = decodeState(d, memory);
    if (!r.ok) return [];
    if (r.info) memory.set(r.packet.peerId as string, r.info);
    return [r.packet];
  });
};
const sentControls = (ch: FakeChannel) =>
  ch.sent.flatMap((d) => (typeof d === 'string' ? [sanitizeControl(JSON.parse(d).ctl)].filter((c) => c !== null) : []));

let stamp = 1000;
const carState = (peerId: string, over: Partial<Record<keyof NetworkVehiclePacket, unknown>> = {}) => ({
  peerId,
  driverCode: 'ABC',
  teamColorHex: '#112233',
  timestampMs: (stamp += 16),
  pos: [10, 0.5, -20],
  quat: [0, 0, 0, 1],
  linVel: [0, 0, 50],
  angVel: [0, 0.1, 0],
  steerAngle: 0.05,
  wheelRPMs: [1000, 1000, 1000, 1000],
  throttle: 1,
  brake: 0,
  trackS: 120,
  speedKmh: 180,
  ...over,
});
/** An AI car's packet as room-ai.ts gives publishBots */
const botPacket = (id: string, z: number): Omit<NetworkVehiclePacket, 'timestampMs' | 'seq' | 'sendDelayMs'> => ({
  peerId: id,
  driverCode: 'KIG',
  teamColorHex: '#ff8000',
  name: 'KIG',
  vehicle: 'lc26',
  trackId: 'rwanda_official_short',
  pos: [0, 0.4, z],
  quat: [0, 0, 0, 1],
  linVel: [0, 0, 60],
  angVel: [0, 0, 0],
  steerAngle: 0,
  wheelRPMs: [900, 900, 900, 900],
  throttle: 1,
  brake: 0,
  trackS: z,
  speedKmh: 216,
});

// =====================================================================================================================
section('wire: settings, lobby, start, hello');
{
  const s = (v: Record<string, unknown>, kind?: 'private' | 'public') => sanitizeLobbySettings({ trackId: 'x', laps: 3, ...v }, kind);
  check('aiDrivers clamps to MAX_ROOM_AI', s({ aiDrivers: 5 }).aiDrivers === MAX_ROOM_AI && MAX_ROOM_AI === 2, String(s({ aiDrivers: 5 }).aiDrivers));
  check('aiDrivers rounds down and never goes negative', s({ aiDrivers: 1.7 }).aiDrivers === 1 && s({ aiDrivers: -3 }).aiDrivers === 0);
  check('aiDrivers absent stays absent (older hosts: none)', s({}).aiDrivers === undefined);
  check('aiSkill clamps to 0..100', s({ aiSkill: 150 }).aiSkill === 100 && s({ aiSkill: -4 }).aiSkill === 0 && s({ aiSkill: 70.4 }).aiSkill === 70);
  check('a public room has no AI drivers', s({ aiDrivers: 2, aiSkill: 50 }, 'public').aiDrivers === undefined && s({ aiSkill: 50 }, 'public').aiSkill === undefined);
  check('the room default skill is the top of the AI races\' scale', ROOM_AI_SKILL_DEFAULT === Math.max(...AI_SKILL_LEVELS.map((l) => l.value)) && ROOM_AI_SKILL_DEFAULT === 100);

  const lobby = (ai: unknown, roomKind = 'private') =>
    sanitizeLobby({
      hostId: 'peer_host',
      settings: { trackId: 'x', laps: 3, collisions: 'on', carClass: 'any' },
      players: [{ peerId: 'peer_host', name: 'Kigali', code: 'KIG', color: '#ffffff', ready: true, isHost: true }],
      race: null,
      roomKind,
      ai,
    });
  const three = [
    { id: 'bot_1', name: 'KIG', code: 'KIG', color: '#ff8000' },
    { id: 'bot_2', name: 'MUS', code: 'MUS', color: '#ee1a10' },
    { id: 'bot_3', name: 'NYA', code: 'NYA', color: '#27f4d2' },
  ];
  const l3 = lobby(three);
  check('a lobby lists at most two AI drivers', l3?.ai?.length === 2, JSON.stringify(l3?.ai?.map((a) => a.id)));
  check('an AI code clashing with a player\'s is changed', l3?.ai?.[0].code !== 'KIG' && l3?.players[0].code === 'KIG', l3?.ai?.[0].code);
  const bad = lobby([
    { id: 'peer_abc', name: 'X', code: 'XXX', color: '#000000' },
    { id: 'bot_<1>', name: 'X', code: 'XXX', color: '#000000' },
    { id: 'bot_1', name: 'A', code: 'AAA', color: '#000000' },
    { id: 'bot_1', name: 'B', code: 'BBB', color: '#000000' },
  ]);
  check('only reserved ids, each once', bad?.ai?.length === 1 && bad.ai[0].id === 'bot_1' && bad.ai[0].code === 'AAA', JSON.stringify(bad?.ai));
  check('a public lobby lists none', lobby(three, 'public')?.ai === undefined);
  check('a lobby without AI from an older host has none', lobby(undefined)?.ai === undefined);

  const start = sanitizeStart({
    id: 'r1',
    lightsStartHostMs: 0,
    holdMs: 0,
    laps: 3,
    grid: ['peer_a', 'bot_1', 'bot_2', 'bot_3', 'bot_<x>', 'peer_b'],
  });
  check('a start\'s grid keeps at most two AI ids', JSON.stringify(start?.grid) === JSON.stringify(['peer_a', 'bot_1', 'bot_2', 'peer_b']), JSON.stringify(start?.grid));

  const hello = (over: Record<string, unknown>) => sanitizeControl({ type: 'hello', name: 'A', code: 'AAA', color: '#123456', ...VERSIONS, ...over });
  const h1 = hello({ ai: true });
  const h0 = hello({});
  check('a hello says whether its build knows AI drivers', h1?.type === 'hello' && h1.ai === true && h0?.type === 'hello' && h0.ai === undefined);
}

section('result book: a retired AI car');
{
  const book = newResultBook({ id: 'r1', grid: ['peer_a', 'bot_1', 'bot_2'], laps: 2 });
  const fin = (t: number): FinishMessage => ({ type: 'finish', id: 'r1', timeS: t, penaltyS: 0, laps: 2, bestLapMs: 40000 });
  addFinish(book, 'peer_a', fin(90), 90_000);
  addFinish(book, 'bot_2', fin(91), 91_000);
  check('a car still out holds the close', !resultDue(book, 92_000));
  check('retireCar takes an AI car out once', retireCar(book, 'bot_1') && !retireCar(book, 'bot_1'));
  check('a retired car counts as in: the result closes', resultDue(book, 92_000));
  const rows = resultRows(book, false, (p) => (p === 'bot_1' ? { distM: 700, laps: 1 } : undefined));
  const r1 = rows.find((r) => r.peer === 'bot_1');
  check('it is classified DNF, behind the finishers, with its laps', r1?.dnf === true && r1.position === 3 && r1.laps === 1, JSON.stringify(r1));
  check('a car that finished can\'t be retired', !retireCar(book, 'peer_a'));
}

section('roster');
{
  const players = [{ peerId: 'peer_h', code: 'KIG', name: 'Kigali' }];
  const r = roomAiRoster(2, players, 'lc26', { hostLiveryId: 'grid26_rosso' });
  check('two drivers under bot_1 and bot_2', r.map((a) => a.id).join() === 'bot_1,bot_2');
  check('in the host\'s car', r.every((a) => a.vehicle === 'lc26'));
  check('codes unlike the players\'', r.every((a) => a.code !== 'KIG'), r.map((a) => a.code).join());
  check('liveries of their own, not the host\'s', r[0].liveryId !== r[1].liveryId && r.every((a) => a.liveryId !== 'grid26_rosso'), r.map((a) => a.liveryId).join());
  check('the cap holds', roomAiRoster(2, players, 'lc26', { cap: 1 }).length === 1 && roomAiRoster(0, players, 'lc26').length === 0);
}

section('host lobby: the setting, the cap, older builds');
{
  const host = new MultiplayerSyncManager();
  host.hostLocal();
  host.setIdentity({ name: 'Host', code: 'HST', color: '#ffffff' }, 'lc26', 'rwanda_official_short');
  host.setLobbySettings({ aiDrivers: 2 });
  check('the host lists two AI drivers', host.lobby?.ai?.length === 2, JSON.stringify(host.lobby?.ai?.map((a) => a.id)));
  host.setLobbySettings({ aiDrivers: 0 });
  check('none when set to 0', host.lobby?.ai === undefined);

  const phone = new MultiplayerSyncManager();
  phone.roomAiCap = 1;
  phone.hostLocal();
  phone.setIdentity({ name: 'Phone', code: 'PHO', color: '#ffffff' }, 'lc26', 'rwanda_official_short');
  phone.setLobbySettings({ aiDrivers: 2 });
  check('a phone host is held to one AI car', phone.lobby?.settings.aiDrivers === 1 && phone.lobby?.ai?.length === 1, String(phone.lobby?.settings.aiDrivers));

  // An older build (no `ai` in its hello) can't join a room with AI drivers: told it is another version
  host.setLobbySettings({ aiDrivers: 1 });
  const old = attach(host, 'room_guest_old');
  sendCtl(old, 'peer_old', { type: 'hello', name: 'Old', code: 'OLD', color: '#123456', vehicle: 'lc26', trackId: 'rwanda_official_short', ...VERSIONS });
  const refused = sentControls(old.ctl).some((c) => c.type === 'refuse' && c.reason === 'version');
  check('an older build is refused while the room has AI drivers', refused && !internals(host).members.has('peer_old'));
  host.setLobbySettings({ aiDrivers: 0 });
  const old2 = attach(host, 'room_guest_old2');
  sendCtl(old2, 'peer_old2', { type: 'hello', name: 'Old', code: 'OLD', color: '#123456', vehicle: 'lc26', trackId: 'rwanda_official_short', ...VERSIONS });
  check('an older build joins a room without them', internals(host).members.has('peer_old2'));
  const fresh = attach(host, 'room_guest_new');
  sendCtl(fresh, 'peer_new', { type: 'hello', name: 'New', code: 'NEW', color: '#123456', vehicle: 'lc26', trackId: 'rwanda_official_short', ...VERSIONS, ai: true });
  host.setLobbySettings({ aiDrivers: 1 });
  const old2Refused = sentControls(old2.ctl).some((c) => c.type === 'refuse' && c.reason === 'version');
  check('turning AI on refuses the older build already in, keeps the new one', old2Refused && !internals(host).members.has('peer_old2') && internals(host).members.has('peer_new'));
}

section('spoofing: no guest sends or speaks as an AI driver');
{
  const host = new MultiplayerSyncManager();
  host.hostLocal();
  host.setIdentity({ name: 'Host', code: 'HST', color: '#ffffff' }, 'lc26', 'rwanda_official_short');
  host.setLobbySettings({ aiDrivers: 2 });
  const a = attach(host, 'room_guest_a');
  const b = attach(host, 'room_guest_b');
  sendCtl(b, 'peer_b', { type: 'hello', name: 'B', code: 'BBB', color: '#123456', vehicle: 'lc26', trackId: 'rwanda_official_short', ...VERSIONS, ai: true });
  sendCtl(a, 'bot_1', { type: 'hello', name: 'Fake', code: 'KIG', color: '#123456', vehicle: 'lc26', trackId: 'rwanda_official_short', ...VERSIONS, ai: true });
  check('a hello under an AI id is dropped', !internals(host).members.has('bot_1'));
  b.dc.sent.length = 0;
  sendState(a, carState('bot_1'));
  check('a state under an AI id is dropped, and not relayed', !internals(host).peers.has('bot_1') && b.dc.sent.length === 0);
  // The connection that tried is not bound to the AI id: it may still speak as itself
  sendCtl(a, 'peer_a', { type: 'hello', name: 'A', code: 'AAA', color: '#123456', vehicle: 'lc26', trackId: 'rwanda_official_short', ...VERSIONS, ai: true });
  check('the same connection may still join as itself', internals(host).members.has('peer_a'));
  let finished = false;
  host.onRaceFinish = (peer) => (finished ||= peer === 'bot_1');
  host.startRace();
  sendCtl(b, 'bot_1', { type: 'finish', id: host.lobby?.race?.id ?? '', timeS: 60, penaltyS: 0, laps: 3, bestLapMs: 20000 });
  check('a finish under an AI id is never filed', !finished);
}

section('host and guest: AI cars reach the guest as cars');
{
  let hostNow = 10_000;
  let guestNow = 10_000;
  const host = new MultiplayerSyncManager({ clock: () => hostNow });
  const guest = new MultiplayerSyncManager({ clock: () => guestNow });
  host.hostLocal();
  host.setIdentity({ name: 'Host', code: 'HST', color: '#ffffff' }, 'lc26', 'rwanda_official_short');
  guest.setIdentity({ name: 'Guest', code: 'GST', color: '#00ff00' }, 'lc26', 'rwanda_official_short');
  host.setLobbySettings({ aiDrivers: 2 });
  const { atHost, atGuest } = join(host, guest);
  check('the guest joined', internals(host).members.size === 1, String(internals(host).members.size));
  check('the guest has the host\'s AI roster', guest.lobby?.ai?.length === 2 && [...guest.roomAiIds()].join() === 'bot_1,bot_2');
  // Pings both ways: the guest measures the host's clock and round trip (20 ms)
  guest.setPeerRttMs(host.localPeerId, 20);
  const start = host.startRace();
  check('the grid: players then AI', JSON.stringify(start?.grid) === JSON.stringify([host.localPeerId, guest.localPeerId, 'bot_1', 'bot_2']), JSON.stringify(start?.grid));
  check('the lobby keeps the race\'s AI', host.lobby?.ai?.length === 2 && host.lobby?.race?.id === start?.id);

  // The host publishes its AI cars for a second at 60 Hz; the guest draws them
  let states: InterpolatedPeerState[] = [];
  for (let f = 0; f < 60; f++) {
    hostNow += 1000 / 60;
    host.publishBots(hostNow, [botPacket('bot_1', 100 + f), botPacket('bot_2', 80 + f)]);
    guestNow += 1000 / 60;
    states = guest.update(guestNow, null);
  }
  const b1 = states.find((s) => s.peerId === 'bot_1');
  check('the guest draws both AI cars', states.filter((s) => s.bot).length === 2, states.map((s) => s.peerId).join());
  check('flagged bot, not an AI peer (predicted, solid, timed out like a player)', b1?.bot === true && b1.isAiPeer === false);
  check('predicted to the present (contact-ready)', b1?.contactReady === true, String(b1?.contactReady));
  const b1Sent = sentStates(atHost.dc).filter((p) => p.peerId === 'bot_1');
  check('sent at 60 Hz with a counter of its own', b1Sent.length >= 58 && b1Sent.every((p, i) => p.seq === i), `${b1Sent.length} sent, ${atHost.dc.sent.length} on the channel`);
  const rtt = internals(guest).fastestRttMs('bot_1', guestNow);
  const hostRtt = internals(guest).fastestRttMs(host.localPeerId, guestNow);
  check('timed with the round trip to the host', rtt !== null && rtt === hostRtt, `${rtt} vs host ${hostRtt}`);
  check('not a player in the connection stats', !guest.getPeerStats().some((p) => p.peerId.startsWith('bot_')));
  // A packet under an id the lobby doesn't list is dropped
  host.publishBots((hostNow += 17), [botPacket('bot_7', 10)]);
  check('the host never sends an id its lobby doesn\'t list', !sentStates(atHost.dc).some((p) => p.peerId === 'bot_7'));
  sendState(atGuest, carState('bot_3'));
  guestNow += 17;
  states = guest.update(guestNow, null);
  check('the guest drops an AI id its host doesn\'t list', !states.some((s) => s.peerId === 'bot_3'));
  // The host stops (its tab hidden, or gone): the AI cars go as a player's car would
  guestNow += 6000;
  states = guest.update(guestNow, null);
  check('they time out when the host goes quiet', !states.some((s) => s.bot), states.map((s) => s.peerId).join());
}

section('qualifying: AI times from the host');
{
  const host = new MultiplayerSyncManager();
  host.hostLocal();
  host.setIdentity({ name: 'Host', code: 'HST', color: '#ffffff' }, 'lc26', 'rwanda_official_short');
  host.setLobbySettings({ aiDrivers: 2, qualifyingMinutes: 3 });
  const q = host.startSession();
  const session = q && 'phase' in q ? q : null;
  check('qualifying lists the AI drivers', session?.times?.some((t) => t.peer === 'bot_1') === true, JSON.stringify(session?.times));
  host.reportQualifyingLap(61_000);
  host.setRoomAiQualifying(session?.id ?? '', new Map([['bot_1', 60_000], ['bot_2', 62_000], ['peer_fake', 1000]]));
  const times = host.lobby?.session?.times ?? [];
  check('their times go in, sorted with the players\'', times.map((t) => t.peer).join() === ['bot_1', host.localPeerId, 'bot_2'].join(), JSON.stringify(times));
  check('nothing else is set through it', !internals(host).qualifyingLaps.has('peer_fake'));
  const start = host.startRace();
  check('the grid comes from those times', JSON.stringify(start?.grid) === JSON.stringify(['bot_1', host.localPeerId, 'bot_2']), JSON.stringify(start?.grid));
}

console.log(failures.length === 0 ? '\nAll room AI checks passed.' : `\n${failures.length} FAILED:\n  ${failures.join('\n  ')}`);
process.exit(failures.length === 0 ? 0 : 1);
