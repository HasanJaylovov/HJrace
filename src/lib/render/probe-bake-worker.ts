/**
 * The covered-places probe grid's bake (probe-grid.ts) off the main thread: a second or several of ray tests on a
 * street circuit, which idle slices alone don't get through while the frame loop keeps the main thread busy. With
 * `keep` (the session's clock runs), the worker stays with the circuit's index and the bake's ray hits, and bakes the
 * sun's bounce again whenever the sun has moved (one shadow ray per sunlit hit).
 */
import { bounceFor, runProbeBake, type BounceBaker, type ProbeWorkerReply, type ProbeWorkerRequest } from "./probe-grid";

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<ProbeWorkerRequest>) => void) | null;
  postMessage(message: ProbeWorkerReply, transfer?: Transferable[]): void;
};

let baker: BounceBaker | null = null;

workerScope.onmessage = (ev: MessageEvent<ProbeWorkerRequest>) => {
  const msg = ev.data;
  try {
    if (msg.kind === "bounce") {
      if (!baker) throw new Error("no bake kept for a bounce re-bake");
      const t0 = performance.now();
      const bounce = bounceFor(baker, msg.sun);
      workerScope.postMessage({ kind: "bounce", bounce, sun: msg.sun, ms: performance.now() - t0 }, [bounce.buffer]);
      return;
    }
    const keep: { baker?: BounceBaker } = {};
    const run = runProbeBake(msg.job, msg.keep ? keep : undefined);
    let r = run.next();
    while (!r.done) r = run.next();
    baker = keep.baker ?? null;
    const out = r.value;
    workerScope.postMessage({ kind: "bake", ...out }, [out.a.buffer, out.b.buffer, out.aHalf.buffer, out.bHalf.buffer]);
  } catch (e) {
    workerScope.postMessage({ kind: "error", error: String((e as Error)?.stack ?? e) });
  }
};
