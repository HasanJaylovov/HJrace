/**
 * Headless checks of the system Back on touch screens (src/lib/back-gesture.ts): each open layer pushes one history
 * entry, a Back closes the top layer only, layers closed from inside the game take their entry back off without that
 * pop being taken for a Back, a layer a Back already closed takes nothing off, and a layer opened just as another closed
 * itself (React's development remount) takes over its entry rather than pushing one.
 *
 *   npx tsx scripts/verify/verify-back-gesture.ts
 */
export {};

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(64)} ${detail}`);
  if (!ok) failures.push(name);
};

// A stand-in window: a history whose back() pops at once and fires popstate, as a browser does a moment later
const listeners: (() => void)[] = [];
let depth = 0;
const history = {
  pushState: () => {
    depth++;
  },
  back: () => history.go(-1),
  go: (n: number) => {
    if (n >= 0 || depth === 0) return;
    depth = Math.max(0, depth + n);
    for (const l of listeners) l();
  },
};
/** The moment after a layer closes itself, when its entry is taken off */
const settle = () => new Promise((r) => setTimeout(r, 5));
(globalThis as unknown as { window: unknown }).window = {
  history,
  addEventListener: (type: string, fn: () => void) => {
    if (type === 'popstate') listeners.push(fn);
  },
  matchMedia: () => ({ matches: true }),
};
/** The user's Back: the browser pops an entry and fires popstate */
const systemBack = () => history.back();

async function main() {
  const { openBackLayer, backGestureState } = await import('../../src/lib/back-gesture');
  const closed: string[] = [];
  let closePause: (() => void) | null = null;
  closePause = openBackLayer(() => closed.push('pause'));
  check('opening a layer pushes one entry', depth === 1, String(depth));
  const closeSettings = openBackLayer(() => closed.push('settings'));
  check('a second layer pushes another', depth === 2);

  systemBack();
  check('Back closes the top layer only', closed.join() === 'settings', closed.join());
  closeSettings();
  check('a layer Back closed takes no entry off', depth === 1 && backGestureState().ownPops === 0, `depth ${depth}`);

  closePause();
  await settle();
  check('a layer closed in the game takes its entry off', depth === 0, String(depth));
  check('that pop is not taken for a Back', closed.join() === 'settings' && backGestureState().ownPops === 0, closed.join());
  check('no layers left', backGestureState().layers === 0);

  systemBack();
  check('Back with nothing open closes nothing', closed.join() === 'settings');

  const close = openBackLayer(() => closed.push('panel'));
  systemBack();
  check('a layer reopened is closed by the next Back', closed.join() === 'settings,panel', closed.join());
  close();
  await settle();
  check('and leaves the history as it found it', depth === 0, String(depth));

  // Closed and opened again at once: the entry is kept for the new layer, and a Back then closes it
  const first = openBackLayer(() => closed.push('first'));
  first();
  const again = openBackLayer(() => closed.push('again'));
  await settle();
  check('a layer reopened at once keeps the one entry', depth === 1 && backGestureState().spare === 0, `depth ${depth}`);
  systemBack();
  check('and the next Back closes it', closed.at(-1) === 'again' && depth === 0, closed.join());
  again();
  await settle();
  check('two closes in a row take both entries off in one step', (() => {
    const a = openBackLayer(() => {});
    const b = openBackLayer(() => {});
    b();
    a();
    return depth === 2;
  })() && (await settle(), depth === 0), String(depth));

  if (failures.length) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll back gesture checks passed');
}
void main();
