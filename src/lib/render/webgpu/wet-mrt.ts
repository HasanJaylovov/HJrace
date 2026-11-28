import type * as THREE from "three/webgpu";
import { cameraPosition, clamp, dot, float, max, mrt, normalWorld, normalize, positionWorld, pow, smoothstep, vec4 } from "three/tsl";

/*
 * Ultra's wet reflections (webgpu/post.ts WET_SSR): the surfaces that mirror the world (the wet road, the circuit's
 * water) write where they face and how much they mirror into an output of their own beside the scene's colour, and the
 * post chain traces screen-space reflections from those pixels only. Every other material writes nothing there (the
 * pass's default, zero): the trace skips it.
 *
 * The output (half float): world normal X and Z (the surfaces face up, so Y is the positive root), the share of the
 * pixel's colour the reflection takes (the mirror's Fresnel), and the surface's roughness.
 */

/** The scene pass's output the reflecting surfaces write */
export const WET_MRT = "lcWet";

type F = THREE.Node<"float">;

/**
 * The material's MRT for the wet reflections while the pass being built draws them, else null. A material with an
 * `mrtNode` drawn into a target with no such output would draw that MRT alone (NodeMaterial.setup), so the probe's,
 * the mirrors' and the side screens' builds get none. Their builds are separate: three keys a build on the target's
 * MRT layout.
 */
export function wetMrtFor(builder: THREE.NodeBuilder, mirror: F, roughness: F): THREE.MRTNode | null {
  const current = (builder.renderer as unknown as { getMRT(): { has(name: string): boolean } | null }).getMRT();
  if (!current?.has(WET_MRT)) return null;
  const n = normalWorld;
  const v = normalize(cameraPosition.sub(positionWorld));
  const nv = clamp(dot(n, v), 0.0, 1.0);
  // Water's Fresnel (F0 0.02): little straight down, most of the light at a grazing view
  const fresnel = pow(float(1.0).sub(nv), 5.0).mul(0.98).add(0.02);
  // A rough wet surface reflects too blurred to trace: the probe's or the sky's light stays there
  const weight = mirror.mul(fresnel).mul(float(1.0).sub(smoothstep(0.18, 0.45, roughness)));
  return mrt({ [WET_MRT]: vec4(n.x, n.z, max(weight, 0.0), roughness) }) as unknown as THREE.MRTNode;
}
