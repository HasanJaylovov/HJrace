/**
 * A worker's timers. Chained `setTimeout` in Chrome waits at least 4 ms whatever it is asked, so a loop that wants a
 * wake every 4 ms, or every 2 ms, gets one about every 4.8 (measured in Chrome on an M4 Mac, a page busy 4 ms a frame
 * posting the worker a message each). Where the page shares memory with the worker (`sim-shared.ts`: a cross-origin
 * isolated page, the desktop app) the worker can wait with `Atomics.wait` instead, which keeps to the time asked: the
 * same 4 ms loop wakes every 4.004 ms, 0.035 ms late at the 99th percentile, a 2 ms loop every 2.002 ms (0.01 ms),
 * the page's messages still handled within 0.1 ms, and the worker is awake about 6 % of the time doing it.
 *
 * `Atomics.wait` blocks the worker, its messages included, so the page wakes it on every message it posts
 * (`wakeWorker`), and the pacer waits in parts: after each wait it yields to the worker's own tasks (a message to
 * itself, queued behind any the page sent meanwhile), so the page's messages are always handled before a timer that
 * fell due at the same time, as with `setTimeout`. A timed wait on macOS overshoots by about a quarter, so each waits
 * only part of the time left (`WAIT_SHARE`), and the last fraction of a millisecond is spent yielding.
 *
 * Where waits keep overshooting badly (a system whose timer is coarse), the pacer goes back to `setTimeout` for good.
 * Without shared memory it is `setTimeout` from the start, exactly as before.
 */
import { SHARED_WAKE } from "./sim-shared";

export interface PacedTimer {
  /** Calls `fn` at `atMs` (the `performance.now()` clock), or as soon after as the worker can: replaces a call waiting */
  at(atMs: number, fn: () => void): void;
  /** Calls `fn` in `delayMs` (on `setTimeout`, exactly `setTimeout(fn, delayMs)`): replaces a call waiting */
  after(delayMs: number, fn: () => void): void;
  /** Drops the call waiting, if any */
  cancel(): void;
  /** A call is waiting */
  readonly pending: boolean;
}

export interface Pacer {
  /** A timer of its own: a loop each (a wake every 4 ms, force feedback every 2 ms), all paced together */
  timer(): PacedTimer;
  /** Waits with `Atomics.wait` (false: `setTimeout`, no shared memory or the waits overshot) */
  readonly precise: boolean;
  /** Drops every timer's call and lets the thread go */
  dispose(): void;
}

/**
 * Each wait takes this share of the time left: a timed wait on macOS overshoots by about a quarter and some, so a wait
 * of 0.8 of it still lands late more often than not; 0.6 lands short, and the next wait (or the yields) take the rest
 */
const WAIT_SHARE = 0.6;
/** With less than this left (ms) the pacer no longer waits, only yields, until the time comes */
const YIELD_ONLY_MS = 0.3;
/** A timed wait this far past its time (ms) is a bad one; this many more bad than good ones in a row and `setTimeout` takes over */
const BAD_WAIT_MS = 2;
const BAD_WAITS_TO_GIVE_UP = 8;

/** One timer's call */
interface Slot {
  atMs: number | null;
  fn: (() => void) | null;
  handle: ReturnType<typeof setTimeout> | null;
}

/**
 * `onGiveUp`: told when the waits overshot and `setTimeout` took over. For the checks: the wait, the clock, and the
 * way the pacer lets the worker's waiting tasks run before its next pass (defaults: `Atomics.wait`, `performance.now`,
 * and a message to itself, or `setImmediate` where there is one: Node, which runs a port's messages in batches, so a
 * port posting to itself would keep the page's waiting)
 */
export interface PacerHooks {
  onGiveUp?: () => void;
  wait?: (words: Int32Array, index: number, value: number, timeoutMs: number) => string;
  now?: () => number;
  yieldTo?: (pass: () => void) => void;
}

/** Node (the checks), not a browser: a bundler's stand-in for Node's timers is no reason to take them */
const inNode = () => typeof (globalThis as { process?: { versions?: { node?: unknown } } }).process?.versions?.node === "string";

/** A pacer on the memory the page shares (`words`), or on `setTimeout` where there is none */
export function createPacer(words: Int32Array | null, hooks: PacerHooks = {}): Pacer {
  const now = hooks.now ?? (() => performance.now());
  const wait = hooks.wait ?? ((w: Int32Array, i: number, v: number, t: number) => Atomics.wait(w, i, v, t));
  const slots = new Set<Slot>();
  const yieldTo = hooks.yieldTo ?? (inNode() ? (pass: () => void) => void setImmediate(pass) : undefined);
  let precise = words !== null && typeof Atomics.wait === "function" && (yieldTo !== undefined || typeof MessageChannel === "function");
  let bad = 0;
  /** The wake word as last seen: a wait for a value the page has since changed returns at once, so no message is missed */
  let seen = words ? Atomics.load(words, SHARED_WAKE) : 0;
  let looping = false;
  const channel = precise && !yieldTo ? new MessageChannel() : null;
  const nextPass = yieldTo ? () => yieldTo(loop) : () => channel!.port2.postMessage(0);

  const viaTimeout = (slot: Slot, delayMs = slot.atMs === null ? 0 : Math.max(0, slot.atMs - now())) => {
    if (slot.atMs === null) return;
    slot.handle = setTimeout(() => {
      slot.handle = null;
      const fn = slot.fn;
      slot.atMs = null;
      slot.fn = null;
      fn?.();
    }, delayMs);
  };
  const giveUp = () => {
    precise = false;
    looping = false;
    channel?.port1.close();
    for (const slot of slots) viaTimeout(slot);
    hooks.onGiveUp?.();
  };
  /**
   * One pass, run as one of the worker's tasks (after any the page's messages queued before it): the calls that are
   * due, then a wait toward the next, then the next pass. `looping` holds through the pass, so a call that sets a timer
   * starts no second pass
   */
  const loop = () => {
    const start = now();
    for (const slot of slots) {
      if (slot.atMs === null || slot.atMs > start) continue;
      const fn = slot.fn!;
      slot.atMs = null;
      slot.fn = null;
      try {
        fn();
      } catch (error) {
        // Reported as a timer's would be, and the other timers go on
        setTimeout(() => {
          throw error;
        });
      }
    }
    let next = Infinity;
    for (const slot of slots) if (slot.atMs !== null) next = Math.min(next, slot.atMs);
    if (next === Infinity) {
      looping = false;
      return;
    }
    const left = next - now();
    if (left > YIELD_ONLY_MS) {
      const timeoutMs = left * WAIT_SHARE;
      const before = now();
      const result = wait(words!, SHARED_WAKE, seen, timeoutMs);
      // At once, before yielding: a message posted after this load wakes the next wait
      seen = Atomics.load(words!, SHARED_WAKE);
      if (result === "timed-out") {
        bad = now() - before - timeoutMs > BAD_WAIT_MS ? bad + 1 : Math.max(0, bad - 1);
        if (bad >= BAD_WAITS_TO_GIVE_UP) return giveUp();
      }
    }
    nextPass();
  };
  if (channel) channel.port1.onmessage = loop;

  return {
    timer(): PacedTimer {
      const slot: Slot = { atMs: null, fn: null, handle: null };
      slots.add(slot);
      const set = (atMs: number, fn: () => void, delayMs?: number) => {
        if (slot.handle !== null) clearTimeout(slot.handle);
        slot.handle = null;
        slot.atMs = atMs;
        slot.fn = fn;
        if (!precise) viaTimeout(slot, delayMs);
        else if (!looping) {
          looping = true;
          nextPass();
        }
      };
      return {
        at: (atMs, fn) => set(atMs, fn),
        after: (delayMs, fn) => set(now() + delayMs, fn, delayMs),
        cancel() {
          if (slot.handle !== null) clearTimeout(slot.handle);
          slot.handle = null;
          slot.atMs = null;
          slot.fn = null;
        },
        get pending() {
          return slot.atMs !== null;
        },
      };
    },
    get precise() {
      return precise;
    },
    dispose() {
      for (const slot of slots) {
        if (slot.handle !== null) clearTimeout(slot.handle);
        slot.handle = null;
        slot.atMs = null;
        slot.fn = null;
      }
      precise = false;
      looping = false;
      channel?.port1.close();
    },
  };
}
