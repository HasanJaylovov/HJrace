/**
 * Verifies the GT7 Physically Based Tone Mapping implementation (`src/lib/render/gt7-tone-mapping.ts`):
 *  - Rec.709 <-> Rec.2020 and Rec.2020 <-> ICtCp round-trip identities
 *  - GTToneMappingCurveV2 C0/C1 continuity, monotonicity, and black/peak behavior
 *  - Calibrated SDR brightness, highlight headroom, and hue preservation on bright racing colors
 *  - Extended-range HDR scaling (1000 nits)
 *  - Non-finite / negative input safety
 *  - Three.js CustomToneMapping shader chunk registration and Gt7ToneMappingEffect wiring
 */

import * as THREE from "three";
import {
  GT7_SDR_DEFAULTS,
  GT7_SDR_TARGET_FB,
  GT7_TONE_MAPPING_GLSL,
  Gt7ToneMappingEffect,
  computeGt7Curve,
  evaluateGt7Curve,
  gt7ToneMap,
  gt7ToneMapSdr,
  ictcpToRec2020,
  installGt7ThreeToneMapping,
  rec2020ToICtCp,
  rec2020ToRec709,
  rec709ToRec2020,
} from "../../src/lib/render/gt7-tone-mapping";

let passed = 0;
let failed = 0;

function check(label: string, cond: boolean, detail = ""): void {
  if (cond) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` (${detail})` : ""}`);
  } else {
    failed++;
    console.error(`  FAIL  ${label}${detail ? ` (${detail})` : ""}`);
  }
}

console.log("\n== GT7 Tone Mapping verification");

// 1. Matrix & UCS round-trips
{
  let maxRgbErr = 0;
  let maxUcsErr = 0;
  const samples: [number, number, number][] = [
    [0.01, 0.01, 0.01],
    [0.18, 0.18, 0.18],
    [1.0, 1.0, 1.0],
    [2.5, 2.5, 2.5],
    [0.8, 0.05, 0.03],
    [0.1, 0.9, 0.2],
    [0.08, 0.35, 1.4],
    [12.0, 4.5, 1.2],
  ];
  for (const [r, g, b] of samples) {
    const [r20, g20, b20] = rec709ToRec2020(r, g, b);
    const [r7, g7, b7] = rec2020ToRec709(r20, g20, b20);
    maxRgbErr = Math.max(maxRgbErr, Math.abs(r7 - r), Math.abs(g7 - g), Math.abs(b7 - b));

    const [I, Ct, Cp] = rec2020ToICtCp(r20, g20, b20);
    const [rr, gg, bb] = ictcpToRec2020(I, Ct, Cp);
    const relScale = Math.max(1, r20, g20, b20);
    maxUcsErr = Math.max(
      maxUcsErr,
      Math.abs(rr - r20) / relScale,
      Math.abs(gg - g20) / relScale,
      Math.abs(bb - b20) / relScale
    );
  }
  check("Rec.709 <-> Rec.2020 round-trip is exact", maxRgbErr < 5e-5, `maxErr=${maxRgbErr.toExponential(2)}`);
  check("Rec.2020 <-> ICtCp (PQ + LMS) round-trip is exact", maxUcsErr < 5e-5, `maxRelErr=${maxUcsErr.toExponential(2)}`);
}

// 2. GTToneMappingCurveV2 continuity & monotonicity
{
  const c = computeGt7Curve(GT7_SDR_TARGET_FB);
  const split = c.linearSection * c.peakIntensity;
  const eps = 1e-5;
  const leftVal = evaluateGt7Curve(split - eps, c);
  const rightVal = evaluateGt7Curve(split + eps, c);
  const leftSlope = (evaluateGt7Curve(split - eps, c) - evaluateGt7Curve(split - 2 * eps, c)) / eps;
  const rightSlope = (evaluateGt7Curve(split + 2 * eps, c) - evaluateGt7Curve(split + eps, c)) / eps;

  check("Curve is C0 continuous at shoulder transition", Math.abs(rightVal - leftVal) < 5e-5, `delta=${Math.abs(rightVal - leftVal).toExponential(2)}`);
  check("Curve is C1 smooth (unit slope) at shoulder transition", Math.abs(leftSlope - 1) < 1e-3 && Math.abs(rightSlope - 1) < 1e-3, `L=${leftSlope.toFixed(4)}, R=${rightSlope.toFixed(4)}`);

  let monotonic = true;
  let prev = -1;
  for (let i = 0; i <= 400; i++) {
    const x = i === 0 ? 0 : Math.pow(10, -4 + (i / 400) * 6);
    const y = evaluateGt7Curve(x, c);
    if (!Number.isFinite(y) || y < prev - 1e-9) monotonic = false;
    prev = y;
  }
  check("Curve is finite and monotonically non-decreasing across [0, 100]", monotonic && evaluateGt7Curve(0, c) === 0);
}

// 3. SDR calibration, highlight headroom & hue preservation
{
  const black = gt7ToneMapSdr(0, 0, 0);
  check("Pure black maps cleanly to (0, 0, 0)", black[0] === 0 && black[1] === 0 && black[2] === 0);

  const unitWhite = gt7ToneMapSdr(1, 1, 1);
  const unitSrgb = Math.pow(unitWhite[0], 1 / 2.2);
  const noonWhite = gt7ToneMapSdr(2.0, 2.0, 2.0);
  const brightSun = gt7ToneMapSdr(10, 10, 10);
  check(
    "SDR 1.0 linear matches calibrated white (~0.83 sRGB) and preserves 2.0x noon headroom",
    unitSrgb > 0.80 && unitSrgb < 0.86 && noonWhite[0] > 0.90 && noonWhite[0] < 0.995 && brightSun[0] > 0.999,
    `1.0->sRGB ${unitSrgb.toFixed(3)}, 2.0->lin ${noonWhite[0].toFixed(3)}, 10.0->lin ${brightSun[0].toFixed(3)}`
  );

  // Bright saturated colors keep hue identity without twisting red->yellow or blue->cyan
  const ferrari = gt7ToneMapSdr(0.8, 0.04, 0.03);
  const brakeLight = gt7ToneMapSdr(5.0, 0.15, 0.05);
  const papaya = gt7ToneMapSdr(1.5, 0.45, 0.02);
  const skyBlue = gt7ToneMapSdr(0.22, 0.48, 1.2);
  check(
    "Bright racing colors preserve hue and saturation (red stays red, papaya stays orange, sky stays blue)",
    ferrari[0] > 0.5 && ferrari[1] < 0.05 &&
      brakeLight[0] > 0.95 && brakeLight[1] < 0.30 && brakeLight[2] < 0.08 &&
      papaya[0] > 0.85 && papaya[1] > 0.25 && papaya[2] < 0.03 &&
      skyBlue[2] > 0.75 && skyBlue[2] > skyBlue[1] && skyBlue[1] > skyBlue[0],
    `red=(${ferrari.map((v) => v.toFixed(2)).join(",")}), brake=(${brakeLight.map((v) => v.toFixed(2)).join(",")}), papaya=(${papaya.map((v) => v.toFixed(2)).join(",")})`
  );
}

// 4. HDR extended-range mode (future WebGPU HDR canvas)
{
  const hdrParams = { ...GT7_SDR_DEFAULTS, targetPeakNits: 1000, isSdr: false };
  const hdrMid = gt7ToneMap(0.5, 0.5, 0.5, hdrParams);
  const hdrPeak = gt7ToneMap(20.0, 20.0, 20.0, hdrParams);
  check(
    "HDR 1000-nit mode extends smoothly above 1.0 up to 10.0 fb units",
    hdrMid[0] > 0.5 && hdrMid[0] < 1.2 && hdrPeak[0] > 9.9 && hdrPeak[0] <= 10.001,
    `mid=${hdrMid[0].toFixed(3)}, peak=${hdrPeak[0].toFixed(3)}`
  );
}

// 5. Safety on non-finite and negative inputs
{
  const nanOut = gt7ToneMapSdr(Number.NaN, 1, 1);
  const infOut = gt7ToneMapSdr(Number.POSITIVE_INFINITY, 0.5, 0.5);
  const negOut = gt7ToneMapSdr(-5, -2, -1);
  check(
    "NaN, Infinity, and negative radiance clamp cleanly to finite [0, 1]",
    nanOut.every((v) => v === 0) && infOut.every((v) => v === 0) && negOut.every((v) => v === 0)
  );
}

// 6. Three.js CustomToneMapping & Gt7ToneMappingEffect integration
{
  installGt7ThreeToneMapping();
  const once = THREE.ShaderChunk.tonemapping_pars_fragment;
  installGt7ThreeToneMapping();
  const twice = THREE.ShaderChunk.tonemapping_pars_fragment;
  check(
    "installGt7ThreeToneMapping patches CustomToneMapping idempotently",
    once.includes("gt7ToneMapSdr( color * toneMappingExposure )") && once === twice
  );

  const effect = new Gt7ToneMappingEffect(1.15);
  const fakeRenderer = { toneMappingExposure: 1.85 } as unknown as THREE.WebGLRenderer;
  effect.update(fakeRenderer);
  const synced = (effect.uniforms.get("uGt7Exposure") as THREE.Uniform<number>).value;
  check(
    "Gt7ToneMappingEffect syncs exposure from renderer.toneMappingExposure",
    Math.abs(synced - 1.85) < 1e-6 && GT7_TONE_MAPPING_GLSL.includes("#ifndef GT7_TONE_MAPPING_INCLUDED"),
    `synced=${synced}`
  );
}

console.log(`\nverify-gt7-tonemapping: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
