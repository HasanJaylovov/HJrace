import type * as THREE from "three";
import { isWebGPURenderer } from "./webgpu-renderer";

/**
 * Off-screen views (the cars' reflection probe, the mirrors) reuse the shadow map the main view drew, rather than
 * drawing the scene into it again from their own camera. WebGL has one switch for that, `renderer.shadowMap.autoUpdate`.
 * The WebGPU renderer has none: each light's shadow re-fits its cascades and redraws for every camera it renders with,
 * so there each shadow-casting light at the scene's top level (the sun) is held through its own `shadow.autoUpdate`.
 * Nothing is allocated per hold.
 */
/**
 * Shadow-casting lights below the scene's top level that off-screen views hold too (Ultra's shaped headlight on the
 * player's car): add while they cast, remove after
 */
export const heldShadows = new Set<THREE.LightShadow>();

export class ShadowHold {
  private readonly held: THREE.LightShadow[] = [];
  private prevAutoUpdate = true;
  private holding = false;

  hold(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
    if (this.holding) return;
    this.holding = true;
    this.prevAutoUpdate = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    if (!isWebGPURenderer(renderer)) return;
    for (const child of scene.children) {
      const light = child as THREE.DirectionalLight;
      if (!light.isLight || !light.castShadow || !light.shadow?.autoUpdate) continue;
      light.shadow.autoUpdate = false;
      this.held.push(light.shadow);
    }
    for (const shadow of heldShadows) {
      if (!shadow.autoUpdate) continue;
      shadow.autoUpdate = false;
      this.held.push(shadow);
    }
  }

  release(renderer: THREE.WebGLRenderer): void {
    if (!this.holding) return;
    this.holding = false;
    renderer.shadowMap.autoUpdate = this.prevAutoUpdate;
    for (const shadow of this.held) shadow.autoUpdate = true;
    this.held.length = 0;
  }
}
