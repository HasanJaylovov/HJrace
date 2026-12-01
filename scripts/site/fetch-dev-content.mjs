/**
 * Fetches RISE Motordrome and the LC26 Prototype from librecorsa.org into public/ (gitignored there), for the scripts
 * that read them from disk: the verify suites and headless races start on RISE's short lap (src/lib/track-data.ts),
 * and some suites check the LC26's model and sounds. `npm run dev` doesn't need it: the dev server fetches the files it
 * is missing itself (next.config.ts). Only these two, the ones `npm run dev` lists: the other hosted cars and circuits
 * stay on librecorsa.org.
 *
 *   npm run fetch-dev-content                fetches the files public/ doesn't have yet
 *   npm run fetch-dev-content -- --force     fetches them all again (after they changed on the site)
 *   npm run fetch-dev-content -- --write-list   rewrites dev-content.json from the folders in public/ (after a file
 *                                               was added to or removed from them on R2)
 *
 * The files are the ones in dev-content.json, beside this script, from the site named there.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const PUBLIC = path.join(ROOT, "public");
const LIST = path.join(HERE, "dev-content.json");
/** Downloads at once */
const PARALLEL = 6;
const TRIES = 3;

const args = new Set(process.argv.slice(2));
const list = JSON.parse(readFileSync(LIST, "utf8"));

if (args.has("--write-list")) {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.name.startsWith(".") ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]
    );
  const files = list.folders.flatMap((folder) => {
    const dir = path.join(PUBLIC, folder);
    if (!existsSync(dir)) throw new Error(`public/${folder} isn't here: the list is written from the files in public/`);
    // The phone model of a circuit is hosted on its own (src/lib/ktx2-models.ts) and no script reads it
    return walk(dir).filter((f) => !/\.ktx2\.[^/]*\.glb$/.test(f));
  });
  list.files = files.map((f) => path.relative(PUBLIC, f).split(path.sep).join("/")).sort();
  writeFileSync(LIST, `${JSON.stringify(list, null, 2)}\n`);
  console.log(`dev-content.json: ${list.files.length} files in ${list.folders.join(", ")}`);
  process.exit(0);
}

const origin = String(list.origin).replace(/\/+$/, "");
const wanted = list.files.filter((rel) => args.has("--force") || !existsSync(path.join(PUBLIC, rel)));
if (!wanted.length) {
  console.log(`All ${list.files.length} files of ${list.folders.join(", ")} are in public/ already (--force fetches them again)`);
  process.exit(0);
}
console.log(`Fetching ${wanted.length} of ${list.files.length} files from ${origin} into public/`);

/** One file, written beside its place first so a cut-off download never stands in for it */
async function fetchOne(rel) {
  const dest = path.join(PUBLIC, rel);
  const part = `${dest}.part`;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${origin}/${rel.split("/").map(encodeURIComponent).join("/")}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = Buffer.from(await res.arrayBuffer());
      // A static host answers a missing file with a page: a circuit's file is never HTML
      if ((res.headers.get("content-type") ?? "").startsWith("text/html")) throw new Error("got a page, not the file");
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(part, body);
      renameSync(part, dest);
      return body.length;
    } catch (err) {
      rmSync(part, { force: true });
      if (attempt >= TRIES) throw new Error(`${rel}: ${err instanceof Error ? err.message : err}`);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

let next = 0;
let bytes = 0;
const failed = [];
await Promise.all(
  Array.from({ length: Math.min(PARALLEL, wanted.length) }, async () => {
    while (next < wanted.length) {
      const rel = wanted[next++];
      try {
        const size = await fetchOne(rel);
        bytes += size;
      } catch (err) {
        failed.push(err instanceof Error ? err.message : String(err));
      }
    }
  })
);
const got = wanted.length - failed.length;
console.log(`${got} file(s), ${(bytes / 1048576).toFixed(1)} MB`);
if (failed.length) {
  console.error(`${failed.length} file(s) failed:\n  ${failed.join("\n  ")}`);
  process.exit(1);
}
