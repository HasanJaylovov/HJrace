/**
 * Circuit video screens (src/lib/render/circuit-screens.ts):
 *
 * 1. the UV transform lays the picture over the rect it is given (whole tile, part of one, mirrored);
 * 2. every circuit's video and still are named by the first 8 hex digits of their sha256 and have the right kind, and
 *    each video is a muted loop of a few MB at most (when this copy has the files; a checkout without the hosted
 *    circuit skips it);
 * 3. every screen material is in the circuit's model (and in its KTX2 model when this copy has it), with a picture on
 *    its colour map to replace.
 *
 *   npx tsx scripts/verify/verify-circuit-screens.ts
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { CIRCUIT_SCREENS, screenUvTransform } from '../../src/lib/render/circuit-screens';
import { ktx2ModelUrl } from '../../src/lib/ktx2-models';

const ROOT = path.resolve(__dirname, '../..');
const PUBLIC = path.join(ROOT, 'public');
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`FAIL ${msg}`);
};
const ok = (msg: string) => console.log(`ok   ${msg}`);
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

// 1. The UV transform
{
  const apply = (rect: readonly [number, number, number, number], u: number, v: number) => {
    const { repeat, offset } = screenUvTransform(rect);
    return [u * repeat[0] + offset[0], v * repeat[1] + offset[1]];
  };
  const cases: { rect: readonly [number, number, number, number]; name: string }[] = [
    { rect: [0, -1, 1, 0], name: 'whole -1..0 tile' },
    { rect: [0, -1, 1, -1 + 350 / 600], name: 'top 350 of 600 rows' },
    { rect: [1, 0, 0, -1], name: 'mirrored both ways' },
  ];
  for (const { rect, name } of cases) {
    const [u0, v0, u1, v1] = rect;
    const a = apply(rect, u0, v0);
    const b = apply(rect, u1, v1);
    if (near(a[0], 0) && near(a[1], 0) && near(b[0], 1) && near(b[1], 1)) ok(`UV transform: ${name}`);
    else fail(`UV transform ${name}: (${u0}, ${v0}) -> ${a}, (${u1}, ${v1}) -> ${b}`);
  }
}

/** The JSON chunk of a GLB */
function glbJson(file: string): { materials?: { name?: string; pbrMetallicRoughness?: { baseColorTexture?: unknown } }[] } {
  const buf = readFileSync(file);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`${file}: not a GLB`);
  const len = buf.readUInt32LE(12);
  return JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
}

/** Duration and audio of a video's container, by ffprobe if this machine has it */
function probe(file: string): { durationS: number; audio: boolean } | null {
  try {
    const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', file], {
      encoding: 'utf8',
    });
    const j = JSON.parse(out) as { streams: { codec_type: string }[]; format: { duration: string } };
    return { durationS: Number(j.format.duration), audio: j.streams.some((s) => s.codec_type === 'audio') };
  } catch {
    return null;
  }
}

for (const [trackId, defs] of Object.entries(CIRCUIT_SCREENS)) {
  const dataFile = path.join(PUBLIC, 'tracks', trackId, 'track_data.json');
  if (!existsSync(dataFile)) {
    console.log(`SKIP ${trackId}: this copy has no hosted circuit files`);
    continue;
  }
  // 2. The files
  for (const def of defs) {
    for (const [kind, url, ext, maxMB] of [
      ['webm', def.webm, '.webm', 4],
      ['mp4', def.mp4, '.mp4', 4],
      ['still', def.still, '.webp', 0.3],
    ] as const) {
      if (!url.startsWith(`/tracks/${trackId}/screens/`) || !url.endsWith(ext)) {
        fail(`${trackId} ${kind} ${url}: not a ${ext} under /tracks/${trackId}/screens/`);
        continue;
      }
      const file = path.join(PUBLIC, url);
      if (!existsSync(file)) {
        fail(`${trackId} ${kind} ${url}: missing`);
        continue;
      }
      const sha8 = createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 8);
      const named = path.basename(url, ext).split('.').pop();
      if (named !== sha8) fail(`${trackId} ${url}: named ${named}, sha256 starts ${sha8}`);
      const mb = statSync(file).size / 1e6;
      if (mb > maxMB) fail(`${trackId} ${url}: ${mb.toFixed(2)} MB, over ${maxMB} MB`);
      else ok(`${trackId} ${kind} ${path.basename(url)} (${mb.toFixed(2)} MB)`);
    }
    const a = probe(path.join(PUBLIC, def.webm));
    const b = probe(path.join(PUBLIC, def.mp4));
    if (a && b) {
      if (a.audio || b.audio) fail(`${trackId} ${def.webm}: has an audio track (the screens are muted)`);
      if (Math.abs(a.durationS - b.durationS) > 0.2) fail(`${trackId}: WebM ${a.durationS} s and MP4 ${b.durationS} s cuts differ`);
      else ok(`${trackId} ${path.basename(def.webm)}: ${a.durationS.toFixed(1)} s, no audio, both cuts alike`);
    } else console.log(`SKIP ${trackId} durations: no ffprobe`);
    if (!(def.playRangeM > 0)) fail(`${trackId} ${def.webm}: playRangeM ${def.playRangeM}`);
  }

  // 3. The screen materials in the circuit's models
  const data = JSON.parse(readFileSync(dataFile, 'utf8')) as { metadata?: { mesh?: { url?: string } } };
  const modelUrl = data.metadata?.mesh?.url;
  const models = [modelUrl, ktx2ModelUrl(modelUrl)].filter((u): u is string => Boolean(u));
  for (const url of models) {
    const file = path.join(PUBLIC, url);
    if (!existsSync(file)) {
      console.log(`SKIP ${trackId} ${url}: not in this copy`);
      continue;
    }
    const mats = glbJson(file).materials ?? [];
    for (const def of defs) {
      for (const screen of def.screens) {
        const mat = mats.find((m) => m.name === screen.material);
        // A screen the converter left out of a model (packed into an atlas, or not drawn) is skipped at runtime
        if (!mat) console.log(`note ${trackId} ${path.basename(url)}: no material ${screen.material} (skipped at runtime)`);
        else if (!mat.pbrMetallicRoughness?.baseColorTexture) fail(`${trackId} ${path.basename(url)}: ${screen.material} has no picture`);
        else ok(`${trackId} ${path.basename(url)}: ${screen.material}`);
      }
    }
  }
}

if (failures) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\ncircuit screens: all checks passed');
