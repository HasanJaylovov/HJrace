import type * as THREE from "three";

/**
 * Pipeline precompiles on the WebGPU renderer, one at a time. three r187's compileAsync keeps one precompile state per
 * renderer: two of them must not overlap, and a frame drawn while one waits on its pipelines can pick that state up.
 * So every WebGPU precompile goes through `precompile` here, and the session's frame loop skips drawing while
 * `compileBusy` says one runs (the simulation, input and sound go on; the picture holds). A compile that takes longer
 * than `HOLD_MAX_MS` no longer holds the picture (a lost device never finishes one). WebGL never uses this: its
 * compile is synchronous.
 */
const HOLD_MAX_MS = 8000;

interface QueueState {
  tail: Promise<void>;
  /** When the running job started (performance.now()), or null when none runs */
  runningSinceMs: number | null;
}

const queues = new WeakMap<object, QueueState>();
/** `?profile`: each job's time goes to the console (the perf harness reads it) */
const logJobs = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("profile");

function stateOf(renderer: object): QueueState {
  let state = queues.get(renderer);
  if (!state) queues.set(renderer, (state = { tail: Promise.resolve(), runningSinceMs: null }));
  return state;
}

/**
 * The MRT outputs a target is drawn with (WebGPU: Ultra's scene pass adds velocity and normals beside its colour).
 * Pipelines are keyed on them, so a precompile or a warm-up draw into the target binds them too
 */
const targetMrts = new WeakMap<object, unknown>();

/** Registers (or with null, forgets) the MRT outputs `target` is drawn with */
export function setTargetMrt(target: object, mrt: unknown | null): void {
  if (mrt) targetMrts.set(target, mrt);
  else targetMrts.delete(target);
}

/** The MRT outputs `target` is drawn with, or null (colour only) */
export function targetMrt(target: object | null): unknown | null {
  return (target && targetMrts.get(target)) ?? null;
}

/** Runs `job` after every job queued before it on `renderer`; its result (or its failure) comes back to the caller */
export function queueCompile<T>(renderer: object, job: () => Promise<T>, label = "precompile"): Promise<T> {
  const state = stateOf(renderer);
  const run = state.tail.then(async () => {
    const startMs = performance.now();
    state.runningSinceMs = startMs;
    try {
      return await job();
    } finally {
      state.runningSinceMs = null;
      if (logJobs) console.info(`[gpu] ${label}: ${(performance.now() - startMs).toFixed(0)} ms`);
    }
  });
  // The next job waits for this one whether it worked or not
  state.tail = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/** Resolves once every job queued on `renderer` so far has finished (worked or not) */
export function compileIdle(renderer: object): Promise<void> {
  return queues.get(renderer)?.tail ?? Promise.resolve();
}

/** Whether a queued precompile is running on `renderer` now (and has not outlasted the hold) */
export function compileBusy(renderer: object): boolean {
  const since = queues.get(renderer)?.runningSinceMs ?? null;
  return since !== null && performance.now() - since < HOLD_MAX_MS;
}

/**
 * Queues the pipelines `camera` draws `scene` with into `target` (null: the canvas), every shown object whatever the
 * camera's frustum (three's compileAsync culls like a draw does). Pipelines are keyed on the target's formats and
 * sample count, so compile once per kind of target that draws the scene. `prepare`/`restore` run around the call:
 * three takes the render list and the bound target synchronously when the call starts, so whatever they hide or
 * change only has to hold for the call itself.
 */
export function precompile(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Object3D,
  camera: THREE.Camera,
  target: THREE.RenderTarget | null,
  hooks?: { prepare?: () => void; restore?: () => void; skip?: () => boolean },
  label?: string,
  /** The scene `scene` is drawn in, when `scene` is part of it (one car): its lights and environment key the pipelines */
  lightsFrom?: THREE.Scene
): Promise<void> {
  return queueCompile(renderer, async () => {
    // Gone stale while it waited its turn (the car it was for has left): nothing to build, nothing to hold
    if (hooks?.skip?.()) return;
    const culled: THREE.Object3D[] = [];
    const prevTarget = renderer.getRenderTarget();
    let compiled: Promise<unknown>;
    try {
      hooks?.prepare?.();
      scene.traverseVisible((o) => {
        if (!o.frustumCulled) return;
        o.frustumCulled = false;
        culled.push(o);
      });
      renderer.setRenderTarget(target as THREE.WebGLRenderTarget | null);
      const mrt = targetMrt(target);
      // three takes the MRT with the target, synchronously
      if (mrt) (renderer as unknown as { setMRT(m: unknown): void }).setMRT(mrt);
      // three r187's compileAsync keys the pipelines on the canvas's depth and stencil whatever the target: a target
      // without a depth buffer (the marks atlas, the windscreen's copy of the frame) got pipelines its draws never use
      const rd = renderer as unknown as { depth: boolean; stencil: boolean };
      const prevDepth = rd.depth;
      const prevStencil = rd.stencil;
      if (target) {
        rd.depth = target.depthBuffer;
        rd.stencil = target.stencilBuffer;
      }
      try {
        compiled = lightsFrom
          ? (renderer as unknown as { compileAsync(s: THREE.Object3D, c: THREE.Camera, t: THREE.Scene): Promise<unknown> }).compileAsync(scene, camera, lightsFrom)
          : renderer.compileAsync(scene, camera);
      } finally {
        rd.depth = prevDepth;
        rd.stencil = prevStencil;
        if (mrt) (renderer as unknown as { setMRT(m: unknown): void }).setMRT(null);
      }
    } finally {
      renderer.setRenderTarget(prevTarget);
      for (const o of culled) o.frustumCulled = true;
      hooks?.restore?.();
    }
    try {
      await compiled;
    } finally {
      // three r187's compileAsync binds, as it finishes (asynchronously, after the restore above), the target and the
      // MRT outputs that were bound when it started: left so, the next frame draws the post chain's output into its
      // own scene target (WebGPU validation errors on the first frames after an in-place switch to Ultra), and every
      // other target is drawn with outputs it doesn't have
      if (renderer.getRenderTarget() === target) renderer.setRenderTarget(prevTarget);
      const r = renderer as unknown as { getMRT(): unknown; setMRT(m: unknown): void };
      const mrt = targetMrt(target);
      if (mrt && r.getMRT() === mrt) r.setMRT(null);
    }
  }, label);
}
