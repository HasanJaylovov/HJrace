import * as THREE from "three";
import type { SunLight } from "three/examples/jsm/lights/SunLight.js";
import { staticShadowEpoch, stopListening, takeChangedBoxes } from "./static-shadow-epoch";

/*
 * The sun's shadow with its static casters cached (WebGL).
 *
 * three draws every caster into both cascades of the sun's shadow atlas every frame. Most of them are the circuit:
 * grandstands, barriers, trees, merged per type across the whole circuit, so nearly all of them fall in both cascades.
 * They never move, so this draws them into a cascade only when its fit has to change, keeps a copy of that static
 * depth, and each frame restores the copy and draws only the casters that move (the cars) on top of it, with the
 * depth test: the atlas the shaders sample holds the same nearest depth as before, under the same matrices.
 *
 * For a fit to last over many frames, each cascade is fitted with a guard band: its square is a few per cent wider
 * than the view slice needs (`GUARD`: texels that much larger) and reaches further along the light, and it stays
 * where it is, snapped to its texel grid, until the view slice leaves the band. Then it is refitted with the same
 * size on the same grid, so the static shadows never swim. A cascade is also redrawn when the sun has moved enough to
 * shift a 15 m caster's shadow by a texel, when the map or its filter changes, when the static casters change
 * (staticShadowEpoch: a scenery tile's level of detail, the circuit's model arriving) and at least every
 * `MAX_AGE_MS` as a net for anything missed (a texture arriving late).
 *
 * Which casters are static: the roots given to `addStaticRoot` (the circuit, the flag panels' frames). Every other
 * caster draws every frame. The player's car (`noteMover`) draws only into the cascades its shadow can reach.
 *
 * The copy lives in a depth renderbuffer the size of the atlas (DEPTH_COMPONENT24: 4 bytes a texel, 32 MB for the
 * 4096 x 2048 atlas, 8 MB at half size), restored by a depth blit per cascade the movers drew into last frame.
 *
 * Only for a frame armed for its camera (one view: not the mirrors, the probe, a headset or triple screens): any
 * other shadow pass is three's own, after which the next armed one redraws everything.
 */

/** Per cascade: how much wider than the view slice its square is (the texels grow by as much) */
const GUARD = [0.06, 0.1];
/** Extra reach of a cascade's depth range below the lowest point of its view slice (m), plus GUARD x radius */
const DEPTH_PAD_M = 6;
/** Above the highest point the camera can see: three's fit already reaches one shadow range above it */
const CEILING_PAD_M = 40;
/** The fit's ceiling may sink by this much before casters above the view could be cut off (m) */
const CEILING_SLACK_M = 120;
/** The view slice's radius may change by this share before the cascade is resized (the guard band absorbs it) */
const RADIUS_TOLERANCE = 0.01;
/** Redraw the static casters at least this often (ms) */
const MAX_AGE_MS = 500;
/** The sun moved far enough to shift this tall a caster's shadow by `SUN_SHIFT_TEXELS` of a cascade */
const SUN_REF_HEIGHT_M = 15;
const SUN_SHIFT_TEXELS = 1;
const MIN_SIN_ELEVATION = Math.sin(THREE.MathUtils.degToRad(3));
/** A car's shadow reaches (its height + its radius) / tan(sun elevation) from its centre, up to the cap */
const MOVER_HEIGHT_M = 1.4;
const MOVER_RADIUS_M = 3;
const MOVER_MIN_TAN = Math.tan(THREE.MathUtils.degToRad(4));
const MOVER_MAX_REACH_M = 150;

interface CascadedShadow {
  map: THREE.WebGLRenderTarget | null;
  mapSize: THREE.Vector2;
  radius: number;
  camera: THREE.OrthographicCamera;
  getViewportCount(): number;
  getViewport(i: number): THREE.Vector4;
  getCamera(i: number): THREE.OrthographicCamera;
  getFrustum(i: number): THREE.Frustum;
  updateMatrices(light: THREE.Light, viewCamera: THREE.Camera): void;
  _updateMatrix(camera: THREE.Camera, matrix: THREE.Matrix4, frustum: THREE.Frustum, viewport: THREE.Vector4): void;
  _cascadeData: THREE.Vector4[];
  _matrices: THREE.Matrix4[];
  _frustums: THREE.Frustum[];
  _cameras: THREE.OrthographicCamera[];
  _viewports: THREE.Vector4[];
}

/** A cascade's fit as last drawn, with what it was drawn under */
class Held {
  valid = false;
  readonly camera = new THREE.OrthographicCamera();
  readonly matrix = new THREE.Matrix4();
  readonly frustum = new THREE.Frustum();
  readonly viewport = new THREE.Vector4();
  readonly dir = new THREE.Vector3();
  /** Light-space centre of the square, its ceiling and floor */
  x = 0;
  y = 0;
  ceil = 0;
  floor = 0;
  /** The view slice's radius it was fitted to, and its own (wider) */
  r = 0;
  R = 0;
  at = 0;
  epoch = -1;
  mapW = 0;
  mapH = 0;
  /** The atlas tile holds movers drawn over the static depth (restore it before the next draw) */
  dirty = false;
  /** Static casters it covers changed shape */
  changed = false;
}

type Face = { cascade: number; static: boolean };

const _q = new THREE.Quaternion();
const _ls = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _rect = new THREE.Vector4();

export class StaticShadowCache {
  private readonly shadow: CascadedShadow;
  private readonly restore: () => void;
  private readonly held: Held[] = [];
  private readonly faces: Face[] = [];
  private readonly staticRoots = new Set<THREE.Object3D>();
  private readonly staticShown: THREE.Object3D[] = [];
  /** What the static roots showed when last drawn (a hidden stand-in, a swapped model) */
  private staticSignature = "";
  private readonly proxy = new THREE.Object3D();
  /** The camera the next shadow pass may use the cache for */
  private armedFor: THREE.Camera | null = null;
  private active = false;
  /** This pass's view camera, and whether its cascades have been fitted yet */
  private passCamera: THREE.Camera | null = null;
  private fitted = false;
  private sceneChildren: THREE.Object3D[] = [];
  private mover: THREE.Object3D | null = null;
  private moverWasVisible = true;
  private moverTouched = false;
  private readonly viewInverse = new THREE.Matrix4();
  private readonly gl: WebGL2RenderingContext;
  private cacheFb: WebGLFramebuffer | null = null;
  private cacheRb: WebGLRenderbuffer | null = null;
  private cacheW = 0;
  private cacheH = 0;
  private lastCalls = 0;
  private faceIndex = -1;
  /** Off: three's own pass every frame (the perf harness compares the two in one session) */
  enabled = true;
  /** Counters (the perf harness reads them under `?profile`) */
  readonly counts = { frames: 0, plain: 0, refits: [0, 0], restores: 0, saves: 0, staticDraws: 0, moverDraws: 0, why: {} as Record<string, number> };

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly light: SunLight
  ) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    const shadow = light.shadow as unknown as CascadedShadow;
    this.shadow = shadow;
    for (let i = 0; i < shadow._cameras.length; i++) this.held.push(new Held());
    while (GUARD.length < this.held.length) GUARD.push(GUARD[GUARD.length - 1]);

    const shadowMap = renderer.shadowMap;
    const ownRender = shadowMap.render;
    const ownClear = renderer.clear;
    const own = {
      count: shadow.getViewportCount.bind(shadow),
      viewport: shadow.getViewport.bind(shadow),
      camera: shadow.getCamera.bind(shadow),
      frustum: shadow.getFrustum.bind(shadow),
      update: shadow.updateMatrices.bind(shadow),
    };
    const cached: typeof ownRender = (lights, scene, camera) => {
      const draws = shadowMap.enabled && (shadowMap.autoUpdate || shadowMap.needsUpdate) && lights.length > 0;
      if (!draws) return ownRender.call(shadowMap, lights, scene, camera);
      const armed = this.enabled && camera === this.armedFor && this.light.castShadow && lights.includes(this.light);
      this.armedFor = null;
      if (!armed) {
        // three's own pass, fitted to this camera: the next cached pass starts over
        this.invalidate();
        this.counts.plain++;
        return ownRender.call(shadowMap, lights, scene, camera);
      }
      this.active = true;
      this.faceIndex = -1;
      this.fitted = false;
      this.passCamera = camera;
      this.moverTouched = false;
      this.sceneChildren = scene.children;
      this.proxy.children = scene.children;
      // The atlas is cleared tile by tile here (three clears the whole of it before the first cascade)
      renderer.clear = function (this: THREE.WebGLRenderer, ...args: Parameters<typeof ownClear>) {
        const shadowRt = (light.shadow as unknown as CascadedShadow).map;
        if (shadowRt && this.getRenderTarget() === shadowRt) return;
        ownClear.apply(this, args);
      };
      try {
        ownRender.call(shadowMap, lights, this.proxy as unknown as THREE.Scene, camera);
        this.endFaces();
      } finally {
        renderer.clear = ownClear;
        this.active = false;
        this.passCamera = null;
        this.proxy.children = [];
        this.sceneChildren = [];
        this.showStatic(true);
        if (this.mover && this.moverTouched) this.mover.visible = this.moverWasVisible;
      }
    };
    shadowMap.render = cached;
    // three reads the cascade count before it fits them (and the lights read it for the shaders: two, outside the pass)
    shadow.getViewportCount = () => {
      if (!this.active) return own.count();
      if (!this.fitted && this.passCamera) {
        own.update(this.light, this.passCamera);
        this.fit();
      }
      return this.faces.length;
    };
    shadow.getViewport = (i: number) => own.viewport(this.active ? this.faces[i].cascade : i);
    shadow.getCamera = (i: number) => (this.active ? this.held[this.faces[i].cascade].camera : own.camera(i));
    shadow.getFrustum = (i: number) => {
      if (!this.active) return own.frustum(i);
      this.beginFace(i);
      return this.held[this.faces[i].cascade].frustum;
    };
    shadow.updateMatrices = (l: THREE.Light, camera: THREE.Camera) => {
      own.update(l, camera);
      if (!this.active) return;
      if (this.fitted) this.applyHeld();
      else this.fit();
    };
    this.restore = () => {
      if (shadowMap.render === cached) shadowMap.render = ownRender;
      for (const k of ["getViewportCount", "getViewport", "getCamera", "getFrustum", "updateMatrices"]) delete (shadow as unknown as Record<string, unknown>)[k];
    };
  }

  /** A root whose shadow casters never move (the circuit) */
  addStaticRoot(root: THREE.Object3D): void {
    this.staticRoots.add(root);
    this.invalidate();
  }

  removeStaticRoot(root: THREE.Object3D): void {
    if (this.staticRoots.delete(root)) this.invalidate();
  }

  /** Redraw every cascade's static casters on the next cached pass */
  invalidate(): void {
    for (const h of this.held) h.valid = false;
  }

  /** Before a frame's movers are noted (`camera`: the view about to be drawn) */
  beginFrame(camera: THREE.Camera): void {
    this.mover = null;
    camera.updateMatrixWorld();
    this.viewInverse.copy(camera.matrixWorld).invert();
  }

  /** The player's car: drawn only into the cascades its shadow can reach */
  noteMover(root: THREE.Object3D): void {
    this.mover = root;
  }

  /** The next shadow pass for `camera` may use the cache (`eligible`: one view, no headset) */
  arm(camera: THREE.Camera, eligible: boolean): void {
    this.armedFor = eligible ? camera : null;
  }

  stats(): Record<string, unknown> {
    return { ...this.counts, refits: [...this.counts.refits], why: { ...this.counts.why } };
  }

  /** Each cascade: keep its held fit or refit it; the passes this frame: the refitted cascades' static casters, then every cascade's movers */
  private fit(): void {
    const shadow = this.shadow;
    const map = shadow.map;
    this.fitted = true;
    this.faces.length = 0;
    if (!map) return;
    const now = performance.now();
    const epoch = staticShadowEpoch.value;
    const signature = this.signature();
    if (signature !== this.staticSignature) {
      this.staticSignature = signature;
      this.invalidate();
    }
    // Scenery that changed its level of detail: the cascades it is in
    takeChangedBoxes((box) => {
      for (const h of this.held) if (h.valid && h.frustum.intersectsBox(box)) h.changed = true;
    });
    _dir.setFromMatrixPosition(this.light.matrixWorld).normalize();
    const sinElevation = Math.max(MIN_SIN_ELEVATION, _dir.y);
    const count = this.held.length;
    for (let c = 0; c < count; c++) {
      const exact = shadow._cameras[c];
      const h = this.held[c];
      const vp = shadow._viewports[c];
      _q.copy(exact.quaternion).invert();
      _ls.copy(exact.position).applyQuaternion(_q);
      const r = exact.right;
      const ceil = _ls.z;
      const floor = ceil - exact.far;
      const resX = shadow.mapSize.x * vp.z;
      const resY = shadow.mapSize.y * vp.w;
      const texel = (2 * r) / Math.min(resX, resY);
      const sunCos = Math.cos((SUN_SHIFT_TEXELS * texel * sinElevation * sinElevation) / SUN_REF_HEIGHT_M);
      const why = !h.valid
        ? "new"
        : h.epoch !== epoch || h.changed
          ? "epoch"
          : now - h.at > MAX_AGE_MS
            ? "age"
            : h.mapW !== map.width || h.mapH !== map.height || !h.viewport.equals(vp) || Math.abs(r - h.r) > r * RADIUS_TOLERANCE
              ? "size"
              : h.dir.dot(_dir) < sunCos
                ? "sun"
                : Math.hypot(_ls.x - h.x, _ls.y - h.y) + r > h.R
                  ? "slide"
                  : floor < h.floor || ceil > h.ceil + CEILING_SLACK_M
                    ? "depth"
                    : null;
      if (why) {
        this.counts.why[why] = (this.counts.why[why] ?? 0) + 1;
        // Wider by the guard band, on that size's texel grid: the same size and grid every refit while the view's slice
        // keeps its radius (it wavers by millimetres from frame to frame)
        const sameSize = h.r > 0 && Math.abs(r - h.r) <= r * RADIUS_TOLERANCE && h.mapW === map.width && h.mapH === map.height && h.viewport.equals(vp);
        const R = sameSize ? h.R : r * (1 + GUARD[c]);
        const tx = (2 * R) / resX;
        const ty = (2 * R) / resY;
        h.x = Math.round(_ls.x / tx) * tx;
        h.y = Math.round(_ls.y / ty) * ty;
        h.ceil = ceil + CEILING_PAD_M;
        h.floor = floor - DEPTH_PAD_M - GUARD[c] * r;
        const cam = h.camera;
        cam.position.set(h.x, h.y, h.ceil).applyQuaternion(exact.quaternion);
        cam.quaternion.copy(exact.quaternion);
        cam.left = -R;
        cam.right = R;
        cam.top = R;
        cam.bottom = -R;
        cam.near = exact.near;
        cam.far = h.ceil - h.floor + exact.near;
        cam.coordinateSystem = exact.coordinateSystem;
        (cam as unknown as { _reversedDepth: boolean })._reversedDepth = (exact as unknown as { reversedDepth: boolean }).reversedDepth;
        cam.layers.mask = exact.layers.mask;
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld();
        shadow._updateMatrix(cam, h.matrix, h.frustum, vp);
        if (!sameSize) h.r = r;
        h.R = R;
        h.dir.copy(_dir);
        h.at = now;
        h.epoch = epoch;
        h.mapW = map.width;
        h.mapH = map.height;
        h.viewport.copy(vp);
        h.valid = true;
        h.changed = false;
        this.counts.refits[c]++;
        this.faces.push({ cascade: c, static: true });
      }
    }
    this.applyHeld();
    for (let c = 0; c < count; c++) this.faces.push({ cascade: c, static: false });
    this.counts.frames++;
  }

  /** The shaders sample the held fits */
  private applyHeld(): void {
    for (let c = 0; c < this.held.length; c++) {
      if (!this.held[c].valid) continue;
      this.shadow._matrices[c].copy(this.held[c].matrix);
      this.shadow._frustums[c].copy(this.held[c].frustum);
    }
  }

  /** What the static roots show now (a root or a parent hidden, children added or taken away) */
  private signature(): string {
    let s = "";
    for (const root of this.staticRoots) s += `${root.id}:${shownInScene(root) ? 1 : 0}:${root.children.length};`;
    return s;
  }

  private showStatic(show: boolean): void {
    if (show) {
      for (const root of this.staticShown) root.visible = true;
      this.staticShown.length = 0;
      return;
    }
    for (const root of this.staticRoots) {
      if (!root.visible) continue;
      root.visible = false;
      this.staticShown.push(root);
    }
  }

  /** Before cascade face `i` is drawn (the atlas is bound and its viewport set) */
  private beginFace(i: number): void {
    const calls = this.renderer.info.render.calls;
    if (this.faceIndex >= 0) this.closeFace(calls);
    this.faceIndex = i;
    this.lastCalls = calls;
    const face = this.faces[i];
    if (i === 0) this.prepareTiles();
    if (face.static) {
      this.proxy.children = this.staticList();
      return;
    }
    // The first movers' face: the static depth just drawn is saved, the static casters leave the pass
    if (i === 0 || this.faces[i - 1].static) {
      for (let c = 0; c < this.held.length; c++) if (this.faces.some((f) => f.static && f.cascade === c)) this.copyTile(c, false);
      this.proxy.children = this.sceneChildren;
      this.showStatic(false);
    }
    const mover = this.mover;
    if (mover) {
      if (!this.moverTouched) {
        this.moverWasVisible = mover.visible;
        this.moverTouched = true;
      }
      mover.visible = this.moverWasVisible && this.reaches(mover, face.cascade);
    }
  }

  private closeFace(calls: number): void {
    const face = this.faces[this.faceIndex];
    const drawn = calls - this.lastCalls;
    if (face.static) this.counts.staticDraws += drawn;
    else {
      this.counts.moverDraws += drawn;
      this.held[face.cascade].dirty = drawn > 0;
    }
  }

  private endFaces(): void {
    if (this.faceIndex >= 0) this.closeFace(this.renderer.info.render.calls);
    this.faceIndex = -1;
  }

  /** The static roots to draw (shown, with every parent shown) */
  private staticList(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const root of this.staticRoots) if (shownInScene(root)) out.push(root);
    return out;
  }

  /** Before the first face: refitted tiles cleared, tiles the movers drew into restored from the copy */
  private prepareTiles(): void {
    this.ensureCache();
    const state = this.renderer.state;
    for (let c = 0; c < this.held.length; c++) {
      const refit = this.faces.some((f) => f.static && f.cascade === c);
      if (refit) {
        this.tileRect(c, _rect);
        state.setScissorTest(true);
        state.scissor(_rect);
        // (the far plane: three turns it round for a reversed depth buffer)
        state.buffers.depth.setClear(1);
        state.buffers.depth.setMask(true);
        this.gl.clear(this.gl.DEPTH_BUFFER_BIT);
        state.setScissorTest(false);
        this.held[c].dirty = false;
      } else if (this.held[c].dirty) {
        this.copyTile(c, true);
        this.held[c].dirty = false;
      }
    }
  }

  /** The cache as large as the atlas (allocated, or reallocated with it; then every cascade is redrawn) */
  private ensureCache(): void {
    const map = this.shadow.map!;
    if (this.cacheFb && this.cacheW === map.width && this.cacheH === map.height) return;
    const gl = this.gl;
    this.freeCache();
    this.cacheRb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.cacheRb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, map.width, map.height);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    this.cacheFb = gl.createFramebuffer();
    const state = this.renderer.state;
    state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.cacheFb);
    gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.cacheRb);
    state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.atlasFb());
    this.cacheW = map.width;
    this.cacheH = map.height;
    // A new copy holds nothing: every cascade has to be refitted, which `fit` did if the map changed size
  }

  private atlasFb(): WebGLFramebuffer | null {
    const props = (this.renderer as unknown as { properties: { get(o: object): { __webglFramebuffer?: WebGLFramebuffer } } }).properties;
    return props.get(this.shadow.map!).__webglFramebuffer ?? null;
  }

  /** One cascade's tile: copy -> atlas (`restore`) or atlas -> copy */
  private copyTile(c: number, restore: boolean): void {
    const gl = this.gl;
    const state = this.renderer.state;
    const atlas = this.atlasFb();
    if (!atlas || !this.cacheFb) return;
    this.tileRect(c, _rect);
    const x0 = _rect.x;
    const y0 = _rect.y;
    const x1 = x0 + _rect.z;
    const y1 = y0 + _rect.w;
    state.setScissorTest(false);
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, restore ? this.cacheFb : atlas);
    state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, restore ? atlas : this.cacheFb);
    gl.blitFramebuffer(x0, y0, x1, y1, x0, y0, x1, y1, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, atlas);
    if (restore) this.counts.restores++;
    else this.counts.saves++;
  }

  /** Cascade `c`'s tile of the atlas, in texels */
  private tileRect(c: number, out: THREE.Vector4): THREE.Vector4 {
    const w = this.shadow.mapSize.x;
    const h = this.shadow.mapSize.y;
    return out.set(c * w, 0, w, h);
  }

  /** Whether a car's shadow can fall in the view depths cascade `c` is sampled over */
  private reaches(root: THREE.Object3D, c: number): boolean {
    const depth = -_pos.setFromMatrixPosition(root.matrixWorld).applyMatrix4(this.viewInverse).z;
    const tanElevation = Math.max(MOVER_MIN_TAN, _dir.y / Math.max(1e-3, Math.hypot(_dir.x, _dir.z)));
    const reach = MOVER_RADIUS_M + Math.min(MOVER_MAX_REACH_M, (MOVER_HEIGHT_M + MOVER_RADIUS_M) / tanElevation);
    const data = this.shadow._cascadeData[c];
    const begin = c === 0 ? -Infinity : data.x;
    return depth + reach >= begin && depth - reach <= data.y;
  }

  private freeCache(): void {
    const gl = this.gl;
    if (this.cacheFb) gl.deleteFramebuffer(this.cacheFb);
    if (this.cacheRb) gl.deleteRenderbuffer(this.cacheRb);
    this.cacheFb = null;
    this.cacheRb = null;
    this.cacheW = 0;
    this.cacheH = 0;
    this.invalidate();
  }

  dispose(): void {
    stopListening();
    this.restore();
    this.freeCache();
  }
}

function shownInScene(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}
