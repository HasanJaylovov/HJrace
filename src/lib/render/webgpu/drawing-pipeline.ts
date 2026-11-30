import { StandardDrawingPipeline } from "three/webgpu";

/**
 * The renderer's drawing pipeline (three r187's `Renderer.drawingPipeline`: builds each render's list of draws) with
 * one addition: a render can reuse the list the same scene and camera built earlier in the frame instead of walking
 * the whole scene again.
 *
 * Ultra's OIT pass (three's OITPassNode) renders the scene twice with the same camera: the opaque surfaces, then the
 * see-through ones into its accumulation targets. Each render walked and frustum-tested every object of the scene
 * (~3,900 at RISE) for the second's ~17 draws: ~1.6 ms of the main thread a frame here. The second render now draws
 * from the first's list (`reuseListFor(renderObjectFunction)` names the render, by the object function it sets), and
 * leaves the scene's world matrices as the first render updated them (~600 moving objects walked again otherwise).
 *
 * three upgrade: check `Renderer._renderScene` still calls `drawingPipeline.beginRenderList` / `project` /
 * `finishRenderList` once each on `_renderLists.get(scene, camera, lighting)`, and that a render list keeps its items
 * until the next `begin()`.
 */

interface RendererLike {
  _renderObjectFunction?: unknown;
  _nodes?: { nodeFrame?: { frameId: number } };
}
interface RenderListLike {
  begin(): unknown;
  finish(): unknown;
}

export class LcDrawingPipeline extends StandardDrawingPipeline {
  /** Object functions whose renders reuse the list built earlier in the frame for the same scene and camera */
  private readonly reusers = new WeakSet<object>();
  /** The frame each list was last built in */
  private readonly builtIn = new WeakMap<RenderListLike, number>();
  /** The list being reused by the render in progress (its walk and finish are skipped) */
  private reusing: RenderListLike | null = null;
  /** Renders that reused a list (`?profile`) */
  reused = 0;
  /** Off: every render walks the scene, as three does (`?profile` A/B) */
  enabled = true;

  /** The frame a list was last built in */
  private lastBuilt = -1;

  reuseListFor(renderObjectFunction: object, scene?: { updateMatrixWorld(force?: boolean): void }): void {
    this.reusers.add(renderObjectFunction);
    if (!scene || (scene as { __lcMatrixSkip?: boolean }).__lcMatrixSkip) return;
    (scene as { __lcMatrixSkip?: boolean }).__lcMatrixSkip = true;
    const own = scene.updateMatrixWorld;
    const reusing = () => this.reusingCall();
    scene.updateMatrixWorld = function (this: unknown, force?: boolean): void {
      if (force !== true && reusing()) return;
      own.call(this, force);
    };
  }

  /** The render in progress reuses this frame's list (its scene's matrices are this frame's already) */
  private reusingCall(): boolean {
    const r = (this as unknown as { renderer: RendererLike | null }).renderer;
    if (!this.enabled || !r) return false;
    const fn = r._renderObjectFunction;
    return Boolean(fn && typeof fn === "function" && this.reusers.has(fn) && this.lastBuilt === (r._nodes?.nodeFrame?.frameId ?? -1));
  }

  beginRenderList(renderList: RenderListLike): void {
    const r = (this as unknown as { renderer: RendererLike }).renderer;
    const frameId = r._nodes?.nodeFrame?.frameId ?? -1;
    const fn = r._renderObjectFunction;
    if (this.enabled && fn && typeof fn === "function" && this.reusers.has(fn) && this.builtIn.get(renderList) === frameId) {
      this.reusing = renderList;
      this.reused++;
      return;
    }
    this.reusing = null;
    this.builtIn.set(renderList, frameId);
    this.lastBuilt = frameId;
    super.beginRenderList(renderList as never);
  }

  project(...args: Parameters<StandardDrawingPipeline["project"]>): void {
    if (this.reusing !== null) return;
    super.project(...args);
  }

  finishRenderList(renderList: RenderListLike): void {
    if (this.reusing === renderList) {
      this.reusing = null;
      return;
    }
    super.finishRenderList(renderList as never);
  }
}

/** Puts the pipeline on the renderer (once, after init); the installed one if there is one already */
export function installDrawingPipeline(renderer: unknown): LcDrawingPipeline | null {
  const r = renderer as { drawingPipeline?: unknown };
  if (r.drawingPipeline instanceof LcDrawingPipeline) return r.drawingPipeline;
  if (!(r.drawingPipeline instanceof StandardDrawingPipeline)) return null;
  const pipeline = new LcDrawingPipeline();
  r.drawingPipeline = pipeline;
  return pipeline;
}
