import * as THREE from "three";

/**
 * WebGL shader compiles ahead of the draws, in frame-sized pieces where the browser has no
 * KHR_parallel_shader_compile (Firefox).
 *
 * Without that extension three's compileAsync is a plain compile: every new program of the scene is compiled and
 * linked in one go, and the first status read (the draw, or the uniforms' lookup) waits for all of them. Firefox on
 * Windows compiles each through ANGLE's D3D path: ~150 programs at a night start froze the page for 10-20 s in one
 * task, so a cover put up just before never even painted. Here the scene's materials go one at a time, each linked
 * on the spot (its uniforms read), and a piece stops once it has used a frame's budget: one program's link is the
 * most a piece goes over by. The browser paints between pieces.
 *
 * Programs depend on the lights, the fog, the environment and the bound render target, so each piece compiles with
 * the scene's lights (gathered once, handed to three's compile through a stand-in scene that inherits everything else
 * from the real one) and with `target` bound, as the draws will have it. With parallel compile the same view is
 * compiled in one go and waited for, as compileAsync does; either way a view that leaves a subtree out (the
 * reflection probe films without the player's car, and so without its headlights) gets its own programs.
 *
 * The shadow maps' programs are another set: three draws each caster into a shadow map with a depth material it
 * makes from the caster's (its side flipped, its map and cut-off taken over), and only once the caster is in the
 * shadow camera's view. A tree first in the sun's cascade half a lap in compiled there (compileShadowCasters).
 */

/** Whether the renderer links shader programs off the main thread (the plain compileAsync is fine then) */
export function hasParallelCompile(renderer: THREE.WebGLRenderer): boolean {
  return renderer.extensions.has("KHR_parallel_shader_compile");
}

export interface SlicedCompileOptions {
  /** Bound for each piece, as the draws bind it (the composer's scene target) */
  target: THREE.WebGLRenderTarget | null;
  /** The time one piece may take (ms); a piece always takes at least one material */
  budgetMs?: number;
  /** Stops it where it is (the session went, the context was lost) */
  stop?: () => boolean;
  /** After each piece: materials done and the total */
  progress?: (done: number, total: number) => void;
  /** A subtree this view never draws (the probe hides the player's car): its materials and lights are left out */
  leaveOut?: THREE.Object3D | null;
  /** Only this subtree's materials (a car come in), lit by the whole scene */
  only?: THREE.Object3D | null;
}

type Drawable = THREE.Mesh | THREE.Points | THREE.Line | THREE.Sprite;

/** What in an object, besides its material, picks another program (three's program parameters) */
function objectKey(obj: Drawable): string {
  const g = obj.geometry as THREE.BufferGeometry | undefined;
  const attrs = g ? Object.keys(g.attributes).sort().join(",") : "";
  const morphs = g ? Object.keys(g.morphAttributes).join(",") : "";
  const inst = (obj as THREE.InstancedMesh).isInstancedMesh ? ((obj as THREE.InstancedMesh).instanceColor ? "ic" : "i") : "";
  return `${obj.type}|${attrs}|${morphs}|${inst}`;
}

/**
 * Runs `draw` (a frame through the post chain, say) with every `renderer.render` in it turned into a compile: the
 * programs of everything it would draw, each pass's full-screen materials included, are made and their links started,
 * and nothing is drawn. A render call whose materials all have a current program compiles nothing. With parallel compile the links then run off the main thread; drawn instead, each first use
 * waits for its link inside that one frame. The calls keep their render targets bound, as the draw would have them
 */
let drawnCompiles = 0;

/** Whether a draw is being turned into a compile right now (compileDrawn): the depth pre-pass stays out of it */
export function compilingDrawn(): boolean {
  return drawnCompiles > 0;
}

export function compileDrawn(renderer: THREE.WebGLRenderer, draw: () => void): void {
  const own = Object.prototype.hasOwnProperty.call(renderer, "render");
  const render = renderer.render;
  renderer.render = (scene: THREE.Object3D, camera: THREE.Camera) => {
    // The hooks a draw runs first: some set a material's defines there (the physical sky's and its clouds' take the
    // camera's settings and the target's outputs), which pick its program
    // A compile only where a material drawn has no program yet or changed since its last (three's compile works out
    // every material's program key, a few hundred ms for the whole circuit on a slow CPU): a draw whose materials all
    // have theirs (the scene's, built by the loading's compile) costs a walk over it
    let fresh = false;
    scene.traverseVisible((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh && !(o as THREE.Points).isPoints && !(o as THREE.Line).isLine && !(o as THREE.Sprite).isSprite) return;
      const sceneArg = scene as THREE.Scene;
      mesh.onBeforeRender(renderer, sceneArg, camera, mesh.geometry, mesh.material as THREE.Material, null as unknown as THREE.Group);
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!m) continue;
        m.onBeforeRender(renderer, sceneArg, camera, mesh.geometry, mesh, null as unknown as THREE.Group);
        if (!fresh) {
          const props = renderer.properties.get(m) as { currentProgram?: unknown; __version?: number };
          fresh = !props.currentProgram || props.__version !== m.version;
        }
      }
    });
    if (fresh) renderer.compile(scene, camera);
  };
  drawnCompiles++;
  try {
    draw();
  } finally {
    drawnCompiles--;
    if (own) renderer.render = render;
    else delete (renderer as { render?: unknown }).render;
  }
}

/**
 * WebGL with parallel compile: runs `compile` (which makes programs without drawing: compileDrawn, three's compile)
 * and waits, a frame at a time, until the programs it made report their links done (at most `maxMs`: a lost context's
 * never do), so the draw after finds them linked rather than waiting on them in its own task
 */
export async function linkedAhead(
  renderer: THREE.WebGLRenderer,
  compile: () => void | Promise<unknown>,
  stop: () => boolean,
  maxMs = 30_000
): Promise<void> {
  type Program = { isReady?: () => boolean };
  const programs = () => (renderer.info as unknown as { programs?: readonly Program[] | null }).programs ?? [];
  const before = new Set(programs());
  await compile();
  const made = programs().filter((p) => !before.has(p));
  const until = performance.now() + maxMs;
  while (!stop() && made.some((p) => p.isReady && !p.isReady()) && performance.now() < until) await afterPaint();
}

/**
 * WebGL: the first use of linked programs (three's getUniforms: the link's diagnostics and the uniforms' and
 * attributes' lookup, ~10-20 ms a big program on ANGLE Metal), done ahead a frame-sized piece at a time, so the frame
 * that first draws them doesn't do it for all of them at once. Only programs whose link is done (one still linking
 * would be waited for here) and still in use (`live`: one let go meanwhile is deleted); those left are left to their
 * first draw
 */
export async function firstUsesAhead(
  programs: readonly { getUniforms(): unknown; isReady?: () => boolean }[],
  live: () => ReadonlySet<unknown>,
  stop: () => boolean,
  progress?: () => void,
  budgetMs = 12
): Promise<void> {
  let t0 = performance.now();
  for (const p of programs) {
    if (stop()) return;
    if (!live().has(p) || (p.isReady && !p.isReady())) continue;
    p.getUniforms();
    if (performance.now() - t0 >= budgetMs) {
      progress?.();
      await afterPaint();
      t0 = performance.now();
    }
  }
}

/** The next frame's start (paint in between), or a timer's where frames have stopped (a hidden page) */
export function afterPaint(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      resolve();
    };
    requestAnimationFrame(() => setTimeout(go, 0));
    setTimeout(go, 100);
  });
}

/** One draw to compile: the object (or a stand-in for it wearing another material) and the material */
interface Unit {
  obj: Drawable;
  material: THREE.Material;
  /** The object's own material this one comes from (a material swapped out meanwhile is skipped) */
  source: THREE.Material;
  real: Drawable;
}

/** For one object and one of its materials, what to compile and its key among the others (null: nothing) */
type Pick = (obj: Drawable, material: THREE.Material) => { material: THREE.Material; key: string; standIn?: boolean } | null;

async function compileUnits(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  opts: SlicedCompileOptions,
  pick: Pick,
  /** Drawn with no scene of their own (three's shadow pass draws into its map with an empty one: no fog) */
  sceneless = false
): Promise<void> {
  const budgetMs = opts.budgetMs ?? 12;
  const leaveOut = opts.leaveOut ?? null;
  const units: Unit[] = [];
  const seen = new Set<string>();
  const left = (o: THREE.Object3D) => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === leaveOut) return true;
    return false;
  };
  // three's compile takes every object, shown or not (a pool's hidden meshes draw later)
  (opts.only ?? scene).traverse((o) => {
    const obj = o as Drawable;
    if (!((obj as THREE.Mesh).isMesh || (obj as THREE.Points).isPoints || (obj as THREE.Line).isLine || (obj as THREE.Sprite).isSprite)) return;
    if (leaveOut && left(obj)) return;
    const mat = obj.material as THREE.Material | THREE.Material[] | undefined;
    for (const m of Array.isArray(mat) ? mat : mat ? [mat] : []) {
      const p = pick(obj, m);
      if (!p) continue;
      const key = `${p.key}|${objectKey(obj)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // A stand-in: the object as three sees it (its geometry, instancing, skinning) wearing the other material
      const standIn = p.standIn ? (Object.assign(Object.create(obj), { material: p.material }) as Drawable) : obj;
      units.push({ obj: standIn, material: p.material, source: m, real: obj });
    }
  });
  // The lights as compile gathers them (shown ones on the camera's layers), once for all the pieces: a stand-in for
  // the scene hands them over and inherits the rest (fog, environment) from the real one
  const lights: THREE.Light[] = [];
  scene.traverseVisible((o) => {
    if ((o as THREE.Light).isLight && o.layers.test(camera.layers) && !(leaveOut && left(o))) lights.push(o as THREE.Light);
  });
  const lightsScene = Object.create(scene) as THREE.Scene;
  lightsScene.traverseVisible = (fn: (o: THREE.Object3D) => void) => {
    for (const l of lights) fn(l);
  };
  if (sceneless) {
    lightsScene.fog = null;
    lightsScene.environment = null;
  }
  // The objects' own materials (not their children's) as compile's "scene"; it holds no lights
  let objs: Drawable[] = [];
  const some = {
    traverse: (fn: (o: THREE.Object3D) => void) => {
      for (const o of objs) fn(o);
    },
    traverseVisible: () => {},
  } as unknown as THREE.Object3D;
  type Program = { getUniforms(): unknown; isReady(): boolean };
  const props = renderer.properties as unknown as { get(m: THREE.Material): { currentProgram?: Program } };
  // A material swapped out meanwhile (a model change) is skipped: its new one compiles where it draws
  const current = (u: Unit) => {
    const mat = u.real.material as THREE.Material | THREE.Material[];
    return mat === u.source || (Array.isArray(mat) && mat.includes(u.source));
  };
  const compileNow = () => {
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(opts.target);
    try {
      renderer.compile(some, camera, lightsScene);
    } finally {
      objs = [];
      renderer.setRenderTarget(prevTarget);
    }
  };
  if (hasParallelCompile(renderer)) {
    // Linked off the main thread: all at once, then waited for (as compileAsync does)
    objs = units.filter(current).map((u) => u.obj);
    compileNow();
    const programs = new Set<Program>();
    for (const u of units) {
      const p = props.get(u.material).currentProgram;
      if (p) programs.add(p);
    }
    while (programs.size > 0 && !opts.stop?.()) {
      for (const p of programs) if (p.isReady()) programs.delete(p);
      if (programs.size > 0) await new Promise((r) => setTimeout(r, 10));
    }
    opts.progress?.(units.length, units.length);
    return;
  }
  let i = 0;
  while (i < units.length) {
    if (opts.stop?.()) return;
    const t0 = performance.now();
    do {
      const u = units[i++];
      if (!current(u)) continue;
      objs = [u.obj];
      try {
        // compile() prepares every material of the object; the others come back from the cache at once
        compileNow();
        // Linked here and now, not at the first draw: the uniforms' lookup reads the link status
        props.get(u.material).currentProgram?.getUniforms();
      } catch (err) {
        console.warn("[gpu] a material failed to compile ahead (its first draw will)", err);
      }
    } while (i < units.length && performance.now() - t0 < budgetMs);
    opts.progress?.(i, units.length);
    if (i < units.length) await afterPaint();
  }
}

/**
 * Compiles every material under `scene` for `camera` as one view draws it: in frame-sized pieces without parallel
 * compile, in one go and waited for with it. Resolves once all are linked, or once stopped. A material that fails to
 * compile is left to the draw (three logs it there as it would anyway).
 */
export function compileView(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, opts: SlicedCompileOptions): Promise<void> {
  return compileUnits(renderer, scene, camera, opts, (_obj, material) => ({ material, key: material.uuid }));
}

/** three's shadow side for a material's side (WebGLShadowMap: a front face casts with its back) */
const SHADOW_SIDE: Record<number, THREE.Side> = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide };

/**
 * The depth materials three's shadow maps (PCF, the sun's cascades and the spots) draw `scene`'s casters with, hidden
 * ones included, compiled as `camera`'s view would draw them (its lights, `target` bound). Stand-ins of three's own
 * (WebGLShadowMap.getDepthMaterial): a plain MeshDepthMaterial taking the caster's side (flipped), map, alpha map,
 * cut-off, displacement and clipping; a caster's own customDepthMaterial as it is. Kept for the session in `keep`, so
 * a program they made outlives them until three's own material takes it (a program goes when its last user does).
 */
export function compileShadowCasters(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  opts: SlicedCompileOptions,
  keep: Map<string, THREE.MeshDepthMaterial>
): Promise<void> {
  if (!renderer.shadowMap.enabled || renderer.shadowMap.type === THREE.VSMShadowMap) return Promise.resolve();
  return compileUnits(renderer, scene, camera, opts, (obj, m) => {
    if (!obj.castShadow || !m.visible || (obj as unknown as THREE.Sprite).isSprite) return null;
    const side = m.shadowSide ?? SHADOW_SIDE[m.side];
    const custom = (obj as THREE.Mesh).customDepthMaterial;
    if (custom) {
      custom.side = side;
      return { material: custom, key: `custom|${custom.uuid}|${side}` };
    }
    const sm = m as THREE.MeshStandardMaterial;
    const alphaTest = sm.alphaToCoverage ? 0.5 : sm.alphaTest;
    const clip = renderer.localClippingEnabled && sm.clipShadows && Array.isArray(sm.clippingPlanes) ? sm.clippingPlanes.length : 0;
    const disp = sm.displacementMap && sm.displacementScale !== 0 ? sm.displacementMap.channel : -1;
    const key = `depth|${side}|${sm.map ? sm.map.channel : -1}|${sm.alphaMap ? sm.alphaMap.channel : -1}|${alphaTest > 0}|${disp}|${clip}|${sm.wireframe}`;
    let depth = keep.get(key);
    if (!depth) {
      depth = new THREE.MeshDepthMaterial();
      depth.side = side;
      depth.map = sm.map ?? null;
      depth.alphaMap = sm.alphaMap ?? null;
      depth.alphaTest = alphaTest;
      depth.displacementMap = disp >= 0 ? sm.displacementMap : null;
      depth.displacementScale = sm.displacementScale ?? 1;
      depth.clipShadows = sm.clipShadows;
      depth.clippingPlanes = clip > 0 ? sm.clippingPlanes : null;
      depth.wireframe = sm.wireframe ?? false;
      keep.set(key, depth);
    }
    return { material: depth, key, standIn: true };
  }, true);
}
