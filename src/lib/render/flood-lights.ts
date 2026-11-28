import * as THREE from "three";
import { FLOOD } from "./lighting-look";
import { POOL_HANDOFF_MAX, type VenueLampLight, type VenueNightLighting } from "./venue-night-lighting";

/*
 * Floodlights on WebGL (lighting-look.ts FLOOD): a few real spot lights at the lamps nearest the camera, so the cars
 * and the road round them take the lamps' light with its direction, its falloff and its highlights, soft-edged
 * (wide penumbra) like an area light. The venue map's pools of those lamps step aside by the same weight
 * (VenueNightLighting.setPoolHandoff), so no light doubles; every other lamp keeps its pool in the map.
 *
 * A fixed set of lights, added to the scene the first time the night comes (a changing light count recompiles every
 * lit material: once at dusk, never again). Every FLOOD.repickS the nearest lamps are found again; a slot whose lamp
 * is no longer among them fades out over FLOOD.fadeS and comes back on its new lamp. Ultra (WebGPU) lights every lamp
 * through its clustered lights instead.
 */

export interface FloodLights {
  /** Night share 0..1, the camera's position and the frame's time step */
  update(night: number, camera: THREE.Vector3, dtS: number): void;
  /**
   * Off: out of the scene (the map's pools light everything again). The lights leave the lit materials' programs,
   * which recompile once: the cost of four spot lights on every lit pixel is what the quality step-down wants back
   */
  setEnabled(on: boolean): void;
  dispose(): void;
}

interface Slot {
  light: THREE.SpotLight;
  lamp: VenueLampLight | null;
  next: VenueLampLight | null;
  weight: number;
}

export function createFloodLights(scene: THREE.Scene, venue: VenueNightLighting, count: number): FloodLights | null {
  const lamps = venue.lampLights;
  const n = Math.min(count, POOL_HANDOFF_MAX, lamps.length);
  if (n <= 0) return null;
  const group = new THREE.Group();
  group.name = "FloodLights";
  const slots: Slot[] = [];
  for (let i = 0; i < n; i++) {
    const light = new THREE.SpotLight(0xffffff, 0, 1, 1, FLOOD.penumbra, 2);
    light.castShadow = false;
    light.matrixAutoUpdate = true;
    group.add(light, light.target);
    slots.push({ light, lamp: null, next: null, weight: 0 });
  }
  let added = false;
  let enabled = true;
  let sinceRepickS = Infinity;
  const handoff: Array<{ light: VenueLampLight; weight: number }> = [];
  const order = lamps.map((_, i) => i);
  const distSq = new Float32Array(lamps.length);

  const place = (slot: Slot, lamp: VenueLampLight) => {
    const l = slot.light;
    l.position.set(lamp.x, lamp.y, lamp.z);
    l.target.position.set(lamp.targetX, lamp.targetY, lamp.targetZ);
    l.color.copy(lamp.color);
    l.distance = lamp.distance;
    // a little wider than the pool, the edge soft all the way in: an area-like spread rather than a cone
    l.angle = Math.min(1.2, lamp.angle * 1.15);
    l.penumbra = FLOOD.penumbra;
    l.target.updateMatrixWorld();
  };

  const repick = (camera: THREE.Vector3) => {
    for (let i = 0; i < lamps.length; i++) {
      const lamp = lamps[i];
      distSq[i] = (lamp.targetX - camera.x) ** 2 + (lamp.targetZ - camera.z) ** 2;
    }
    order.sort((a, b) => distSq[a] - distSq[b]);
    const wanted = new Set(order.slice(0, n).map((i) => lamps[i]));
    // Slots already on a wanted lamp keep it; the others take the wanted lamps nobody has
    const free: Slot[] = [];
    for (const slot of slots) {
      if (slot.lamp && wanted.has(slot.lamp)) {
        wanted.delete(slot.lamp);
        slot.next = slot.lamp;
      } else free.push(slot);
    }
    const rest = [...wanted];
    for (const slot of free) slot.next = rest.shift() ?? null;
  };

  return {
    update(night: number, camera: THREE.Vector3, dtS: number): void {
      const k = enabled ? THREE.MathUtils.clamp(night, 0, 1) : 0;
      if (!added) {
        if (k <= 0.02) return;
        scene.add(group);
        added = true;
      }
      sinceRepickS += dtS;
      if (sinceRepickS >= FLOOD.repickS) {
        sinceRepickS = 0;
        repick(camera);
      }
      const step = dtS / FLOOD.fadeS;
      handoff.length = 0;
      for (const slot of slots) {
        if (slot.next !== slot.lamp) {
          // fade out, then move to the new lamp
          slot.weight = Math.max(0, slot.weight - step);
          if (slot.weight === 0) {
            slot.lamp = slot.next;
            if (slot.lamp) place(slot, slot.lamp);
          }
        } else if (slot.lamp) slot.weight = Math.min(1, slot.weight + step);
        const w = slot.lamp ? slot.weight * k : 0;
        slot.light.intensity = slot.lamp ? slot.lamp.intensity * w : 0;
        slot.light.visible = true;
        // the map's pools scale with the night on their own: they step aside by the crossfade alone
        if (slot.lamp && slot.weight > 0 && k > 0) handoff.push({ light: slot.lamp, weight: slot.weight });
      }
      venue.setPoolHandoff(handoff);
    },
    setEnabled(on: boolean): void {
      if (on === enabled) return;
      enabled = on;
      group.visible = on;
      if (!on) venue.setPoolHandoff([]);
    },
    dispose(): void {
      venue.setPoolHandoff([]);
      group.removeFromParent();
      for (const slot of slots) slot.light.dispose();
    },
  };
}
