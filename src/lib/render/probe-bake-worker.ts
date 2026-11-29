/**
 * The covered-places probe grid's bake (probe-grid.ts) off the main thread: a second or several of ray tests on a
 * street circuit, which idle slices alone don't get through while the frame loop keeps the main thread busy.
 */
import { runProbeBake, type ProbeBakeJob, type ProbeBakeResult } from "./probe-grid";

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<ProbeBakeJob>) => void) | null;
  postMessage(message: ProbeBakeResult | { error: string }, transfer?: Transferable[]): void;
};

workerScope.onmessage = (ev: MessageEvent<ProbeBakeJob>) => {
  try {
    const run = runProbeBake(ev.data);
    let r = run.next();
    while (!r.done) r = run.next();
    const out = r.value;
    workerScope.postMessage(out, [out.a.buffer, out.b.buffer, out.aHalf.buffer, out.bHalf.buffer]);
  } catch (e) {
    workerScope.postMessage({ error: String((e as Error)?.stack ?? e) });
  }
};
