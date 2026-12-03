/**
 * The simulation worker as a transport for `sim-host.ts`: starts `sim-worker.ts` and passes messages to and from it,
 * and shares memory with it where the page is cross-origin isolated (`sim-shared.ts`: the desktop app).
 */
import { commandTransfer, type SimCommand, type SimEvent } from "./sim-protocol";
import type { SimTransport } from "./sim-host";
import { createSharedWords, wakeWorker } from "./sim-shared";

export interface WorkerTransport extends SimTransport {
  /** Time for a message to reach the worker and its answer to come back (ms); rejects when the worker fails to start */
  ping(): Promise<number>;
}

export function startSimWorker(): WorkerTransport {
  // The bundler finds the worker's code by this exact `new Worker(new URL(...))` form and emits it as its own chunk
  const worker = new Worker(new URL("./sim-worker.ts", import.meta.url), { type: "module", name: "librecorsa-sim" });
  const listeners = new Set<(event: SimEvent) => void>();
  let failed: string | null = null;
  const waiting = new Map<number, { sentMs: number; done: (ms: number) => void; fail: (reason: unknown) => void }>();
  let nextId = 1;
  const deliver = (event: SimEvent) => {
    for (const listener of listeners) listener(event);
  };
  worker.onmessage = (e: MessageEvent<SimEvent>) => {
    const event = e.data;
    if (event.type === "pong") {
      const w = waiting.get(event.id);
      waiting.delete(event.id);
      w?.done(performance.now() - w.sentMs);
    }
    if (event.type === "error") console.warn("[sim] worker:", event.message);
    deliver(event);
  };
  /** The worker is given up on: the game carries on with the page's own car */
  const fail = (message: string) => {
    if (failed !== null) return;
    failed = message;
    console.warn("[sim] worker:", message);
    for (const w of waiting.values()) w.fail(message);
    waiting.clear();
    deliver({ type: "error", message });
  };
  worker.onerror = (e) => fail(e.message || "The simulation worker failed");
  // Before any other message, so the worker has it from its first frame
  let shared = createSharedWords();
  if (shared) {
    try {
      worker.postMessage({ type: "shared", words: shared } satisfies SimCommand);
    } catch (error) {
      // Isolated, and still the memory could not be shared: messages alone, as on the website
      console.warn("[sim] no shared memory with the worker:", error);
      shared = null;
    }
  }
  if (shared) console.info("[sim] the worker shares memory with the page");
  return {
    shared,
    post: (command: SimCommand) => {
      if (failed !== null) return;
      try {
        // Handed-back pose arrays move to the worker instead of being copied
        const transfer = commandTransfer(command);
        if (transfer) worker.postMessage(command, transfer);
        else worker.postMessage(command);
        // (a worker waiting for its timer wakes for it: worker-pacer.ts)
        if (shared) wakeWorker(shared);
      } catch (error) {
        // Something in the command cannot cross to a worker
        fail(error instanceof Error ? error.message : String(error));
      }
    },
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ping: () =>
      new Promise<number>((done, fail) => {
        if (failed !== null) return fail(failed);
        const id = nextId++;
        waiting.set(id, { sentMs: performance.now(), done, fail });
        worker.postMessage({ type: "ping", id } satisfies SimCommand);
        if (shared) wakeWorker(shared);
      }),
    dispose: () => {
      worker.terminate();
      listeners.clear();
      waiting.clear();
    },
  };
}
