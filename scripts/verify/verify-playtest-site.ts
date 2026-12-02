/**
 * The 2 Dec 2026 playtest's site and visuals fixes:
 * - #20: the home page and the game keep the browser's translation offer off (the game is in the player's language
 *   already), and the English-only pages leave it on; `<html lang/dir>` follow the shown language (src/i18n/runtime.ts).
 *   npx tsx scripts/verify/verify-playtest-site.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

const failures: string[] = [];
function check(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve()
    .then(fn)
    .then(
      () => console.log(`PASS  ${name}`),
      (e) => {
        console.log(`FAIL  ${name}: ${(e as Error).message}`);
        failures.push(name);
      },
    );
}

async function main() {
  await check('#20: the home page and the game carry the notranslate meta, the game also translate="no"', () => {
    assert.match(read('src/components/NoBrowserTranslate.tsx'), /<meta name="google" content="notranslate" \/>/);
    assert.match(read('src/app/page.tsx'), /<NoBrowserTranslate \/>/);
    const play = read('src/app/play/page.tsx');
    assert.match(play, /<NoBrowserTranslate \/>/);
    assert.match(play, /<main translate="no"/);
  });
  await check('#20: English-only pages and the root layout leave the browser translation offer on', () => {
    for (const page of ['src/app/layout.tsx', 'src/app/cars/page.tsx', 'src/app/circuits/page.tsx', 'src/app/press/page.tsx']) {
      assert.doesNotMatch(read(page), /NoBrowserTranslate|notranslate/, page);
    }
  });
  await check('#20: the shown language sets <html lang> and dir', () => {
    const runtime = read('src/i18n/runtime.ts');
    assert.match(runtime, /document\.documentElement\.lang = next\.locale/);
    assert.match(runtime, /document\.documentElement\.dir = next\.dir/);
  });

  if (failures.length) {
    console.log(`\n${failures.length} failed`);
    process.exit(1);
  }
  console.log('\nAll passed');
}

void main();
