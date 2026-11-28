import type * as THREE from "three/webgpu";

/*
 * Hooks over a node material's setup steps, set on the classic material as own properties. three converts a classic
 * material to a fresh node material at every build and copies each property across (NodeLibrary.fromMaterial), so a
 * function set here becomes the node material's own method and runs, with `this` the node material, in place of its
 * class's. The hook calls the class's method itself, with the patches' steps before and after it in the order the
 * patches were applied: the same order the GLSL patches chain in on WebGL.
 *
 * The steps (NodeMaterial.setup): `setupDiffuseColor` (diffuseColor, opacity, alpha test), `setupVariants` (metalness,
 * roughness, then `setupSpecular`), `setupNormal` (the view-space normal, built when first read) and
 * `setupLightingModel` (the lighting model, whose methods a patch can wrap), and `setupPosition` (the vertex stage's
 * position, after the material's `positionNode`; a hook there may set `normalLocal`). A step's `before` runs first (to set a
 * node property such as `roughnessNode`, wrapping what is there); its `after` gets the step's result and may return a
 * new one.
 */

type Self = THREE.NodeMaterial & Record<string, unknown>;
type Step = "setupDiffuseColor" | "setupVariants" | "setupSpecular" | "setupNormal" | "setupLightingModel" | "setupPosition";

interface Hook {
  before?: (self: Self, builder: THREE.NodeBuilder) => void;
  after?: (self: Self, result: unknown, builder: THREE.NodeBuilder) => unknown;
}

const installed = new WeakMap<object, Map<Step, Hook[]>>();

export function hookStep(material: THREE.Material, step: Step, hook: Hook): void {
  let steps = installed.get(material);
  if (!steps) installed.set(material, (steps = new Map()));
  let hooks = steps.get(step);
  if (!hooks) {
    const list: Hook[] = (hooks = []);
    steps.set(step, list);
    (material as unknown as Record<string, unknown>)[step] = function (this: Self, builder: THREE.NodeBuilder) {
      for (const h of list) h.before?.(this, builder);
      const own = Object.getPrototypeOf(this)[step] as (this: Self, builder: THREE.NodeBuilder) => unknown;
      let result = own.call(this, builder);
      for (const h of list) if (h.after) result = h.after(this, result, builder) ?? result;
      return result;
    };
  }
  hooks.push(hook);
}

/**
 * Drops every hook on `material`: for a patch whose GLSL site replaces `onBeforeCompile` (rather than chaining onto
 * it), which on WebGL drops the earlier patches too
 */
export function clearSteps(material: THREE.Material): void {
  const steps = installed.get(material);
  if (!steps) return;
  for (const step of steps.keys()) delete (material as unknown as Record<string, unknown>)[step];
  installed.delete(material);
}

/** Values one patch works out in one step and reads in a later one, per build (the node material is new each build) */
export function perBuild<T>(): { set(self: object, value: T): void; get(self: object): T | undefined } {
  const map = new WeakMap<object, T>();
  return { set: (self, value) => void map.set(self, value), get: (self) => map.get(self) };
}

/** The lighting model's methods a patch wraps (PhysicalLightingModel) */
export interface LightingModelLike {
  direct(input: { lightDirection: THREE.Node; lightColor: THREE.Node; lightNode: { light?: unknown }; reflectedLight: ReflectedLight }, builder: THREE.NodeBuilder): void;
  indirect(builder: THREE.NodeBuilder): void;
  indirectDiffuse(builder: THREE.NodeBuilder): void;
}

export interface ReflectedLight {
  directDiffuse: THREE.Node;
  directSpecular: THREE.Node;
  indirectDiffuse: THREE.Node;
  indirectSpecular: THREE.Node;
}

/** Wraps a lighting model method on this build's model (the model is made per build too) */
export function wrapModel<K extends keyof LightingModelLike>(
  model: LightingModelLike,
  method: K,
  wrap: (base: LightingModelLike[K], ...args: Parameters<LightingModelLike[K]>) => void
): void {
  const base = model[method].bind(model) as LightingModelLike[K];
  (model as unknown as Record<string, unknown>)[method] = (...args: Parameters<LightingModelLike[K]>) => wrap(base, ...args);
}

/** True when the light a `direct` call is for is the sun (SunLight, the scene's key light) */
export const isSunLight = (lightNode: { light?: unknown }): boolean => Boolean((lightNode.light as { isSunLight?: boolean } | undefined)?.isSunLight);
