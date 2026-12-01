/**
 * Gran Turismo 7 (GT7) Physically Based Tone Mapping operator (`gt7-tone-mapping.ts`).
 *
 * Implements Polyphony Digital's SIGGRAPH 2025 Color Volume Mapping operator
 * ("Driving Toward Reality: Physically Based Tone Mapping and Perceptual Fidelity in Gran Turismo 7",
 * Kenichiro Yasutomi, Kentaro Suzuki, Hajime Uchimura; MIT License):
 *
 *   1. Converts Linear sRGB (Rec.709) scene radiance into Linear Rec.2020 framebuffer units
 *      (where 1.0 corresponds to 100 cd/m²).
 *   2. Evaluates `GTToneMappingCurveV2` (power toe + linear midtone + convergent exponential shoulder)
 *      per channel to produce the "skewed" highlight response.
 *   3. Transforms both original and skewed colors into the ITU-R BT.2100 `ICtCp` perceptually uniform
 *      color space (using the SMPTE ST 2084 PQ EOTF / inverse EOTF) to decouple intensity from chroma.
 *   4. Applies a luminance-dependent chroma fade (`fadeStart = 0.98`, `fadeEnd = 1.16` relative to
 *      target peak intensity in `ICtCp`) to preserve true hue in bright car paint, kerbs, skies, and
 *      taillights while rolling extreme highlights smoothly toward white.
 *   5. Blends the per-channel skewed RGB and the UCS chroma-scaled RGB (`blendRatio = 0.6`), clamps to
 *      the display target peak luminance, applies the SDR/HDR correction factor, and converts back to
 *      Linear sRGB (Rec.709).
 *
 * Exports:
 *   - `Gt7ToneMappingEffect`: drop-in `postprocessing` Effect merged into the terminal `EffectPass`.
 *   - `installGt7ThreeToneMapping`: registers GT7 as `THREE.CustomToneMapping` so direct-to-screen
 *     draws (virtual rear-view mirror, WebXR) match the composer output identically.
 *   - `gt7ToneMapSdr` / `gt7ToneMap`: CPU reference implementation sharing identical constants for
 *     headless verification and lighting calibration.
 */

import * as THREE from "three";
import { Effect } from "postprocessing";

// ---------------------------------------------------------------------------
// Reference constants (Polyphony Digital SIGGRAPH 2025 GT7 Tone Mapping v1.0)
// ---------------------------------------------------------------------------

/** Physical luminance (cd/m²) represented by framebuffer value 1.0 */
export const GT7_REFERENCE_LUMINANCE = 100.0;
/** Standard GT7 SDR paper-white target luminance (cd/m²) */
export const GT7_SDR_PAPER_WHITE = 250.0;
/** Target framebuffer luminance for SDR output (`250 / 100 = 2.5`) */
export const GT7_SDR_TARGET_FB = GT7_SDR_PAPER_WHITE / GT7_REFERENCE_LUMINANCE;
/** Maps SDR output back to `[0, 1]` linear sRGB (`100 / 250 = 0.4`) */
export const GT7_SDR_CORRECTION_FACTOR = 1.0 / GT7_SDR_TARGET_FB;

/**
 * Scales LibreCorsa's exposed PBR Linear sRGB scene values into GT7 framebuffer units
 * (`1.0 = 100 cd/m²`). At `1.75`, a `1.0` linear surface maps to `175 cd/m²` (~0.826 sRGB output,
 * matching our existing golden-hour exposure calibration) while preserving highlight roll-off up to
 * ~2.1x linear (direct noon white paint and clouds) before full white convergence.
 */
export const GT7_SDR_INPUT_SCALE = 1.75;

/** Default `GTToneMappingCurveV2` and Color Volume Mapping parameters */
export const GT7_CURVE_ALPHA = 0.25;
export const GT7_CURVE_MID_POINT = 0.538;
export const GT7_CURVE_LINEAR_SECTION = 0.444;
export const GT7_CURVE_TOE_STRENGTH = 1.280;
export const GT7_BLEND_RATIO = 0.6;
export const GT7_FADE_START = 0.98;
export const GT7_FADE_END = 1.16;

// SMPTE ST 2084 (PQ) constants
const PQ_M1 = 2610.0 / 16384.0;
const PQ_M2 = (2523.0 / 4096.0) * 128.0;
const PQ_C1 = 3424.0 / 4096.0;
const PQ_C2 = (2413.0 / 4096.0) * 32.0;
const PQ_C3 = (2392.0 / 4096.0) * 32.0;
const PQ_PEAK_NITS = 10000.0;

export interface Gt7ToneMappingParams {
  /** Target peak luminance of the display in cd/m² (`250` for SDR, e.g. `1000` for HDR) */
  targetPeakNits: number;
  /** True for SDR `[0, 1]` output (applies `1 / targetFb` normalization); false for extended HDR */
  isSdr: boolean;
  /** Multiplier from exposed PBR linear values into GT7 framebuffer units (`1.0 = 100 cd/m²`) */
  inputScale: number;
  alpha: number;
  midPoint: number;
  linearSection: number;
  toeStrength: number;
  blendRatio: number;
  fadeStart: number;
  fadeEnd: number;
}

export const GT7_SDR_DEFAULTS: Readonly<Gt7ToneMappingParams> = {
  targetPeakNits: GT7_SDR_PAPER_WHITE,
  isSdr: true,
  inputScale: GT7_SDR_INPUT_SCALE,
  alpha: GT7_CURVE_ALPHA,
  midPoint: GT7_CURVE_MID_POINT,
  linearSection: GT7_CURVE_LINEAR_SECTION,
  toeStrength: GT7_CURVE_TOE_STRENGTH,
  blendRatio: GT7_BLEND_RATIO,
  fadeStart: GT7_FADE_START,
  fadeEnd: GT7_FADE_END,
};

export interface Gt7CurveCoefficients {
  peakIntensity: number;
  alpha: number;
  midPoint: number;
  linearSection: number;
  toeStrength: number;
  kA: number;
  kB: number;
  kC: number;
}

/** Pre-computes `GTToneMappingCurveV2` shoulder coefficients for a target framebuffer peak */
export function computeGt7Curve(
  peakIntensity: number,
  alpha = GT7_CURVE_ALPHA,
  midPoint = GT7_CURVE_MID_POINT,
  linearSection = GT7_CURVE_LINEAR_SECTION,
  toeStrength = GT7_CURVE_TOE_STRENGTH
): Gt7CurveCoefficients {
  const k = (linearSection - 1.0) / (alpha - 1.0);
  const kA = peakIntensity * linearSection + peakIntensity * k;
  const kB = -peakIntensity * k * Math.exp(linearSection / k);
  const kC = -1.0 / (k * peakIntensity);
  return { peakIntensity, alpha, midPoint, linearSection, toeStrength, kA, kB, kC };
}

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
};

/** Evaluates `GTToneMappingCurveV2` for a single linear framebuffer channel `x` */
export function evaluateGt7Curve(x: number, c: Gt7CurveCoefficients): number {
  if (!Number.isFinite(x) || x <= 0.0) return 0.0;
  if (x < c.linearSection * c.peakIntensity) {
    const wLinear = smoothstep(0.0, c.midPoint, x);
    const toeMapped = c.midPoint * Math.pow(x / c.midPoint, c.toeStrength);
    return (1.0 - wLinear) * toeMapped + wLinear * x;
  }
  return c.kA + c.kB * Math.exp(x * c.kC);
}

/** SMPTE ST 2084 inverse EOTF (linear framebuffer units, `1.0 = 100 nits`, to PQ `[0, 1]`) */
function pqEncodeFb(fb: number): number {
  const y = Math.max(0.0, fb) * (GT7_REFERENCE_LUMINANCE / PQ_PEAK_NITS);
  if (y <= 0.0) return 0.0;
  const ym = Math.pow(y, PQ_M1);
  return Math.pow((PQ_C1 + PQ_C2 * ym) / (1.0 + PQ_C3 * ym), PQ_M2);
}

/** SMPTE ST 2084 EOTF (PQ `[0, 1]` to linear framebuffer units, `1.0 = 100 nits`) */
function pqDecodeFb(n: number): number {
  if (n <= 0.0) return 0.0;
  const nm = Math.pow(Math.max(0.0, n), 1.0 / PQ_M2);
  const num = Math.max(0.0, nm - PQ_C1);
  const den = Math.max(1e-7, PQ_C2 - PQ_C3 * nm);
  return Math.pow(num / den, 1.0 / PQ_M1) * (PQ_PEAK_NITS / GT7_REFERENCE_LUMINANCE);
}

/** Linear Rec.709 (sRGB) -> Linear Rec.2020 (ITU-R BT.2087, D65) */
export function rec709ToRec2020(r: number, g: number, b: number): [number, number, number] {
  return [
    0.6274040 * r + 0.3292820 * g + 0.0433136 * b,
    0.0690970 * r + 0.9195400 * g + 0.0113612 * b,
    0.0163916 * r + 0.0880132 * g + 0.8955950 * b,
  ];
}

/** Linear Rec.2020 -> Linear Rec.709 (sRGB) (ITU-R BT.2087, D65) */
export function rec2020ToRec709(r: number, g: number, b: number): [number, number, number] {
  return [
     1.6604910 * r - 0.5876411 * g - 0.0728499 * b,
    -0.1245505 * r + 1.1328999 * g - 0.0083494 * b,
    -0.0181508 * r - 0.1005789 * g + 1.1187297 * b,
  ];
}

/** Linear Rec.2020 framebuffer units -> ITU-R BT.2100 `ICtCp` */
export function rec2020ToICtCp(r: number, g: number, b: number): [number, number, number] {
  const l = (1688.0 * r + 2146.0 * g + 262.0 * b) / 4096.0;
  const m = (683.0 * r + 2951.0 * g + 462.0 * b) / 4096.0;
  const s = (99.0 * r + 309.0 * g + 3688.0 * b) / 4096.0;
  const lp = pqEncodeFb(l);
  const mp = pqEncodeFb(m);
  const sp = pqEncodeFb(s);
  return [
    0.5 * (lp + mp),
    (6610.0 * lp - 13613.0 * mp + 7003.0 * sp) / 4096.0,
    (17933.0 * lp - 17390.0 * mp - 543.0 * sp) / 4096.0,
  ];
}

/** ITU-R BT.2100 `ICtCp` -> Linear Rec.2020 framebuffer units */
export function ictcpToRec2020(i: number, ct: number, cp: number): [number, number, number] {
  const lp = i + 0.00860903703793281 * ct + 0.11102962500302593 * cp;
  const mp = i - 0.00860903703793281 * ct - 0.11102962500302593 * cp;
  const sp = i + 0.56003133571067909 * ct - 0.32062717498731880 * cp;
  const l = pqDecodeFb(lp);
  const m = pqDecodeFb(mp);
  const s = pqDecodeFb(sp);
  return [
     3.4366066943330793 * l - 2.5064521186562705 * m + 0.0698454243231915 * s,
    -0.7913295555989289 * l + 1.9836004517922909 * m - 0.1922708961933620 * s,
    -0.0259498996905927 * l - 0.0989137147117265 * m + 1.1248636144023192 * s,
  ];
}

/**
 * CPU reference GT7 tone mapper: Linear Rec.709 (already multiplied by `exposure`) ->
 * Linear Rec.709 output (`[0, 1]` in SDR mode, or `[0, targetFb]` in HDR mode).
 */
export function gt7ToneMap(
  r: number,
  g: number,
  b: number,
  params: Readonly<Gt7ToneMappingParams> = GT7_SDR_DEFAULTS
): [number, number, number] {
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return [0.0, 0.0, 0.0];
  const targetFb = params.targetPeakNits / GT7_REFERENCE_LUMINANCE;
  const curve = computeGt7Curve(targetFb, params.alpha, params.midPoint, params.linearSection, params.toeStrength);
  const targetUcs = rec2020ToICtCp(targetFb, targetFb, targetFb)[0];
  const correction = params.isSdr ? 1.0 / targetFb : 1.0;

  const [r20, g20, b20] = rec709ToRec2020(
    Math.max(0.0, r) * params.inputScale,
    Math.max(0.0, g) * params.inputScale,
    Math.max(0.0, b) * params.inputScale
  );

  const ucs = rec2020ToICtCp(r20, g20, b20);
  const skR = evaluateGt7Curve(r20, curve);
  const skG = evaluateGt7Curve(g20, curve);
  const skB = evaluateGt7Curve(b20, curve);
  const skUcs = rec2020ToICtCp(skR, skG, skB);

  const chromaScale = 1.0 - smoothstep(params.fadeStart, params.fadeEnd, ucs[0] / targetUcs);
  const [scR, scG, scB] = ictcpToRec2020(skUcs[0], ucs[1] * chromaScale, ucs[2] * chromaScale);

  const w = params.blendRatio;
  const outR20 = correction * Math.min(targetFb, (1.0 - w) * skR + w * scR);
  const outG20 = correction * Math.min(targetFb, (1.0 - w) * skG + w * scG);
  const outB20 = correction * Math.min(targetFb, (1.0 - w) * skB + w * scB);

  const [oR, oG, oB] = rec2020ToRec709(outR20, outG20, outB20);
  const hi = params.isSdr ? 1.0 : targetFb;
  return [clamp(oR, 0.0, hi), clamp(oG, 0.0, hi), clamp(oB, 0.0, hi)];
}

/** Convenience SDR GT7 tone mapper with LibreCorsa's calibrated defaults */
export function gt7ToneMapSdr(r: number, g: number, b: number): [number, number, number] {
  return gt7ToneMap(r, g, b, GT7_SDR_DEFAULTS);
}

// ---------------------------------------------------------------------------
// Pre-computed SDR constants for the GLSL shader (exact match with CPU path)
// ---------------------------------------------------------------------------

const SDR_CURVE = computeGt7Curve(GT7_SDR_TARGET_FB);
const SDR_TARGET_UCS = rec2020ToICtCp(GT7_SDR_TARGET_FB, GT7_SDR_TARGET_FB, GT7_SDR_TARGET_FB)[0];

/**
 * Self-contained GLSL implementation of Polyphony Digital's GT7 SDR Color Volume Mapping operator.
 * Every helper is prefixed `gt7` so it can be embedded cleanly in both `postprocessing` effects and
 * `THREE.ShaderChunk.tonemapping_pars_fragment` without symbol collisions.
 */
export const GT7_TONE_MAPPING_GLSL = /* glsl */ `
#ifndef GT7_TONE_MAPPING_INCLUDED
#define GT7_TONE_MAPPING_INCLUDED
const float GT7_PEAK_FB = ${GT7_SDR_TARGET_FB.toFixed(6)};
const float GT7_SDR_CORRECTION = ${GT7_SDR_CORRECTION_FACTOR.toFixed(6)};
const float GT7_INPUT_SCALE = ${GT7_SDR_INPUT_SCALE.toFixed(6)};
const float GT7_MID_POINT = ${GT7_CURVE_MID_POINT.toFixed(6)};
const float GT7_LINEAR_LIMIT = ${(GT7_CURVE_LINEAR_SECTION * GT7_SDR_TARGET_FB).toFixed(6)};
const float GT7_TOE_STRENGTH = ${GT7_CURVE_TOE_STRENGTH.toFixed(6)};
const float GT7_KA = ${SDR_CURVE.kA.toFixed(7)};
const float GT7_KB = ${SDR_CURVE.kB.toFixed(7)};
const float GT7_KC = ${SDR_CURVE.kC.toFixed(7)};
const float GT7_TARGET_UCS = ${SDR_TARGET_UCS.toFixed(7)};
const float GT7_BLEND_RATIO = ${GT7_BLEND_RATIO.toFixed(6)};
const float GT7_FADE_START = ${GT7_FADE_START.toFixed(6)};
const float GT7_FADE_END = ${GT7_FADE_END.toFixed(6)};

const float GT7_PQ_M1 = ${PQ_M1.toFixed(9)};
const float GT7_PQ_M2 = ${PQ_M2.toFixed(7)};
const float GT7_PQ_INV_M1 = ${(1.0 / PQ_M1).toFixed(7)};
const float GT7_PQ_INV_M2 = ${(1.0 / PQ_M2).toFixed(9)};
const float GT7_PQ_C1 = ${PQ_C1.toFixed(8)};
const float GT7_PQ_C2 = ${PQ_C2.toFixed(8)};
const float GT7_PQ_C3 = ${PQ_C3.toFixed(8)};

// Column-major GLSL mat3s (entries listed column-by-column)
const mat3 GT7_REC709_TO_REC2020 = mat3(
  0.6274040, 0.0690970, 0.0163916,
  0.3292820, 0.9195400, 0.0880132,
  0.0433136, 0.0113612, 0.8955950
);
const mat3 GT7_REC2020_TO_REC709 = mat3(
   1.6604910, -0.1245505, -0.0181508,
  -0.5876411,  1.1328999, -0.1005789,
  -0.0728499, -0.0083494,  1.1187297
);
const mat3 GT7_REC2020_TO_LMS = mat3(
  1688.0 / 4096.0,  683.0 / 4096.0,   99.0 / 4096.0,
  2146.0 / 4096.0, 2951.0 / 4096.0,  309.0 / 4096.0,
   262.0 / 4096.0,  462.0 / 4096.0, 3688.0 / 4096.0
);
const mat3 GT7_LMS_TO_REC2020 = mat3(
   3.4366067, -0.7913296, -0.0259499,
  -2.5064521,  1.9836005, -0.0989137,
   0.0698454, -0.1922709,  1.1248636
);
const mat3 GT7_LMSP_TO_ICTCP = mat3(
  0.5,  6610.0 / 4096.0,  17933.0 / 4096.0,
  0.5, -13613.0 / 4096.0, -17390.0 / 4096.0,
  0.0,  7003.0 / 4096.0,   -543.0 / 4096.0
);
const mat3 GT7_ICTCP_TO_LMSP = mat3(
  1.0,  1.0,  1.0,
   0.00860904, -0.00860904,  0.56003134,
   0.11102963, -0.11102963, -0.32062717
);

// Guarded pow so zero/negative inputs never yield NaN on mobile drivers
vec3 gt7SafePow(vec3 v, float p) {
  return pow(max(v, vec3(1e-10)), vec3(p)) * step(vec3(1e-10), v);
}

vec3 gt7PqEncode(vec3 fb) {
  vec3 y = max(fb, vec3(0.0)) * 0.01;
  vec3 ym = gt7SafePow(y, GT7_PQ_M1);
  return gt7SafePow((GT7_PQ_C1 + GT7_PQ_C2 * ym) / (1.0 + GT7_PQ_C3 * ym), GT7_PQ_M2) * step(vec3(1e-10), y);
}

vec3 gt7PqDecode(vec3 n) {
  vec3 nm = gt7SafePow(n, GT7_PQ_INV_M2);
  vec3 num = max(nm - GT7_PQ_C1, vec3(0.0));
  vec3 den = max(GT7_PQ_C2 - GT7_PQ_C3 * nm, vec3(1e-7));
  return gt7SafePow(num / den, GT7_PQ_INV_M1) * 100.0;
}

vec3 gt7Rec2020ToICtCp(vec3 rgb2020) {
  vec3 lms = GT7_REC2020_TO_LMS * rgb2020;
  return GT7_LMSP_TO_ICTCP * gt7PqEncode(lms);
}

vec3 gt7ICtCpToRec2020(vec3 ucs) {
  vec3 lms = gt7PqDecode(GT7_ICTCP_TO_LMSP * ucs);
  return GT7_LMS_TO_REC2020 * lms;
}

float gt7EvaluateCurve(float x) {
  if (x <= 0.0) return 0.0;
  if (x < GT7_LINEAR_LIMIT) {
    float wLinear = smoothstep(0.0, GT7_MID_POINT, x);
    float toeMapped = (x > 1e-10) ? (GT7_MID_POINT * pow(x / GT7_MID_POINT, GT7_TOE_STRENGTH)) : 0.0;
    return mix(toeMapped, x, wLinear);
  }
  return GT7_KA + GT7_KB * exp(x * GT7_KC);
}

vec3 gt7ToneMapSdr(vec3 linearRec709) {
  vec3 safeIn = (any(isnan(linearRec709)) || any(isinf(linearRec709))) ? vec3(0.0) : max(linearRec709, vec3(0.0));
  vec3 rgb2020 = GT7_REC709_TO_REC2020 * (safeIn * GT7_INPUT_SCALE);
  vec3 ucs = gt7Rec2020ToICtCp(rgb2020);
  vec3 skewed = vec3(
    gt7EvaluateCurve(rgb2020.r),
    gt7EvaluateCurve(rgb2020.g),
    gt7EvaluateCurve(rgb2020.b)
  );
  vec3 skewedUcs = gt7Rec2020ToICtCp(skewed);
  float chromaScale = 1.0 - smoothstep(GT7_FADE_START, GT7_FADE_END, ucs.x / GT7_TARGET_UCS);
  vec3 scaled = gt7ICtCpToRec2020(vec3(skewedUcs.x, ucs.yz * chromaScale));
  vec3 blended = mix(skewed, scaled, GT7_BLEND_RATIO);
  vec3 out2020 = GT7_SDR_CORRECTION * min(blended, vec3(GT7_PEAK_FB));
  return clamp(GT7_REC2020_TO_REC709 * out2020, 0.0, 1.0);
}
#endif
`;

// ---------------------------------------------------------------------------
// Postprocessing Effect & Three.js CustomToneMapping registration
// ---------------------------------------------------------------------------

/**
 * `postprocessing` Effect applying GT7 tone mapping inside the merged terminal `EffectPass`.
 * Syncs its exposure uniform from `renderer.toneMappingExposure` every frame.
 */
export class Gt7ToneMappingEffect extends Effect {
  constructor(initialExposure = 1.0) {
    super(
      "Gt7ToneMappingEffect",
      /* glsl */ `
uniform float uGt7Exposure;
${GT7_TONE_MAPPING_GLSL}
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  outputColor = vec4(gt7ToneMapSdr(inputColor.rgb * uGt7Exposure), inputColor.a);
}
`,
      {
        uniforms: new Map<string, THREE.Uniform>([["uGt7Exposure", new THREE.Uniform(initialExposure)]]),
      }
    );
  }

  override update(renderer: THREE.WebGLRenderer): void {
    (this.uniforms.get("uGt7Exposure") as THREE.Uniform<number>).value = renderer.toneMappingExposure;
  }
}

const CUSTOM_TONEMAPPING_STUB = "vec3 CustomToneMapping( vec3 color ) { return color; }";
let threeCustomInstalled = false;

/**
 * Installs GT7 SDR tone mapping into `THREE.ShaderChunk.tonemapping_pars_fragment` so any material
 * rendered directly to screen with `renderer.toneMapping = THREE.CustomToneMapping` (such as the
 * virtual rear-view mirror or WebXR) matches the composer's `Gt7ToneMappingEffect`. Idempotent.
 */
export function installGt7ThreeToneMapping(): void {
  if (threeCustomInstalled) return;
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
  if (chunk.includes("gt7ToneMapSdr")) {
    threeCustomInstalled = true;
    return;
  }
  if (!chunk.includes(CUSTOM_TONEMAPPING_STUB)) {
    throw new Error("THREE.ShaderChunk.tonemapping_pars_fragment does not contain the expected CustomToneMapping stub");
  }
  THREE.ShaderChunk.tonemapping_pars_fragment = chunk.replace(
    CUSTOM_TONEMAPPING_STUB,
    `${GT7_TONE_MAPPING_GLSL}\nvec3 CustomToneMapping( vec3 color ) { return gt7ToneMapSdr( color * toneMappingExposure ); }`
  );
  threeCustomInstalled = true;
}
