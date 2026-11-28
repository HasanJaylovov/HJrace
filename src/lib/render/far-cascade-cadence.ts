import * as THREE from "three";
import type { SunLight } from "three/examples/jsm/lights/SunLight.js";

/*
 * The sun's far shadow cascade (WebGL), drawn every other frame when nothing in it moves.
 *
 * three draws both cascades into one atlas every frame. The far one (from ~65 m to 250 m) holds grandstands, trees
 * and barriers: in world space they don't move, so a far cascade drawn last frame is still right this frame as long
 * as it is sampled with the matrix it was drawn with. On a held frame the far cascade keeps last frame's camera,
 * matrix and frustum (the shader samples it consistently), only the near tile of the atlas is cleared (the atlas's
 * scissor) and only the near cascade is drawn.
 *
 * What can't be held:
 *   - a moving car in the far cascade's range (an opponent 65 m+ ahead, the player's car under a trackside camera):
 *     its shadow would trail by a frame, ~1.2 m at 250 km/h and 60 fps. Any car whose view depth is in the far
 *     cascade's range (with a margin for the long shadows of a low sun and a frame's travel) draws it that frame.
 *   - a cut or a big swing of the camera, a change of the sun, the map's size or the shadow switching on: drawn.
 * The held cascade was fitted to last frame's view; the frustum slice moves on by a frame's travel, which can leave
 * its very far corners just outside the map, where the cascade has already faded out (the last 10 % of its depth).
 *
 * WebGPU has no twin: its shadow pass clears the whole atlas (a render pass's clear ignores the scissor), so the far
 * tile can't survive a frame without changing three's SunShadowNode.
 */

/** Margin (m) round the far cascade's depth range for a car's shadow (a 14° sun throws ~4x a car's height) */
const MOVER_MARGIN_M = 12;
/** A camera that moved more than this (m) or turned more than this (cos of the angle) since the last full draw */
const CUT_DISTANCE_M = 6;
const CUT_COS = Math.cos(THREE.MathUtils.degToRad(6));

type Cadenced = Omit<THREE.LightShadow, "updateMatrices" | "camera"> & {
  camera: THREE.OrthographicCamera;
  updateMatrices(light: THREE.Light, viewCamera: THREE.Camera): void;
  _cascadeData: THREE.Vector4[];
  _matrices: THREE.Matrix4[];
  _frustums: THREE.Frustum[];
  _cameras: THREE.OrthographicCamera[];
};

export class FarCascadeCadence {
  private readonly shadow: Cadenced;
  private readonly restore: () => void;
  /** The camera the next shadow pass may hold the far cascade for, or null (draw both) */
  private armedFor: THREE.Camera | null = null;
  private skipping = false;
  private skippedLast = false;
  private moverInRange = false;
  /** The far cascade as last drawn */
  private readonly heldCamera = new THREE.OrthographicCamera();
  private readonly heldMatrix = new THREE.Matrix4();
  private readonly heldFrustum = new THREE.Frustum();
  private hasHeld = false;
  /** What the held cascade was drawn under */
  private readonly drawnFromPos = new THREE.Vector3();
  private readonly drawnFromDir = new THREE.Vector3();
  private readonly drawnSunPos = new THREE.Vector3();
  private drawnMapW = 0;
  private drawnMapH = 0;
  private readonly viewInverse = new THREE.Matrix4();
  private readonly tmp = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  /** Far cascades held so far (the perf harness reads it under `?profile`) */
  held = 0;
  drawn = 0;

  constructor(
    renderer: THREE.WebGLRenderer,
    private readonly light: SunLight
  ) {
    const shadow = light.shadow as unknown as Cadenced;
    this.shadow = shadow;
    const shadowMap = renderer.shadowMap;
    const ownRender = shadowMap.render;
    const ownCount = shadow.getViewportCount.bind(shadow);
    const ownUpdate = shadow.updateMatrices.bind(shadow);
    const cadenced: typeof ownRender = (lights, scene, camera) => {
      // Only a pass that draws, for the camera the frame armed it for (the mirrors and the probe hold the map)
      const draws = shadowMap.enabled && (shadowMap.autoUpdate || shadowMap.needsUpdate) && lights.length > 0;
      if (draws && camera === this.armedFor) {
        this.armedFor = null;
        this.skipping = this.canHold(camera);
      }
      try {
        ownRender.call(shadowMap, lights, scene, camera);
      } finally {
        this.skipping = false;
      }
    };
    shadowMap.render = cadenced;
    shadow.getViewportCount = () => (this.skipping ? 1 : ownCount());
    shadow.updateMatrices = (l: THREE.Light, camera: THREE.Camera) => {
      ownUpdate(l, camera);
      const map = shadow.map;
      if (this.skipping && this.hasHeld) {
        shadow._cameras[1].copy(this.heldCamera);
        shadow._matrices[1].copy(this.heldMatrix);
        shadow._frustums[1].copy(this.heldFrustum);
        if (map) {
          map.scissor.set(0, 0, shadow.mapSize.x, shadow.mapSize.y);
          map.scissorTest = true;
        }
        this.held++;
        this.skippedLast = true;
        return;
      }
      if (map) map.scissorTest = false;
      this.heldCamera.copy(shadow._cameras[1]);
      this.heldMatrix.copy(shadow._matrices[1]);
      this.heldFrustum.copy(shadow._frustums[1]);
      this.hasHeld = true;
      this.skippedLast = false;
      this.drawnFromPos.setFromMatrixPosition(camera.matrixWorld);
      camera.getWorldDirection(this.drawnFromDir);
      this.drawnSunPos.copy(this.light.position);
      this.drawnMapW = map?.width ?? 0;
      this.drawnMapH = map?.height ?? 0;
      this.drawn++;
    };
    this.restore = () => {
      if (shadowMap.render === cadenced) shadowMap.render = ownRender;
      delete (shadow as { getViewportCount?: unknown }).getViewportCount;
      delete (shadow as { updateMatrices?: unknown }).updateMatrices;
      if (shadow.map) shadow.map.scissorTest = false;
    };
  }

  /** Before a frame's moving cars are noted (`camera`: the view about to be drawn): none in range yet */
  beginFrame(camera: THREE.Camera): void {
    this.moverInRange = false;
    camera.updateMatrixWorld();
    this.viewInverse.copy(camera.matrixWorld).invert();
  }

  /** A car drawn this frame; one in the far cascade's range draws it */
  noteMover(position: THREE.Vector3): void {
    if (this.moverInRange) return;
    // View depth: the same measure the cascades are split by
    const depth = -this.tmp.copy(position).applyMatrix4(this.viewInverse).z;
    const begin = this.shadow._cascadeData[1]?.x ?? 0;
    if (depth > begin - MOVER_MARGIN_M && depth < this.shadow.camera.far + MOVER_MARGIN_M) this.moverInRange = true;
  }

  /** The next shadow pass for `camera` may hold the far cascade (`eligible`: one view, no headset) */
  arm(camera: THREE.Camera, eligible: boolean): void {
    this.armedFor = eligible ? camera : null;
  }

  private canHold(camera: THREE.Camera): boolean {
    // Every other frame at most, and never with a car in range
    if (!this.hasHeld || this.skippedLast || this.moverInRange || !this.light.castShadow) return false;
    const map = this.shadow.map;
    if (!map || map.width !== this.drawnMapW || map.height !== this.drawnMapH) return false;
    if (!this.light.position.equals(this.drawnSunPos)) return false;
    camera.updateMatrixWorld();
    if (this.tmp.setFromMatrixPosition(camera.matrixWorld).distanceTo(this.drawnFromPos) > CUT_DISTANCE_M) return false;
    return camera.getWorldDirection(this.dir).dot(this.drawnFromDir) >= CUT_COS;
  }

  dispose(): void {
    this.restore();
  }
}
