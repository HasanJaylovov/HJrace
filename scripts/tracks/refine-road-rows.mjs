/**
 * A built circuit's road meshes cut k times finer along the lap, in the model as it is: the porter lays
 * Track_Surface_Road and Track_Collider_Road as rows of vertices across the road at each track sample, 5 m apart, flat
 * between rows, so a car feels a kink every 5 m through a banked or rising corner. This keeps every row as built and
 * puts k − 1 new ones between each two, each vertex on a Catmull-Rom curve through its column's vertices in the rows
 * around (as the game's road height curves through the samples); each triangle between two rows becomes k. It is
 * `colliderRowsPerSample` (port_ac_track.py) for a circuit whose porter build no longer matches the shipped model
 * (Grobnik: the porter has moved on since), touching nothing but the road. Run/off-road bands are fitted to the road's
 * edge when the game loads (conformTrackSurfaceColliders); kerbs stay as built. A closed lap only.
 *
 *   node scripts/tracks/refine-road-rows.mjs <circuit.glb> <trackId> <k> <out.physics.glb>
 *   node scripts/tracks/swap-track-physics.mjs --keep-others <out.physics.glb> <circuit.glb> [<circuit.ktx2.<build>.glb>]
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const [glb, id, kArg, out] = process.argv.slice(2);
const K = Number(kArg);
if (!glb || !id || !(Number.isInteger(K) && K >= 2) || !out) {
  console.error('usage: node scripts/tracks/refine-road-rows.mjs <circuit.glb> <trackId> <k ≥ 2> <out.physics.glb>');
  process.exit(2);
}
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(glb);
const S = JSON.parse(readFileSync(path.join(ROOT, 'public/tracks', id, 'track_data.json'), 'utf8')).samples;
const n = S.length;
const xz = S.map((s) => [s.p[0], s.p[2]]);
const tan = xz.map((_, i) => {
  const a = xz[(i - 1 + n) % n], b = xz[(i + 1) % n];
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
});

const outDoc = new Document();
const buffer = outDoc.createBuffer();
const scene = outDoc.createScene();

for (const name of ['Track_Surface_Road', 'Track_Collider_Road']) {
  const node = doc.getRoot().listNodes().find((nd) => nd.getName() === name);
  if (!node) throw new Error(`${name} missing`);
  const M = node.getWorldMatrix();
  if (M.some((v, i) => v !== [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1][i])) throw new Error(`${name}: not at the origin`);
  const prims = node.getMesh().listPrimitives();
  if (prims.length !== 1) throw new Error(`${name}: one primitive expected`);
  const P = prims[0].getAttribute('POSITION').getArray();
  const I = prims[0].getIndices().getArray();
  const nv = P.length / 3;
  // Each vertex's row (the sample whose cross-line it lies on) and its offset across
  const row = new Int32Array(nv);
  const lat = new Float64Array(nv);
  for (let v = 0; v < nv; v++) {
    const x = P[v * 3], z = P[v * 3 + 2];
    let bi = -1, ba = Infinity;
    for (let i = 0; i < n; i++) {
      const dx = x - xz[i][0], dz = z - xz[i][1];
      if (dx * dx + dz * dz > 30 * 30) continue;
      const a = Math.abs(dx * tan[i][0] + dz * tan[i][1]);
      if (a < ba) { ba = a; bi = i; }
    }
    if (ba > 0.01) throw new Error(`${name}: vertex ${v} lies ${ba.toFixed(3)} m off any row`);
    row[v] = bi;
    lat[v] = (x - xz[bi][0]) * -tan[bi][1] + (z - xz[bi][1]) * tan[bi][0];
  }
  // Columns: each row's vertices across, ordered by offset (then height, for a step's two vertices)
  const rows = Array.from({ length: n }, () => []);
  for (let v = 0; v < nv; v++) rows[row[v]].push(v);
  const cols = rows[0].length;
  if (rows.some((r) => r.length !== cols)) throw new Error(`${name}: rows of different widths`);
  const col = new Int32Array(nv);
  const at = new Int32Array(n * cols); // shipped vertex at (row, column)
  rows.forEach((r, i) => {
    r.sort((a, b) => Math.round((lat[a] - lat[b]) * 100) || P[a * 3 + 1] - P[b * 3 + 1]);
    r.forEach((v, c) => { col[v] = c; at[i * cols + c] = v; });
  });
  // Every triangle spans two neighbouring rows, and keeps to its columns
  const nt = I.length / 3;
  const N = n * K;
  const pos = new Float32Array(N * cols * 3);
  const cr = (a, b, c, d, t) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < cols; c++) {
      const va = at[((i - 1 + n) % n) * cols + c], vb = at[i * cols + c], vc = at[((i + 1) % n) * cols + c], vd = at[((i + 2) % n) * cols + c];
      for (let m = 0; m < K; m++) {
        const o = ((i * K + m) * cols + c) * 3;
        for (let e = 0; e < 3; e++) {
          pos[o + e] = m === 0 ? P[vb * 3 + e] : cr(P[va * 3 + e], P[vb * 3 + e], P[vc * 3 + e], P[vd * 3 + e], m / K);
        }
      }
    }
  }
  const idx = new Uint32Array(nt * K * 3);
  const strips = new Int32Array(n); // triangles between row i and the next
  for (let t = 0; t < nt; t++) {
    const vs = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
    const rs = vs.map((v) => row[v]);
    // the strip's first row: the one the other is one after (mod n)
    const lo = rs.find((r) => rs.every((q) => q === r || q === (r + 1) % n));
    if (lo === undefined) throw new Error(`${name}: triangle ${t} spans rows ${rs.join(',')}`);
    // a quad's half: two columns, side by side, on both rows
    const cs = new Set(vs.map((v) => col[v]));
    const [c0, c1] = [...cs].sort((a, b) => a - b);
    if (cs.size !== 2 || c1 - c0 !== 1) throw new Error(`${name}: triangle ${t} has columns ${vs.map((v) => col[v]).join(',')}`);
    strips[lo]++;
    for (let m = 0; m < K; m++) {
      vs.forEach((v, j) => {
        const r = rs[j] === lo ? lo * K + m : (lo * K + m + 1) % N;
        idx[(t * K + m) * 3 + j] = r * cols + col[v];
      });
    }
  }
  // The new rows curve through the rows either side, round the lap: a stretch with no road (a point-to-point run's)
  // would bend them through rows that are not its neighbours
  if (strips.some((c) => c === 0)) throw new Error(`${name}: rows with no road to the next (not a closed lap)`);
  // Area-weighted vertex normals, facing up
  const nrm = new Float32Array(pos.length);
  for (let t = 0; t < idx.length / 3; t++) {
    const [a, b, c] = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];
    const e1 = [0, 1, 2].map((e) => pos[b * 3 + e] - pos[a * 3 + e]);
    const e2 = [0, 1, 2].map((e) => pos[c * 3 + e] - pos[a * 3 + e]);
    let f = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    if (f[1] < 0) f = f.map((x) => -x);
    for (const v of [a, b, c]) for (let e = 0; e < 3; e++) nrm[v * 3 + e] += f[e];
  }
  for (let v = 0; v < nrm.length / 3; v++) {
    const l = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]) || 1;
    for (let e = 0; e < 3; e++) nrm[v * 3 + e] /= l;
    if (!(l > 0)) nrm[v * 3 + 1] = 1;
  }
  const prim = outDoc.createPrimitive()
    .setAttribute('POSITION', outDoc.createAccessor().setType('VEC3').setArray(pos).setBuffer(buffer))
    .setAttribute('NORMAL', outDoc.createAccessor().setType('VEC3').setArray(nrm).setBuffer(buffer))
    .setIndices(outDoc.createAccessor().setType('SCALAR').setArray(idx).setBuffer(buffer));
  const outNode = outDoc.createNode(name).setMesh(outDoc.createMesh(name).addPrimitive(prim)).setExtras(node.getExtras());
  scene.addChild(outNode);
  console.log(`${name}: ${n} rows x ${cols} -> ${N} rows; ${nt} -> ${nt * K} triangles`);
}
await new NodeIO().write(out, outDoc);
