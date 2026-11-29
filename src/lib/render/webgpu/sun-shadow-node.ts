/**
 * Vendored from three.js r187 (examples/jsm/lights/SunShadowNode.js and SunLightNode.js).
 * three.js, Copyright © 2010-2026 three.js authors, MIT License (https://github.com/mrdoob/three.js/blob/dev/LICENSE)
 *
 * Changes: draws only the cascades a SunLightShadowN has active (`activeCount`, sun-light-shadow.ts), so Ultra's four
 * cascades can step back to two without a shader rebuild; the shaders loop over every cascade the shadow has
 * (`getViewportCount`), and the ones left out have a depth range no fragment is in; and the cascades' renders skip the
 * scene graph's matrix update the scene's own render has just done. With three's own two-cascade SunLightShadow it
 * otherwise does exactly what three's node does. VSM is left out (PCF only, as three falls back to).
 */
import {
  AnalyticLightNode,
  Compatibility,
  DepthTexture,
  GreaterEqualCompare,
  LessEqualCompare,
  LinearFilter,
  NearestFilter,
  PCFShadowMap,
  ShadowNode,
  VSMShadowMap,
  Vector2,
  type LightShadow,
  type Light,
  type RenderTarget,
} from "three/webgpu";
import {
  Fn,
  If,
  cameraViewMatrix,
  clamp,
  float,
  interleavedGradientNoise,
  lightPosition,
  mix,
  normalWorld,
  positionView,
  reference,
  renderGroup,
  screenCoordinate,
  shadowPositionWorld,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec4,
  vogelDiskSample,
} from "three/tsl";
import { SOFT_SHADOW } from "../lighting-look";
import type { Matrix4, Vector4 } from "three";

type AnyNode = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface CascadedShadow extends LightShadow {
  getViewportCount(): number;
  getViewport(i: number): Vector4;
  getCamera(i: number): THREE_Camera;
  getMatrix(i: number): Matrix4;
  getFrameExtents(): Vector2;
  _cascadeData: Vector4[];
  /** SunLightShadowN: how many cascades are drawn now */
  activeCount?: number;
  filterNode?: unknown;
}
type THREE_Camera = Parameters<import("three/webgpu").WebGPURenderer["render"]>[1];

interface ShadowNodeInternals {
  shadow: CascadedShadow;
  light: Light;
  shadowMap: RenderTarget & { depthTexture: DepthTexture };
  depthLayer: unknown;
  setupShadowCoord(builder: unknown, position: AnyNode): AnyNode;
  setupShadowFilter(builder: unknown, params: Record<string, unknown>): AnyNode;
  getShadowFilterFn(type: number): unknown;
}

class SunShadowNodeN extends ShadowNode {
  static get type(): string {
    return "SunShadowNodeN";
  }

  private readonly _atlasSize = new Vector2();
  private readonly _filterShadow: { mapSize: Vector2; readonly radius: number };

  constructor(light: Light, shadow: LightShadow | null = null) {
    super(light as never, shadow as never);
    const lightShadow = (this as unknown as ShadowNodeInternals).shadow;
    this._filterShadow = {
      mapSize: this._atlasSize,
      get radius() {
        return lightShadow.radius;
      },
    };
  }

  setupRenderTarget(shadow: CascadedShadow, builder: { renderer: { reversedDepthBuffer: boolean }; createRenderTarget(w: number, h: number): RenderTarget }) {
    const frameExtents = shadow.getFrameExtents();
    const width = shadow.mapSize.width * frameExtents.x;
    const height = shadow.mapSize.height * frameExtents.y;
    const depthTexture = new DepthTexture(width, height);
    depthTexture.name = "SunShadowDepthTexture";
    depthTexture.compareFunction = builder.renderer.reversedDepthBuffer ? GreaterEqualCompare : LessEqualCompare;
    const shadowMap = builder.createRenderTarget(width, height);
    shadowMap.texture.name = "SunShadowMap";
    shadowMap.texture.type = shadow.mapType;
    shadowMap.depthTexture = depthTexture;
    return { shadowMap, depthTexture };
  }

  _setupCascades(builder: { observer: { hasNode: boolean } }, filterFn: unknown): AnyNode {
    // Full node updates refresh resized atlas bindings, even for stationary objects.
    builder.observer.hasNode = true;
    const self = this as unknown as ShadowNodeInternals;
    const { shadow, shadowMap } = self;
    const depthTexture = shadowMap.depthTexture;
    const shadowIntensity = reference("intensity", "float", shadow).setGroup(renderGroup);
    const normalBias = reference("normalBias", "float", shadow).setGroup(renderGroup);
    // evaluated outside the cascade branches so nodes shared with the rest of the shader, like the world normal, are
    // not trapped in a branch scope
    const shadowPosition = vec4((shadowPositionWorld as AnyNode).add((normalWorld as AnyNode).mul(normalBias)), 1).toVar();
    const viewDepth = (positionView as AnyNode).z.negate().toVar();
    const shadowValue = float(1).toVar("shadowValue");
    const radiusNode = reference("radius", "float", this._filterShadow).setGroup(renderGroup);
    const mapSizeNode = reference("mapSize", "vec2", this._filterShadow).setGroup(renderGroup);
    const reversed = (builder as unknown as { renderer: { reversedDepthBuffer: boolean } }).renderer.reversedDepthBuffer === true;
    // walk the cascades back to front so each fade band can blend with the shadow behind it
    for (let i = shadow.getViewportCount() - 1; i >= 0; i--) {
      const shadowMatrix = (uniform as AnyNode)("mat4").setGroup(renderGroup).onRenderUpdate(() => shadow.getMatrix(i));
      // ( begin, end, fade start ) view depths of the cascade
      const cascade = (uniform as AnyNode)("vec4").setGroup(renderGroup).onRenderUpdate(() => shadow._cascadeData[i]);
      If(viewDepth.greaterThanEqual(cascade.x).and(viewDepth.lessThan(cascade.y)), () => {
        const shadowCoord = self.setupShadowCoord(builder, shadowMatrix.mul(shadowPosition));
        // High's distance-softened edge (soft-sun-shadow.ts, the same estimate as WebGL's): the radius carries the mode
        const scaleValue = new Vector2();
        const scale = (uniform as AnyNode)(scaleValue).setGroup(renderGroup).onRenderUpdate(() => {
          const e = shadow.getMatrix(i).elements;
          return scaleValue.set(Math.hypot(e[0], e[4], e[8]), Math.hypot(e[2], e[6], e[10]));
        });
        const cascadeShadow = float(1).toVar();
        If(radiusNode.greaterThan(SOFT_RADIUS_GATE), () => {
          cascadeShadow.assign(softSunShadow(depthTexture, shadowCoord, scale, mapSizeNode, radiusNode, reversed));
        }).Else(() => {
          cascadeShadow.assign(
            self.setupShadowFilter(builder, {
              filterFn,
              shadowTexture: shadowMap.texture,
              depthTexture,
              shadowCoord,
              shadow: this._filterShadow,
              depthLayer: self.depthLayer,
            })
          );
        });
        shadowValue.assign(mix(cascadeShadow, shadowValue, smoothstep(cascade.z, cascade.y, viewDepth)));
      });
    }
    return mix(1, shadowValue, shadowIntensity);
  }

  setupShadow(builder: AnyNode): AnyNode {
    const { renderer, camera } = builder;
    const self = this as unknown as ShadowNodeInternals;
    const { light, shadow } = self;
    // PCF (three falls back to it from VSM: the cascade atlas cannot be blurred as one map)
    const shadowMapType = renderer.shadowMap.type === VSMShadowMap ? PCFShadowMap : renderer.shadowMap.type;
    const filterFn = shadow.filterNode || self.getShadowFilterFn(shadowMapType) || null;
    if (filterFn === null) throw new Error("SunShadowNodeN: Shadow map type not supported.");
    const { depthTexture, shadowMap } = this.setupRenderTarget(shadow, builder);
    const hasTextureCompare = renderer.hasCompatibility(Compatibility.TEXTURE_COMPARE);
    if (shadowMapType === PCFShadowMap && hasTextureCompare) {
      depthTexture.minFilter = LinearFilter;
      depthTexture.magFilter = LinearFilter;
    } else {
      depthTexture.minFilter = NearestFilter;
      depthTexture.magFilter = NearestFilter;
    }
    self.shadowMap = shadowMap as ShadowNodeInternals["shadowMap"];
    (shadow as unknown as { map: RenderTarget }).map = shadowMap;
    this._atlasSize.set(shadowMap.width, shadowMap.height);
    // the cascade cameras inherit the coordinate system and depth mode from the shadow camera
    const shadowCamera = shadow.camera as unknown as { coordinateSystem: number; _reversedDepth: boolean };
    shadowCamera.coordinateSystem = camera.coordinateSystem;
    shadowCamera._reversedDepth = renderer.reversedDepthBuffer;
    // rebuild the cascade statements for each shader so their variables and branches belong to that shader's scope
    const node = (Fn as AnyNode)((b: AnyNode) => this._setupCascades(b, filterFn))().toVar();
    const inspectName = `${light.type} Shadow [ ${light.name || "ID: " + light.id} ]`;
    // the cascade cameras are orthographic, so the stored depth is linear already
    return node.toInspector(`${inspectName} / Depth`, () => (texture(depthTexture) as AnyNode).r.oneMinus());
  }

  renderShadow(frame: { renderer: AnyNode; scene: AnyNode; camera: AnyNode }): void {
    const self = this as unknown as ShadowNodeInternals;
    const { shadow, shadowMap, light } = self;
    const { renderer, scene, camera } = frame;
    (shadow as unknown as { updateMatrices(l: Light, c: unknown): void }).updateMatrices(light, camera);
    const tileWidth = shadow.mapSize.width;
    const tileHeight = shadow.mapSize.height;
    const frameExtents = shadow.getFrameExtents();
    const width = tileWidth * frameExtents.x;
    const height = tileHeight * frameExtents.y;
    shadowMap.setSize(width, height);
    this._atlasSize.set(width, height);
    const currentSceneName = scene.name;
    scene.name = `Shadow Map [ ${light.name || "ID: " + light.id} ]`;
    // clear once, the cascades share the atlas
    renderer.autoClear = false;
    renderer.clear();
    const cascadeCount = shadow.activeCount ?? shadow.getViewportCount();
    // (LibreCorsa) The shadow is drawn inside the scene's own render, which has brought the world matrices up to date
    // this frame: each cascade's render would walk the whole scene graph again for nothing
    const autoMatrices = scene.matrixWorldAutoUpdate;
    scene.matrixWorldAutoUpdate = false;
    try {
      for (let i = 0; i < cascadeCount; i++) {
        const viewport = shadow.getViewport(i);
        // viewports are measured from the top: flip the rows so the shadow matrices, which bake their offsets
        // bottom-up, sample the correct tile
        shadowMap.viewport.set(tileWidth * viewport.x, shadowMap.height - tileHeight * (viewport.y + viewport.w), tileWidth * viewport.z, tileHeight * viewport.w);
        renderer.render(scene, shadow.getCamera(i));
      }
    } finally {
      scene.matrixWorldAutoUpdate = autoMatrices;
    }
    scene.name = currentSceneName;
  }

  vsmPass(): void {}
}

/** The sun's light node (three's SunLightNode) with the shadow node above */
export class SunLightNodeN extends AnalyticLightNode<Light> {
  static get type(): string {
    return "SunLightNodeN";
  }

  setupShadowNode(): AnyNode {
    return new SunShadowNodeN((this as unknown as { light: Light }).light);
  }

  setupDirect(): AnyNode {
    const lightColor = (this as unknown as { colorNode: AnyNode }).colorNode;
    const lightDirection = (cameraViewMatrix as AnyNode).transformDirection(lightPosition((this as unknown as { light: Light }).light as never));
    return { lightDirection, lightColor };
  }
}

/** soft-sun-shadow.ts SOFT_SHADOW_RADIUS_GATE: a radius over it is the soft mode */
const SOFT_RADIUS_GATE = 6;

/**
 * soft-sun-shadow.ts's soft sun shadow in TSL: blockers estimated by depth-offset comparisons, then a Vogel PCF whose
 * radius follows their distance. `scale`: the cascade's atlas uv and depth per metre
 */
function softSunShadow(depthTexture: unknown, coord: AnyNode, scale: AnyNode, mapSize: AnyNode, maxRadius: AnyNode, reversed: boolean): AnyNode {
  const cmp = (at: AnyNode, z: AnyNode) => (texture(depthTexture as never, at) as AnyNode).compare(z);
  const [p0, p1, p2] = SOFT_SHADOW.probeM;
  const [b0, b1, b2, b3] = SOFT_SHADOW.bandM;
  const tanSun = Math.tan(((SOFT_SHADOW.sunDiameterDeg * SOFT_SHADOW.softness) * Math.PI) / 180);
  const toSun = reversed ? 1 : -1;
  const texel = (vec2(1) as AnyNode).div(mapSize).toVar();
  const phi = (interleavedGradientNoise(screenCoordinate.xy) as AnyNode).mul(6.28318530718).toVar();
  const search = texel.mul(SOFT_SHADOW.searchTexels).toVar();
  const z = coord.z.toVar();
  const occ = (vec4(0) as AnyNode).toVar();
  for (let i = 0; i < 4; i++) {
    const at = coord.xy.add(((vogelDiskSample as AnyNode)(i, 4, phi) as AnyNode).mul(search)).toVar();
    occ.addAssign(
      (vec4(1) as AnyNode).sub(
        vec4(cmp(at, z), cmp(at, z.add(scale.y.mul(toSun * p0))), cmp(at, z.add(scale.y.mul(toSun * p1))), cmp(at, z.add(scale.y.mul(toSun * p2))))
      )
    );
  }
  const out = float(1).toVar();
  If(occ.x.greaterThan(1e-3), () => {
    const blockerM = occ.x
      .sub(occ.y)
      .mul(b0)
      .add(occ.y.sub(occ.z).mul(b1))
      .add(occ.z.sub(occ.w).mul(b2))
      .add(occ.w.mul(b3))
      .div(occ.x);
    const radius = clamp(blockerM.mul(0.5 * tanSun).mul(scale.x).mul(mapSize.x), SOFT_SHADOW.minTexels, maxRadius);
    const r = texel.mul(radius).toVar();
    let sum: AnyNode = float(0);
    for (let i = 0; i < 8; i++) sum = sum.add(cmp(coord.xy.add(((vogelDiskSample as AnyNode)(i, 8, phi) as AnyNode).mul(r)), z));
    out.assign(sum.mul(0.125));
  });
  return out;
}
